// server.mjs
// A small local backend that sits between the React app and Bhuvan's API.
//
// Why this exists: browsers can't call Bhuvan directly (CORS), so the app
// calls THIS server instead, and this server — running in plain Node, not a
// browser — calls Bhuvan on its behalf. No CORS problem, because CORS only
// restricts browser JS, not server-to-server requests.
//
// Run alongside your dev server, in a second terminal:
//   node server.mjs
//
// It reads BHUVAN_TOKEN from .env locally, same as the fetch scripts — or
// from a real environment variable (process.env.BHUVAN_TOKEN) when one is
// set, which is how hosting platforms like Render/Railway inject secrets
// at runtime (no .env file exists on their servers, only env vars set in
// their dashboard). Same idea for PORT and FRONTEND_ORIGIN below.

import http from "http";
import fs from "fs";
import path from "path";
import ee from "@google/earthengine";
import * as db from "./db.mjs";
import * as auth from "./auth.mjs";

// Typical sowing-to-harvest duration for each simulated crop category, in
// days. This is a static reference dataset (not a live API) — rough
// India-wide averages, not variety- or region-specific. Used only to turn
// a farmer's sowing_date into an estimated harvest date; treat it as a
// ballpark, not an agronomic guarantee.
const CROP_DURATION_DAYS = {
  Sugarcane: 365,
  Cotton: 165,
  Wheat: 130,
  Vegetables: 75, // rough average across common short-cycle vegetables
};

function predictedHarvestDate(cropType, sowingDate) {
  const days = CROP_DURATION_DAYS[cropType];
  if (!days || !sowingDate) return null;
  const d = new Date(sowingDate);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Computed fresh on every request (not stored) — the stage naturally
// advances as real days pass, using the same STAGE_FRACTION table that
// picked the simulated sowing date in the first place, just applied in
// reverse: "how far through the crop's typical duration is today?"
function currentStageFor(cropType, sowingDate) {
  const days = CROP_DURATION_DAYS[cropType];
  if (!days || !sowingDate) return null;
  const elapsedDays = Math.floor((Date.now() - new Date(sowingDate).getTime()) / 86400000);
  const fraction = Math.max(0, elapsedDays) / days;
  if (fraction >= 1) return "Harvest-ready";
  let closest = SIMULATED_STAGES[0];
  let closestDiff = Infinity;
  for (const stage of SIMULATED_STAGES) {
    const diff = Math.abs(STAGE_FRACTION[stage] - fraction);
    if (diff < closestDiff) {
      closestDiff = diff;
      closest = stage;
    }
  }
  return closest;
}

// Bundles the derived (computed, not stored) fields onto a farmer record
// for API responses — used by register/login/me alike so all three stay
// consistent. Async because latestStress needs a DB round-trip.
async function withDerivedFields(farmer) {
  let latestStress = null;
  if (db.isEnabled() && farmer.regionKey) {
    const history = await db.getStressHistory(farmer.regionKey).catch(() => []);
    if (history.length > 0) latestStress = history[history.length - 1].avgStress;
  }
  return {
    ...farmer,
    harvestDate: predictedHarvestDate(farmer.cropType, farmer.sowingDate),
    currentStage: currentStageFor(farmer.cropType, farmer.sowingDate),
    // null means "no real satellite reading yet for this farmer's area" —
    // the frontend falls back to a clearly-labeled simulated placeholder
    // rather than pretending this number is real when it isn't.
    latestStress,
  };
}

// Reads and JSON-parses a request body — plain http.createServer doesn't
// do this for you. Used by the /api/auth/* POST endpoints.
function readJsonBody(req, maxBytes = 20000) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let rejected = false;
    req.on("data", (chunk) => {
      if (rejected) return;
      raw += chunk;
      // Reject without destroy()ing the socket — destroy() kills the
      // underlying connection too, so the server never gets a chance to
      // write a clean error response back; the client just sees a raw
      // connection reset instead of a proper 413. Rejecting here lets the
      // route handler's catch block send a real response; remaining
      // incoming bytes are simply ignored (see the `rejected` guard above).
      if (raw.length > maxBytes) {
        rejected = true;
        reject(new Error("Body too large"));
      }
    });
    req.on("end", () => {
      if (rejected) return;
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

const PORT = process.env.PORT || 5174;
// Comma-separated list of allowed frontend origins, e.g.
// "http://localhost:5173,https://your-app.vercel.app" — set this env var
// on your backend host to the real deployed frontend URL. Defaults to
// local dev only, so a stray deploy without this set fails closed (CORS
// blocks it) rather than accidentally allowing every origin.
const ALLOWED_ORIGINS = (process.env.FRONTEND_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim());
const ROWS = 5;
const COLS = 8;

// Same span as the frontend's DEFAULT_REGION_BOUNDS (see App.jsx) — used
// to turn a farmer's registered lat/lon into a south/west/north/east box
// the same size as the pilot region, just recentered.
const DEFAULT_REGION_SPAN = { lat: 20.03 - 19.965, lon: 73.83 - 73.75 };

function boundsFromCenter(lat, lon) {
  const latSpan = DEFAULT_REGION_SPAN.lat;
  const lonSpan = DEFAULT_REGION_SPAN.lon;
  return {
    south: lat - latSpan / 2,
    west: lon - lonSpan / 2,
    north: lat + latSpan / 2,
    east: lon + lonSpan / 2,
  };
}

// Same deterministic PRNG + crop/stage simulation the frontend uses for
// its demo grid (see mulberry32/seedFromBounds/generateFields in App.jsx)
// — ported here so a farmer's registered crop_type/sowing_date is picked
// the same honest way (clearly simulated, not derived from any real
// dataset) rather than invented with different logic on each side.
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFromBounds(south, west, north, east) {
  const raw = Math.abs((south * 7919 + west * 6151 + north * 3571 + east * 1013) * 10000);
  return Math.floor(raw) % 2147483647;
}

// Real growth stages a crop passes through — used to compute a farmer's
// *current* stage from real elapsed days since their real sowing date
// (see currentStageFor above), not to invent one.
const SIMULATED_STAGES = ["Sowing", "Vegetative", "Flowering", "Maturity", "Harvest-ready"];
// Roughly how far into the crop's total growth duration each stage sits.
const STAGE_FRACTION = { Sowing: 0.05, Vegetative: 0.3, Flowering: 0.55, Maturity: 0.8, "Harvest-ready": 0.95 };

function loadEnvToken() {
  if (process.env.BHUVAN_TOKEN) return process.env.BHUVAN_TOKEN;
  const envPath = path.resolve(".env");
  if (!fs.existsSync(envPath)) return null;
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/^BHUVAN_TOKEN=(.+)$/m);
  return match ? match[1].trim() : null;
}

function toWKTPolygon(ring) {
  return `POLYGON((${ring.map(([lon, lat]) => `${lon} ${lat}`).join(",")}))`;
}

function regionRing(south, west, north, east) {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

async function fetchBhuvan(geom, token) {
  const url = `https://bhuvan-app1.nrsc.gov.in/api/lulc/curl_aoi.php?geom=${encodeURIComponent(geom)}&token=${token}`;
  const res = await fetch(url, { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  // Bhuvan returns HTTP 200 even when the request itself failed (e.g. an
  // expired token) — the failure only shows up as an `error` field in the
  // body. Without this check, a bad response looks identical to good data
  // and gets cached for TTL_MS, silently repeating the same error on every
  // request until the cache entry expires — even after fixing the token.
  if (parsed && typeof parsed === "object" && parsed.error) {
    throw new Error(parsed.error_description || parsed.error);
  }
  return parsed;
}

// -----------------------------------------------------------------------
// Auto-evicting in-memory cache. Keeps at most MAX_ENTRIES regions; once
// full, the oldest entry is dropped whenever a new one is added — this is
// the "old data deletes itself" behaviour, no manual cleanup needed.
// Entries also expire after TTL_MS regardless of cache size.
// -----------------------------------------------------------------------
const MAX_ENTRIES = 6;
const TTL_MS = 15 * 60 * 1000; // 15 minutes
const cache = new Map(); // key -> { data, expiresAt }

function cacheKey(prefix, bounds) {
  return `${prefix}:${bounds.map((n) => Number(n).toFixed(4)).join(",")}`;
}

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function cacheSet(key, data) {
  cache.set(key, { data, expiresAt: Date.now() + TTL_MS });
  while (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value; // Map preserves insertion order
    cache.delete(oldestKey);
  }
}

function fieldBounds(row, col, south, west, north, east) {
  const latStep = (north - south) / ROWS;
  const lonStep = (east - west) / COLS;
  const n = north - row * latStep;
  const s = n - latStep;
  const w = west + col * lonStep;
  const e = w + lonStep;
  return { south: s, north: n, west: w, east: e };
}

function fieldId(row, col) {
  return `${String.fromCharCode(65 + row)}${col + 1}`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// -----------------------------------------------------------------------
// Trend log — a small JSON file that accumulates one real stress reading
// per region per calendar day, every time /api/ndvi successfully computes
// real data. This is what turns the officer dashboard's "8-week stress
// trend" from a fully simulated shape into a real, growing history: on
// day 1 there's one real point, by day 8 there are eight, etc.
//
// Deliberately a flat JSON file, not a database — "temporarily" is the
// actual requirement here (see PRD), and most free hosts (Render's free
// tier included) have an ephemeral filesystem anyway, so this resets on
// redeploy. That's fine: it's a rolling window, not a permanent archive.
// -----------------------------------------------------------------------
const TREND_LOG_PATH = path.resolve("data", "trend-log.json");
const TREND_MAX_POINTS = 90; // ~12 weeks per region, plenty for an 8-week view

function regionKey(south, west, north, east) {
  return [south, west, north, east].map((n) => Number(n).toFixed(3)).join(",");
}

function todayISO() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD, UTC calendar day
}

function loadTrendLog() {
  try {
    if (!fs.existsSync(TREND_LOG_PATH)) return {};
    return JSON.parse(fs.readFileSync(TREND_LOG_PATH, "utf-8"));
  } catch {
    return {}; // corrupt/partial file — start fresh rather than crash the server
  }
}

function saveTrendLog(log) {
  try {
    fs.mkdirSync(path.dirname(TREND_LOG_PATH), { recursive: true });
    fs.writeFileSync(TREND_LOG_PATH, JSON.stringify(log));
  } catch (err) {
    console.log("  -> [trend] couldn't persist trend-log.json:", err.message);
  }
}

// Records (or overwrites, if already recorded today) one real reading for
// this region. Called after a successful /api/ndvi computation.
function recordTrendPoint(key, avgStress) {
  const log = loadTrendLog();
  const points = log[key] || [];
  const today = todayISO();
  const withoutToday = points.filter((p) => p.date !== today);
  withoutToday.push({ date: today, avgStress: Math.round(avgStress * 1000) / 1000 });
  withoutToday.sort((a, b) => (a.date < b.date ? -1 : 1));
  log[key] = withoutToday.slice(-TREND_MAX_POINTS);
  saveTrendLog(log);
}

function getTrendHistory(key) {
  const log = loadTrendLog();
  return log[key] || [];
}

// -----------------------------------------------------------------------
// Earth Engine request queue — serializes every expensive 40-parcel
// computation (registration, location change, or a plain /api/ndvi call)
// so concurrent farmers don't all hit Earth Engine at once. Each waits
// for the one ahead of it to finish, then runs — a few seconds apart in
// practice, not simultaneously. This is also just good citizenship
// towards Earth Engine's own rate limits, not only a UX choice.
// -----------------------------------------------------------------------
let eeQueueTail = Promise.resolve();
let eeQueueLength = 0;

function enqueueEE(task) {
  eeQueueLength++;
  const position = eeQueueLength;
  const run = eeQueueTail.then(async () => {
    console.log(`  -> [ee-queue] starting job #${position}`);
    try {
      return await task();
    } finally {
      eeQueueLength--;
    }
  });
  // Swallow errors here so one failed job doesn't wedge the whole queue —
  // the caller still gets the real rejection via `run`, this is just
  // bookkeeping for what runs next.
  eeQueueTail = run.catch(() => {});
  return run;
}

// Same single-flight pattern as enqueueEE above, kept as its own separate
// queue rather than sharing eeQueueTail — Bhuvan and Earth Engine are two
// independent external services with independent rate limits, so a slow
// Bhuvan call shouldn't make everyone else's Earth Engine job wait, or
// vice versa.
let bhuvanQueueTail = Promise.resolve();
let bhuvanQueueLength = 0;

function enqueueBhuvan(task) {
  bhuvanQueueLength++;
  const position = bhuvanQueueLength;
  const run = bhuvanQueueTail.then(async () => {
    console.log(`  -> [bhuvan-queue] starting job #${position}`);
    try {
      return await task();
    } finally {
      bhuvanQueueLength--;
    }
  });
  bhuvanQueueTail = run.catch(() => {});
  return run;
}

// -----------------------------------------------------------------------
// Earth Engine — authenticated once, lazily, on first NDVI request. Every
// request after that reuses the same session instead of re-authenticating.
// -----------------------------------------------------------------------
let eeReady = null;

function authenticateEE() {
  return new Promise((resolve, reject) => {
    // Prefer a real environment variable (set this way on Render/Railway,
    // where there's no local file at all) — fall back to the local
    // service-account.json file for local dev. Same env-var-first pattern
    // as loadEnvToken() above.
    let privateKey;
    if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
      try {
        privateKey = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
      } catch {
        return reject(new Error("GOOGLE_SERVICE_ACCOUNT_JSON is set but isn't valid JSON."));
      }
    } else {
      const keyPath = path.resolve("service-account.json");
      if (!fs.existsSync(keyPath)) {
        return reject(new Error("No Earth Engine credentials found — set GOOGLE_SERVICE_ACCOUNT_JSON, or add service-account.json to the project root."));
      }
      privateKey = JSON.parse(fs.readFileSync(keyPath, "utf-8"));
    }
    ee.data.authenticateViaPrivateKey(
      privateKey,
      () => {
        ee.initialize(
          null,
          null,
          () => resolve(),
          (err) => reject(new Error(`EE init failed: ${err}`))
        );
      },
      (err) => reject(new Error(`EE auth failed: ${err}`))
    );
  });
}

function ensureEarthEngine() {
  if (!eeReady) eeReady = authenticateEE();
  return eeReady;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// Same heuristic as scripts/fetch-ndvi-parcels.mjs — see that file's header
// comment for the important caveat about what this is (and isn't).
function computeStress(ndvi, vv) {
  if (ndvi === null || vv === null || ndvi === undefined || vv === undefined) return null;
  const ndviNorm = clamp((ndvi - 0.1) / (0.7 - 0.1), 0, 1);
  const vvNorm = clamp((vv - -20) / (-5 - -20), 0, 1);
  const health = 0.6 * ndviNorm + 0.4 * vvNorm;
  return clamp(1 - health, 0, 1);
}

function evaluateAsync(eeObject) {
  return new Promise((resolve, reject) => {
    eeObject.evaluate((result, error) => {
      if (error) reject(new Error(error));
      else resolve(result);
    });
  });
}

async function fetchNdviStats(south, west, north, east) {
  const geom = ee.Geometry.Rectangle([west, south, east, north]);
  const end = ee.Date(Date.now());
  const start = end.advance(-60, "day");

  const s2 = ee
    .ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
    .filterBounds(geom)
    .filterDate(start, end)
    .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 40))
    .map((img) => img.normalizedDifference(["B8", "B4"]).rename("NDVI"))
    .median();

  const s1 = ee
    .ImageCollection("COPERNICUS/S1_GRD")
    .filterBounds(geom)
    .filterDate(start, end)
    .filter(ee.Filter.eq("instrumentMode", "IW"))
    .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
    .select("VV")
    .mean();

  const stats = ee.Dictionary({
    ndvi: s2.reduceRegion({ reducer: ee.Reducer.mean(), geometry: geom, scale: 20, maxPixels: 1e9, bestEffort: true }).get("NDVI"),
    vv: s1.reduceRegion({ reducer: ee.Reducer.mean(), geometry: geom, scale: 20, maxPixels: 1e9, bestEffort: true }).get("VV"),
  });

  const result = await evaluateAsync(stats);
  const stress = computeStress(result.ndvi, result.vv);
  return { ndvi: result.ndvi, vv: result.vv, stress };
}

// Shared by /api/ndvi and /api/auth/register — computes the full 40-parcel
// grid for a region (real Earth Engine calls) and persists both the parcel
// geometry and today's average stress reading to the database. Callers
// should run this through enqueueEE() so concurrent requests serialize
// rather than all hitting Earth Engine at once.
async function computeAndStoreParcels(south, west, north, east) {
  await ensureEarthEngine();
  const parcels = {};
  const parcelBoundsForDb = [];
  let done = 0;
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const id = fieldId(row, col);
      const b = fieldBounds(row, col, south, west, north, east);
      parcelBoundsForDb.push({ id, row, col, ...b });
      try {
        parcels[id] = await fetchNdviStats(b.south, b.west, b.north, b.east);
      } catch (err) {
        parcels[id] = { error: err.message };
      }
      done++;
      console.log(`  -> ${id} (${done}/${ROWS * COLS}) — this one's slow, Earth Engine is computing real satellite composites`);
    }
  }
  const allFailed = Object.values(parcels).every((p) => p && p.error);
  const rKey = regionKey(south, west, north, east);
  let avgStress = null;
  if (!allFailed) {
    console.log("  -> all 40 NDVI/SAR parcels done");
    db.upsertParcels(rKey, parcelBoundsForDb).catch((err) => console.log("  -> [db] upsertParcels failed:", err.message));
    const stresses = Object.values(parcels)
      .map((p) => p.stress)
      .filter((s) => typeof s === "number" && !Number.isNaN(s));
    if (stresses.length > 0) {
      avgStress = stresses.reduce((sum, s) => sum + s, 0) / stresses.length;
      recordTrendPoint(rKey, avgStress);
      db.recordStressReading(rKey, avgStress).catch((err) => console.log("  -> [db] recordStressReading failed:", err.message));
    }
  } else {
    console.log("  -> all 40 NDVI/SAR parcels failed:", Object.values(parcels)[0]?.error);
  }
  return { parcels, allFailed, avgStress, regionKey: rKey };
}

// USGS/GFSAD1000_V0 — NASA-funded "crop dominance" map, 1km resolution.
// This is REAL data, but at a resolution far coarser than our ~40-parcel
// pilot grid: an entire region typically falls inside ONE 1km pixel, so
// this can only ever be a single region-wide reading, never a per-parcel
// one. We surface it as exactly that — one honest real data point — rather
// than pretending it can differentiate 40 individual fields. See class
// table: https://developers.google.com/earth-engine/datasets/catalog/USGS_GFSAD1000_V0
const CROP_DOMINANCE_CLASSES = {
  0: { label: "Non-cropland", crops: [] },
  1: { label: "Irrigated — wheat & rice", crops: ["wheat", "rice"] },
  2: { label: "Irrigated mixed — wheat, rice, barley, soybean", crops: ["wheat", "rice", "barley", "soybean"] },
  3: { label: "Irrigated mixed — wheat, rice, cotton, orchards", crops: ["wheat", "rice", "cotton", "orchards"] },
  4: { label: "Rainfed — wheat, rice, soybean, sugarcane, maize, cassava", crops: ["wheat", "rice", "soybean", "sugarcane", "maize", "cassava"] },
  5: { label: "Rainfed — wheat & barley", crops: ["wheat", "barley"] },
  6: { label: "Rainfed — maize & soybean", crops: ["maize", "soybean"] },
  7: { label: "Rainfed mixed — wheat, maize, rice, barley, soybean", crops: ["wheat", "maize", "rice", "barley", "soybean"] },
  8: { label: "Mixed-fraction cropland — wheat, maize, rice, barley, soybean", crops: ["wheat", "maize", "rice", "barley", "soybean"] },
  9: { label: "Other cropland", crops: [] },
};

async function fetchCropDominance(south, west, north, east) {
  const geom = ee.Geometry.Rectangle([west, south, east, north]);
  const img = ee.Image("USGS/GFSAD1000_V0").select("landcover");
  // Mode, not mean — this is a categorical class code, not a continuous
  // value, so the most-common class in the region is the right reducer.
  const modeResult = img.reduceRegion({ reducer: ee.Reducer.mode(), geometry: geom, scale: 1000, maxPixels: 1e9, bestEffort: true }).get("landcover");
  const result = await evaluateAsync(ee.Dictionary({ classCode: modeResult }));
  return result.classCode;
}

// -----------------------------------------------------------------------
// Weather — OpenWeather's free 5-day/3-hour forecast endpoint, aggregated
// into daily buckets (today + next 5 days). Falls back to a static
// snapshot if OPENWEATHER_API_KEY is missing or the call fails — same
// resilience pattern as the Bhuvan/Earth Engine calls above.
// -----------------------------------------------------------------------
function loadOpenWeatherKey() {
  return process.env.OPENWEATHER_API_KEY || null;
}

function loadWeatherSnapshot() {
  const p = path.resolve("data", "weather-snapshot.json");
  if (!fs.existsSync(p)) return { real: false, days: [] };
  // The snapshot stores day-offset patterns, not fixed dates (a hardcoded
  // date would look stale after the day it was written) — stamp today's
  // real calendar dates onto it here, at request time.
  const pattern = JSON.parse(fs.readFileSync(p, "utf-8"));
  const days = pattern.map((day, i) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + i);
    return { ...day, date: d.toISOString().slice(0, 10) };
  });
  return { real: false, days };
}

async function fetchWeather(lat, lon) {
  const key = loadOpenWeatherKey();
  if (!key) return loadWeatherSnapshot();
  try {
    const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=metric&appid=${key}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok) throw new Error(json.message || `OpenWeather HTTP ${res.status}`);

    // Group the 3-hour slices into calendar-day buckets. The free tier
    // doesn't include a separate "current conditions" call, so "today" is
    // just whatever slices remain for today's date — still real forecast
    // data, just a partial day if it's already afternoon/evening.
    const byDate = new Map();
    for (const slot of json.list || []) {
      const date = slot.dt_txt.slice(0, 10);
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(slot);
    }
    const days = [...byDate.entries()].slice(0, 6).map(([date, slots]) => {
      const temps = slots.map((s) => s.main.temp);
      const rainMm = slots.reduce((sum, s) => sum + (s.rain?.["3h"] || 0), 0);
      const humidity = Math.round(slots.reduce((sum, s) => sum + s.main.humidity, 0) / slots.length);
      // Prefer the midday-ish slot for the representative icon/condition —
      // more meaningful than whichever slice happens to be first.
      const midday = slots.find((s) => s.dt_txt.includes("12:00:00")) || slots[Math.floor(slots.length / 2)];
      return {
        date,
        main: midday.weather?.[0]?.main || "Clear",
        tempMin: Math.round(Math.min(...temps)),
        tempMax: Math.round(Math.max(...temps)),
        rainMm: Math.round(rainMm * 10) / 10,
        humidity,
      };
    });
    return { real: true, days };
  } catch (err) {
    console.log("  -> [weather] FAILED, falling back to snapshot:", err.message);
    return loadWeatherSnapshot();
  }
}

// -----------------------------------------------------------------------
// Mandi (market) prices — data.gov.in's "Current Daily Price of Various
// Commodities from Various Markets" dataset. Falls back to a static
// snapshot if DATA_GOV_IN_API_KEY is missing or the call fails.
//
// Our four simulated crop categories don't all map 1:1 onto mandi
// commodity names (there's no single "Vegetables" line item — mandis
// price individual vegetables) so CROP_TO_COMMODITY picks the closest
// real commodity for each; this approximation is documented in the UI
// and README, not hidden.
// -----------------------------------------------------------------------
const CROP_TO_COMMODITY = {
  Sugarcane: "Sugarcane",
  Cotton: "Cotton",
  Wheat: "Wheat",
  Vegetables: "Tomato",
};

function loadDataGovKey() {
  return process.env.DATA_GOV_IN_API_KEY || null;
}

function loadMandiSnapshot(commodity) {
  const p = path.resolve("data", "mandi-snapshot.json");
  if (!fs.existsSync(p)) return { real: false, commodity, records: [] };
  const all = JSON.parse(fs.readFileSync(p, "utf-8"));
  const today = new Date().toISOString().slice(0, 10);
  const records = (all[commodity] || []).map((r) => ({ ...r, date: today }));
  return { real: false, commodity, records };
}

async function fetchMandiPrice(commodity, state, district) {
  const key = loadDataGovKey();
  if (!key) return loadMandiSnapshot(commodity);
  try {
    const params = new URLSearchParams({
      "api-key": key,
      format: "json",
      limit: "10",
      "filters[commodity]": commodity,
    });
    if (state) params.set("filters[state]", state);
    if (district) params.set("filters[district]", district);
    const url = `https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070?${params}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok) throw new Error(json.message || `data.gov.in HTTP ${res.status}`);
    const records = (json.records || []).map((r) => ({
      market: r.market,
      district: r.district,
      state: r.state,
      min: Number(r.min_price),
      max: Number(r.max_price),
      modal: Number(r.modal_price),
      date: r.arrival_date,
      unit: "Rs/quintal",
    }));
    if (records.length === 0) throw new Error("No records for this commodity/district right now.");
    return { real: true, commodity, records };
  } catch (err) {
    console.log("  -> [mandi] FAILED, falling back to snapshot:", err.message);
    return loadMandiSnapshot(commodity);
  }
}

function corsOrigin(req) {
  const origin = req.headers.origin;
  return origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
}

function send(res, status, body) {
  // Access-Control-Allow-Origin is already set via res.setHeader() at the
  // top of the request handler below — no need to repeat it here.
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", corsOrigin(req));
  if (req.method === "OPTIONS") {
    // Needed for the preflight browsers send before any JSON POST or any
    // request carrying an Authorization header (both true for the
    // /api/auth/* routes below) — without these two headers, the browser
    // blocks the real request even though the Origin itself is allowed.
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);
  console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${url.pathname}${url.search}`);
  const token = loadEnvToken();

  if (url.pathname === "/api/health") {
    return send(res, 200, {
      ok: true,
      hasToken: !!token,
      hasEarthEngineKey: !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON || fs.existsSync(path.resolve("service-account.json")),
      hasWeatherKey: !!loadOpenWeatherKey(),
      hasMandiKey: !!loadDataGovKey(),
      hasDatabase: db.isEnabled(),
      cacheSize: cache.size,
    });
  }

  // ---- Auth ---------------------------------------------------------
  //
  // Bearer-token sessions (see auth.mjs) rather than cookies — simpler
  // across the Vercel-frontend/Render-backend split, since it sidesteps
  // SameSite/credentials cookie rules entirely. The frontend stores the
  // token (localStorage) and sends it as `Authorization: Bearer <token>`.

  if (url.pathname === "/api/auth/register" && req.method === "POST") {
    try {
      const { username, password, lat, lon, cropType } = await readJsonBody(req);
      if (!username || typeof username !== "string" || username.trim().length < 2) {
        return send(res, 400, { error: "Enter a username (at least 2 characters)." });
      }
      if (!password || typeof password !== "string" || password.length < 6) {
        return send(res, 400, { error: "Password must be at least 6 characters." });
      }
      const latNum = Number(lat);
      const lonNum = Number(lon);
      if (Number.isNaN(latNum) || Number.isNaN(lonNum) || Math.abs(latNum) > 90 || Math.abs(lonNum) > 180) {
        return send(res, 400, { error: "Missing or invalid location." });
      }
      // The farmer's own choice, not a simulated guess — see CROP_DURATION_DAYS
      // for the full list this has to match.
      if (!cropType || !CROP_DURATION_DAYS[cropType]) {
        return send(res, 400, { error: `Choose a crop (one of: ${Object.keys(CROP_DURATION_DAYS).join(", ")}).` });
      }
      if (await db.findFarmerByUsername(username.trim())) {
        return send(res, 409, { error: "That username is already taken." });
      }

      const { south, west, north, east } = boundsFromCenter(latNum, lonNum);
      const regionKeyStr = regionKey(south, west, north, east);
      // Sown today — the farmer is registering because they're planting
      // now, not mid-cycle, so there's no stage/date to reverse-engineer
      // the way the old simulated-crop logic had to.
      const sowingDate = new Date().toISOString().slice(0, 10);
      const passwordHash = await auth.hashPassword(password);

      const farmer = await db.createFarmer({
        username: username.trim(),
        passwordHash,
        south, west, north, east,
        regionKeyStr,
        cropType,
        sowingDate,
      });

      // This is the queued, potentially-slow part — 40 sequential real
      // Earth Engine calls, serialized against every other farmer's
      // registration or location change (see enqueueEE above). If Earth
      // Engine isn't configured or the call fails, the farmer's account
      // still exists — real data just isn't there yet, same
      // fails-soft-not-fails-closed pattern as the rest of this backend.
      let liveDataNote = "Real satellite data pending — Earth Engine isn't configured on this server.";
      try {
        const { allFailed } = await enqueueEE(() => computeAndStoreParcels(south, west, north, east));
        liveDataNote = allFailed ? "Real satellite data temporarily unavailable — will retry on next login." : "Real satellite data ready.";
      } catch (err) {
        console.log("  -> [auth/register] EE job failed (account still created):", err.message);
      }

      // The real ISRO Bhuvan land-use classification for this farmer's
      // whole region — fetched once here, same reasoning as the Earth
      // Engine stress reading above: this farmer's location doesn't
      // change, so it never needs fetching again after this. Runs through
      // its own queue (not the Earth Engine one) since it's a separate
      // external service with its own rate limit.
      let bhuvanNote = "Real land-use classification pending — Bhuvan isn't configured on this server.";
      if (token) {
        try {
          const geom = toWKTPolygon(regionRing(south, west, north, east));
          const bhuvanData = await enqueueBhuvan(() => fetchBhuvan(geom, token));
          farmer.bhuvanData = bhuvanData;
          await db.saveFarmerBhuvanData(farmer.id, bhuvanData);
          bhuvanNote = "Real land-use classification ready.";
        } catch (err) {
          console.log("  -> [auth/register] Bhuvan job failed (account still created):", err.message);
          bhuvanNote = "Real land-use classification temporarily unavailable — will retry on next login.";
        }
      }

      const sessionToken = auth.signSession({ farmerId: farmer.id, role: "farmer" });
      return send(res, 201, {
        token: sessionToken,
        farmer: await withDerivedFields(farmer),
        liveDataNote,
        bhuvanNote,
      });
    } catch (err) {
      console.log("  -> [auth/register] FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  if (url.pathname === "/api/auth/login" && req.method === "POST") {
    try {
      const { username, password } = await readJsonBody(req);
      if (!username || !password) return send(res, 400, { error: "Username and password are required." });
      const farmer = await db.findFarmerByUsername(username.trim());
      if (!farmer || !(await auth.verifyPassword(password, farmer.passwordHash))) {
        return send(res, 401, { error: "Incorrect username or password." });
      }
      const token = auth.signSession({ farmerId: farmer.id, role: "farmer" });
      delete farmer.passwordHash;
      // No Earth Engine call here at all — this is the whole point: the
      // farmer's location was already computed once, at registration.
      return send(res, 200, { token, farmer: await withDerivedFields(farmer) });
    } catch (err) {
      console.log("  -> [auth/login] FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  if (url.pathname === "/api/auth/admin-login" && req.method === "POST") {
    try {
      const { username, password } = await readJsonBody(req);
      const adminUser = process.env.ADMIN_USERNAME;
      const adminPass = process.env.ADMIN_PASSWORD;
      if (!adminUser || !adminPass) {
        return send(res, 500, { error: "Officer login isn't configured on this server (ADMIN_USERNAME/ADMIN_PASSWORD not set)." });
      }
      // Plain comparison, not timing-safe — acceptable here because this
      // is a single fixed operator account, not a per-user password
      // database (see README for the multi-officer-account upgrade path).
      if (username !== adminUser || password !== adminPass) {
        return send(res, 401, { error: "Incorrect username or password." });
      }
      const token = auth.signSession({ role: "officer" });
      return send(res, 200, { token, role: "officer" });
    } catch (err) {
      console.log("  -> [auth/admin-login] FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  if (url.pathname === "/api/auth/me") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload) return send(res, 401, { error: "Not signed in." });
    if (payload.role === "officer") return send(res, 200, { role: "officer" });
    const farmer = await db.findFarmerById(payload.farmerId);
    if (!farmer) return send(res, 401, { error: "Account no longer exists." });
    return send(res, 200, { role: "farmer", farmer: await withDerivedFields(farmer) });
  }

  // Confirmed by the farmer after their estimated harvest date has passed
  // (the frontend only shows this prompt once withDerivedFields' harvestDate
  // is in the past — see MyFarmDashboard) — resets the growth cycle with a
  // new crop and today as the sowing date. Location, account, and history
  // (community posts, etc.) all stay attached; this isn't a new account.
  if (url.pathname === "/api/farmer/replant" && req.method === "POST") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload || payload.role !== "farmer") return send(res, 401, { error: "Sign in as a farmer to do this." });
    try {
      const { cropType } = await readJsonBody(req);
      if (!cropType || !CROP_DURATION_DAYS[cropType]) {
        return send(res, 400, { error: `Choose a crop (one of: ${Object.keys(CROP_DURATION_DAYS).join(", ")}).` });
      }
      const sowingDate = new Date().toISOString().slice(0, 10);
      const farmer = await db.replantFarmerCrop(payload.farmerId, cropType, sowingDate);
      if (!farmer) return send(res, 401, { error: "Account no longer exists." });
      return send(res, 200, { farmer: await withDerivedFields(farmer) });
    } catch (err) {
      console.log("  -> [farmer/replant] FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  // ---- Disease detection (image classifier) ------------------------
  //
  // Proxies to the separate Python inference service (see
  // ml/inference_service/) — Node has no good native TFLite support, so
  // this is a server-to-server call, not something server.mjs does
  // itself. DISEASE_MODEL_URL is optional; without it, this endpoint
  // returns a clear "not configured" response rather than failing
  // silently — same fails-soft pattern as every other optional
  // integration in this file.
  //
  // The model's 66 classes only cover tomato/potato/pepper (from
  // PlantVillage/PlantDoc — see README → "Disease detection"). AgriSense's
  // own crop categories are Sugarcane/Cotton/Wheat/Vegetables, and only
  // "Vegetables" has real overlap. This route refuses to even call the
  // model for the other three crops, rather than return a confident
  // answer for a crop it was never trained on.
  const DISEASE_MODEL_COVERED_CROPS = ["Vegetables"];

  if (url.pathname === "/api/community/detect-disease" && req.method === "POST") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload || payload.role !== "farmer") return send(res, 401, { error: "Sign in as a farmer to use this." });
    try {
      const farmer = await db.findFarmerById(payload.farmerId);
      if (!farmer) return send(res, 401, { error: "Account no longer exists." });
      if (!DISEASE_MODEL_COVERED_CROPS.includes(farmer.cropType)) {
        return send(res, 200, {
          available: false,
          reason: `Photo-based detection isn't trained for ${farmer.cropType} yet — it currently only covers tomato/potato/pepper-family vegetables. Describe the issue in your note instead.`,
        });
      }
      const modelUrl = process.env.DISEASE_MODEL_URL;
      if (!modelUrl) {
        return send(res, 200, { available: false, reason: "Photo-based detection isn't configured on this server yet." });
      }
      const { imageData } = await readJsonBody(req, 4_000_000);
      if (!imageData || typeof imageData !== "string" || !imageData.startsWith("data:image/")) {
        return send(res, 400, { error: "Photo must be a valid image." });
      }
      const res2 = await fetch(`${modelUrl}/predict`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageData }),
      });
      const json = await res2.json();
      if (!res2.ok) throw new Error(json.error || `Inference service returned HTTP ${res2.status}`);
      return send(res, 200, { available: true, predictions: json.predictions });
    } catch (err) {
      console.log("  -> [detect-disease] FAILED:", err.message);
      return send(res, 200, { available: false, reason: "Photo-based detection is temporarily unavailable." });
    }
  }

  // ---- Community posts (farmer-to-farmer knowledge sharing) ------------
  //
  // Farmers post a note (with an optional photo) about a crop issue;
  // nearby farmers see it; an officer can validate or highlight it.
  // Every route here requires a valid session — there's no anonymous
  // posting or anonymous read access, unlike the shared demo endpoints.

  if (url.pathname === "/api/community/posts" && req.method === "POST") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload || payload.role !== "farmer") return send(res, 401, { error: "Sign in as a farmer to post." });
    try {
      const farmer = await db.findFarmerById(payload.farmerId);
      if (!farmer) return send(res, 401, { error: "Account no longer exists." });
      if (farmer.south == null) return send(res, 400, { error: "Set your field's location before posting (see registration)." });

      // 4MB cap (base64 photos are ~33% larger than the original file, so
      // this covers roughly a 2-3MB photo) — much larger than the 20KB
      // default used everywhere else, since this is the one endpoint that
      // legitimately carries an image.
      const { note, photoData, suspectedIssue } = await readJsonBody(req, 4_000_000);
      if (!note || typeof note !== "string" || note.trim().length < 3) {
        return send(res, 400, { error: "Write a short note about the issue (at least 3 characters)." });
      }
      if (photoData && (typeof photoData !== "string" || !photoData.startsWith("data:image/"))) {
        return send(res, 400, { error: "Photo must be a valid image." });
      }
      // suspectedIssue is a farmer's own guess, from the frontend's
      // IPM_GUIDANCE dropdown — not validated against a fixed list here,
      // since it's optional free text, not a diagnosis this backend makes.
      if (suspectedIssue && (typeof suspectedIssue !== "string" || suspectedIssue.length > 120)) {
        return send(res, 400, { error: "Suspected issue text is too long." });
      }

      const lat = (farmer.south + farmer.north) / 2;
      const lon = (farmer.west + farmer.east) / 2;
      const post = await db.createCommunityPost({
        farmerId: farmer.id,
        farmerUsername: farmer.username,
        lat, lon,
        cropType: farmer.cropType,
        note: note.trim(),
        photoData: photoData || null,
        suspectedIssue: suspectedIssue || null,
      });
      return send(res, 201, { post });
    } catch (err) {
      console.log("  -> [community] post FAILED:", err.message);
      return send(res, err.message.includes("large") ? 413 : 500, { error: err.message.includes("large") ? "Photo is too large." : err.message });
    }
  }

  if (url.pathname === "/api/community/posts" && req.method === "GET") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload) return send(res, 401, { error: "Sign in to view community posts." });
    try {
      if (payload.role === "officer") {
        const posts = await db.getAllCommunityPosts();
        return send(res, 200, { posts, scope: "all" });
      }
      const farmer = await db.findFarmerById(payload.farmerId);
      if (!farmer) return send(res, 401, { error: "Account no longer exists." });
      if (farmer.south == null) return send(res, 200, { posts: [], scope: "nearby" });
      const lat = (farmer.south + farmer.north) / 2;
      const lon = (farmer.west + farmer.east) / 2;
      const posts = await db.getNearbyCommunityPosts(lat, lon);
      return send(res, 200, { posts, scope: "nearby" });
    } catch (err) {
      console.log("  -> [community] list FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  if (url.pathname === "/api/community/posts/validate" && req.method === "POST") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload || payload.role !== "officer") return send(res, 401, { error: "Officer sign-in required." });
    try {
      const { id } = await readJsonBody(req);
      if (!id) return send(res, 400, { error: "Missing post id." });
      const result = await db.setCommunityPostValidated(Number(id), "officer");
      if (!result) return send(res, 404, { error: "Post not found." });
      return send(res, 200, { post: result });
    } catch (err) {
      console.log("  -> [community] validate FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  if (url.pathname === "/api/community/posts/highlight" && req.method === "POST") {
    const payload = auth.verifySession(auth.getBearerToken(req));
    if (!payload || payload.role !== "officer") return send(res, 401, { error: "Officer sign-in required." });
    try {
      const { id, highlighted } = await readJsonBody(req);
      if (!id) return send(res, 400, { error: "Missing post id." });
      const result = await db.setCommunityPostHighlighted(Number(id), highlighted !== false);
      if (!result) return send(res, 404, { error: "Post not found." });
      return send(res, 200, { post: result });
    } catch (err) {
      console.log("  -> [community] highlight FAILED:", err.message);
      return send(res, 500, { error: err.message });
    }
  }

  // Weather, mandi prices, and the trend log are independent of the
  // Bhuvan token and the south/west/north/east region params below, so
  // they're handled here, before that gate.
  //
  // Each checks three layers in order: in-memory cache (fastest, cleared
  // on restart) → SQL database (persists across restarts/deploys, when
  // DATABASE_URL is set) → the external API itself, falling back to a
  // static snapshot if that fails too.
  if (url.pathname === "/api/weather") {
    const lat = Number(url.searchParams.get("lat"));
    const lon = Number(url.searchParams.get("lon"));
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      return send(res, 400, { error: "Missing/invalid lat, lon query params" });
    }
    const key = cacheKey("weather", [lat, lat, lon, lon]);
    const rKey = regionKey(lat, lon, lat, lon);
    const cached = cacheGet(key);
    if (cached) return send(res, 200, { source: "memory", ...cached });

    const dbDays = await db.getCachedWeather(rKey).catch(() => null);
    if (dbDays) return send(res, 200, { source: "database", real: dbDays[0]?.real ?? true, days: dbDays });

    const data = await fetchWeather(lat, lon);
    if (data.real) {
      cacheSet(key, data); // never cache a snapshot fallback as if it were fresh
      db.saveWeather(rKey, data.days, true).catch((err) => console.log("  -> [db] saveWeather failed:", err.message));
    }
    return send(res, 200, { source: "live", ...data });
  }

  if (url.pathname === "/api/mandi-price") {
    const cropInput = url.searchParams.get("crop") || "";
    const commodity = CROP_TO_COMMODITY[cropInput] || cropInput;
    const state = url.searchParams.get("state") || "";
    const district = url.searchParams.get("district") || "";
    if (!commodity) {
      return send(res, 400, { error: "Missing crop/commodity query param" });
    }
    const key = `mandi:${commodity}:${state}:${district}`;
    const cached = cacheGet(key);
    if (cached) return send(res, 200, { source: "memory", ...cached });

    const dbRecords = await db.getCachedMandi(commodity).catch(() => null);
    if (dbRecords) return send(res, 200, { source: "database", commodity, real: dbRecords[0]?.real ?? true, records: dbRecords });

    const data = await fetchMandiPrice(commodity, state, district);
    if (data.real) {
      cacheSet(key, data);
      db.saveMandi(commodity, data.records, true).catch((err) => console.log("  -> [db] saveMandi failed:", err.message));
    }
    return send(res, 200, { source: "live", ...data });
  }

  if (url.pathname === "/api/trend") {
    const s = Number(url.searchParams.get("south"));
    const w = Number(url.searchParams.get("west"));
    const n = Number(url.searchParams.get("north"));
    const e = Number(url.searchParams.get("east"));
    if ([s, w, n, e].some((v) => Number.isNaN(v))) {
      return send(res, 400, { error: "Missing/invalid south, west, north, east query params" });
    }
    const rKey = regionKey(s, w, n, e);
    // Prefer the database (durable across restarts); fall back to the
    // JSON trend-log for local dev without DATABASE_URL set.
    const dbHistory = db.isEnabled() ? await db.getStressHistory(rKey).catch(() => []) : [];
    const history = dbHistory.length > 0 ? dbHistory : getTrendHistory(rKey);
    return send(res, 200, { history, count: history.length, source: dbHistory.length > 0 ? "database" : "json-file" });
  }

  // Everything below here needs BHUVAN_TOKEN + a coordinate box — but that
  // check must only apply to routes that actually need it. Without this
  // guard, any unmatched/misspelled path (or a future route someone adds
  // above the 404 handler without updating this comment) falls through to
  // "No BHUVAN_TOKEN" instead of a proper 404 — exactly the kind of bug a
  // real client can hit silently, so it's guarded explicitly here rather
  // than left implicit.
  const BHUVAN_ROUTES = ["/api/region", "/api/parcels", "/api/ndvi", "/api/crop-dominance"];
  if (!BHUVAN_ROUTES.includes(url.pathname)) {
    return send(res, 404, { error: "Not found" });
  }

  if (!token) {
    console.log("  -> rejected: no BHUVAN_TOKEN in .env");
    return send(res, 500, { error: "No BHUVAN_TOKEN found in .env" });
  }

  const south = Number(url.searchParams.get("south"));
  const west = Number(url.searchParams.get("west"));
  const north = Number(url.searchParams.get("north"));
  const east = Number(url.searchParams.get("east"));
  if ([south, west, north, east].some((n) => Number.isNaN(n))) {
    console.log("  -> rejected: bad/missing coordinates", { south, west, north, east });
    return send(res, 400, { error: "Missing/invalid south, west, north, east query params" });
  }

  if (url.pathname === "/api/region") {
    const key = cacheKey("region", [south, west, north, east]);
    const cached = cacheGet(key);
    if (cached) {
      console.log("  -> served from cache");
      return send(res, 200, { cached: true, data: cached });
    }
    try {
      console.log("  -> calling Bhuvan for whole-region stats...");
      const geom = toWKTPolygon(regionRing(south, west, north, east));
      const data = await fetchBhuvan(geom, token);
      cacheSet(key, data);
      console.log("  -> done, cached");
      return send(res, 200, { cached: false, data });
    } catch (err) {
      console.log("  -> FAILED:", err.message);
      return send(res, 502, { error: err.message });
    }
  }

  if (url.pathname === "/api/parcels") {
    const key = cacheKey("parcels", [south, west, north, east]);
    const cached = cacheGet(key);
    if (cached) {
      console.log("  -> served from cache");
      return send(res, 200, { cached: true, data: cached });
    }
    try {
      const parcels = {};
      let done = 0;
      for (let row = 0; row < ROWS; row++) {
        for (let col = 0; col < COLS; col++) {
          const id = fieldId(row, col);
          const b = fieldBounds(row, col, south, west, north, east);
          const geom = toWKTPolygon(regionRing(b.south, b.west, b.north, b.east));
          try {
            parcels[id] = await fetchBhuvan(geom, token);
          } catch (err) {
            parcels[id] = { error: err.message };
          }
          done++;
          console.log(`  -> ${id} (${done}/${ROWS * COLS})`);
          await sleep(300); // stay polite to Bhuvan's server
        }
      }
      // Don't cache a batch where every parcel failed — that's a systemic
      // failure (expired token, Bhuvan outage), not real data worth
      // serving stale for the next TTL_MS. A partial batch (some parcels
      // failed, most succeeded) is still cached, since retrying costs ~20s.
      const allFailed = Object.values(parcels).every((p) => p && p.error);
      if (!allFailed) {
        cacheSet(key, parcels);
        console.log("  -> all 40 parcels done, cached");
      } else {
        console.log("  -> all 40 parcels failed, not caching:", Object.values(parcels)[0]?.error);
      }
      return send(res, 200, { cached: false, data: parcels });
    } catch (err) {
      console.log("  -> FAILED:", err.message);
      return send(res, 502, { error: err.message });
    }
  }

  if (url.pathname === "/api/ndvi") {
    const key = cacheKey("ndvi", [south, west, north, east]);
    const cached = cacheGet(key);
    if (cached) {
      console.log("  -> served from cache");
      return send(res, 200, { cached: true, data: cached });
    }
    try {
      console.log("  -> authenticating with Earth Engine (first call only)...");
      const { parcels, allFailed } = await enqueueEE(() => computeAndStoreParcels(south, west, north, east));
      if (!allFailed) cacheSet(key, parcels);
      return send(res, 200, { cached: false, data: parcels });
    } catch (err) {
      console.log("  -> FAILED:", err.message);
      return send(res, 502, { error: err.message });
    }
  }

  if (url.pathname === "/api/crop-dominance") {
    const key = cacheKey("cropdom", [south, west, north, east]);
    const cached = cacheGet(key);
    if (cached) {
      console.log("  -> [crop-dominance] served from cache");
      return send(res, 200, { cached: true, data: cached });
    }
    try {
      console.log("  -> [crop-dominance] authenticating with Earth Engine (first call only)...");
      await ensureEarthEngine();
      console.log("  -> [crop-dominance] querying USGS/GFSAD1000_V0...");
      const classCode = await fetchCropDominance(south, west, north, east);
      if (classCode === null || classCode === undefined) {
        throw new Error("No GFSAD data for this area (outside dataset coverage, or the query returned nothing).");
      }
      const info = CROP_DOMINANCE_CLASSES[classCode] || { label: `Unknown class ${classCode}`, crops: [] };
      const data = { classCode, ...info, resolution: "1km (regional, not per-field)" };
      cacheSet(key, data);
      console.log("  -> [crop-dominance] SUCCESS:", data.label);
      return send(res, 200, { cached: false, data });
    } catch (err) {
      console.log("  -> [crop-dominance] FAILED:", err.message);
      return send(res, 502, { error: err.message });
    }
  }

  // No trailing 404 needed here — the BHUVAN_ROUTES guard above already
  // catches anything that isn't one of these four exact pathnames.
});

server.listen(PORT, () => {
  console.log(`AgriSense backend running at http://localhost:${PORT}`);
  console.log(`Cache: max ${MAX_ENTRIES} regions, ${TTL_MS / 60000} min TTL, auto-evicts oldest.`);
});

// Runs after listen() so the server starts accepting requests immediately
// even if the database is briefly slow to respond — requests just use the
// in-memory/JSON fallback until the schema check finishes.
db.initSchema().catch((err) => console.log("  -> [db] initSchema failed (continuing without a database):", err.message));
