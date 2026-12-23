// scripts/fetch-ndvi-parcels.mjs
// Computes a REAL vegetation/moisture stress index per parcel, using actual
// satellite measurements from Google Earth Engine:
//   - NDVI (vegetation health) from Sentinel-2 optical imagery
//   - VV backscatter (soil moisture / structure proxy) from Sentinel-1 SAR
//
// Run: node scripts/fetch-ndvi-parcels.mjs
//
// IMPORTANT — what this is and isn't:
// The stress score below is a SIMPLE HEURISTIC I've defined (see
// computeStress()), combining normalized NDVI and SAR values with fixed
// weights and fixed reference ranges. It is NOT a validated, peer-reviewed
// agricultural stress model — real crop-stress modeling accounts for crop
// type, growth stage, local soil type, and calibrated thresholds, none of
// which this does. What IS genuinely real: the NDVI and VV numbers
// themselves are actual measurements from actual satellite passes, not
// randomly generated. Be upfront about that distinction if presenting this.
//
// Resumable, like the LULC scripts: saves after every parcel, skips ones
// already fetched on re-run.

import ee from "@google/earthengine";
import fs from "fs";
import path from "path";

const ROWS = 5;
const COLS = 8;

const DEFAULT_REGION_BOUNDS = [
  [19.965, 73.75],
  [20.03, 73.83],
];

function fieldBounds(row, col, bounds) {
  const [[southLat, westLon], [northLat, eastLon]] = bounds;
  const latStep = (northLat - southLat) / ROWS;
  const lonStep = (eastLon - westLon) / COLS;
  const north = northLat - row * latStep;
  const south = north - latStep;
  const west = westLon + col * lonStep;
  const east = west + lonStep;
  return { south, north, west, east };
}

function fieldId(row, col) {
  return `${String.fromCharCode(65 + row)}${col + 1}`;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// The heuristic itself — see the big comment above for what this is/isn't.
function computeStress(ndvi, vv) {
  if (ndvi === null || vv === null || ndvi === undefined || vv === undefined) return null;
  const ndviNorm = clamp((ndvi - 0.1) / (0.7 - 0.1), 0, 1); // ~bare soil to ~healthy canopy
  const vvNorm = clamp((vv - -20) / (-5 - -20), 0, 1); // ~dry bare soil to ~wet/rough canopy, in dB
  const health = 0.6 * ndviNorm + 0.4 * vvNorm;
  return clamp(1 - health, 0, 1);
}

function authenticate() {
  const keyPath = path.resolve("service-account.json");
  if (!fs.existsSync(keyPath)) {
    throw new Error("service-account.json not found in project root.");
  }
  const privateKey = JSON.parse(fs.readFileSync(keyPath, "utf-8"));
  return new Promise((resolve, reject) => {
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

function evaluateAsync(eeObject) {
  return new Promise((resolve, reject) => {
    eeObject.evaluate((result, error) => {
      if (error) reject(new Error(error));
      else resolve(result);
    });
  });
}

async function fetchParcelStats(bounds) {
  const { south, west, north, east } = bounds;
  const geom = ee.Geometry.Rectangle([west, south, east, north]);
  const end = ee.Date(Date.now());
  const start = end.advance(-60, "day"); // wide window, better odds of clear imagery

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

async function main() {
  console.log("Authenticating with Earth Engine…");
  await authenticate();
  console.log("Authenticated.");

  const outPath = path.resolve("src/data/ndvi-stress-parcels.json");
  let existing = { fetchedAt: null, region: "Nashik block, Maharashtra", parcels: {} };
  if (fs.existsSync(outPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(outPath, "utf-8"));
      if (!existing.parcels) existing.parcels = {};
    } catch {
      // corrupt/placeholder — start fresh
    }
  }

  let fetched = 0;
  let failed = 0;

  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const id = fieldId(row, col);
      if (existing.parcels[id]) {
        console.log(`Skipping ${id} (already have data)`);
        continue;
      }
      try {
        console.log(`Computing ${id} (${fetched + failed + 1}/${ROWS * COLS})…`);
        const bounds = fieldBounds(row, col, DEFAULT_REGION_BOUNDS);
        const stats = await fetchParcelStats(bounds);
        existing.parcels[id] = stats;
        fetched++;
        existing.fetchedAt = new Date().toISOString();
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, JSON.stringify(existing, null, 2));
      } catch (err) {
        console.warn(`  Failed on ${id}: ${err.message}`);
        failed++;
      }
    }
  }

  console.log(`\nDone. Computed ${fetched} new parcels, ${failed} failed.`);
  console.log(`Saved to ${outPath}`);
  if (failed > 0) {
    console.log("Re-run this script to retry failed parcels — already-computed ones are skipped.");
  }
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
