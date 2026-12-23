// scripts/fetch-lulc-parcels.mjs
// Fetches real ISRO/NRSC Bhuvan LULC AOI-wise stats for EACH of the 40
// simulated parcels individually (not just the whole region), so the app
// can show real land-use data per field.
//
// Run: node scripts/fetch-lulc-parcels.mjs
//
// Notes:
// - This makes 40 sequential requests to a government server, with a short
//   delay between each to be respectful of their infrastructure. Expect it
//   to take roughly 1-2 minutes.
// - It's RESUMABLE: results save after every parcel, and parcels already
//   fetched are skipped on the next run. If it errors out partway (rate
//   limit, timeout, expired token), just fix the issue and re-run — it
//   picks up where it left off.
// - LULC data tells you land-use CATEGORY (built-up, cropland, forest,
//   wasteland, water...) for a parcel — not the specific crop species. The
//   app keeps that distinction visible rather than implying more precision
//   than the data actually has.

import fs from "fs";
import path from "path";

const COLS = 8;
const ROWS = 5;

// Must match REGION_BOUNDS in src/App.jsx exactly, or the parcels won't
// line up with what's drawn on the map.
const REGION_BOUNDS = [
  [19.965, 73.75], // [south, west]
  [20.03, 73.83], // [north, east]
];

function loadEnvToken() {
  const envPath = path.resolve(".env");
  if (!fs.existsSync(envPath)) {
    throw new Error("No .env file found. Create one with: BHUVAN_TOKEN=your_token_here");
  }
  const content = fs.readFileSync(envPath, "utf-8");
  const match = content.match(/^BHUVAN_TOKEN=(.+)$/m);
  if (!match) throw new Error("BHUVAN_TOKEN not found in .env");
  return match[1].trim();
}

// Same subdivision logic as fieldBounds() in App.jsx — keep these in sync.
function fieldBounds(row, col) {
  const [[southLat, westLon], [northLat, eastLon]] = REGION_BOUNDS;
  const latStep = (northLat - southLat) / ROWS;
  const lonStep = (eastLon - westLon) / COLS;
  const north = northLat - row * latStep;
  const south = north - latStep;
  const west = westLon + col * lonStep;
  const east = west + lonStep;
  return { south, north, west, east };
}

function toWKTPolygon({ south, north, west, east }) {
  const ring = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
  return `POLYGON((${ring.map(([lon, lat]) => `${lon} ${lat}`).join(",")}))`;
}

function fieldId(row, col) {
  return `${String.fromCharCode(65 + row)}${col + 1}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchParcel(token, row, col) {
  const geom = toWKTPolygon(fieldBounds(row, col));
  const url = `https://bhuvan-app1.nrsc.gov.in/api/lulc/curl_aoi.php?geom=${encodeURIComponent(geom)}&token=${token}`;
  const res = await fetch(url, {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function main() {
  const token = loadEnvToken();
  const outPath = path.resolve("src/data/lulc-parcels.json");

  // Load existing results so we can resume instead of re-fetching everything.
  let existing = { fetchedAt: null, region: "Nashik block, Maharashtra", parcels: {} };
  if (fs.existsSync(outPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(outPath, "utf-8"));
      if (!existing.parcels) existing.parcels = {};
    } catch {
      // corrupt/placeholder file — start fresh
    }
  }

  let fetchedCount = 0;
  let failedCount = 0;

  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const id = fieldId(row, col);
      if (existing.parcels[id]) {
        console.log(`Skipping ${id} (already have data)`);
        continue;
      }
      try {
        console.log(`Fetching ${id} (${fetchedCount + failedCount + 1}/${ROWS * COLS})…`);
        const data = await fetchParcel(token, row, col);
        existing.parcels[id] = data;
        fetchedCount++;
        // Save after every parcel — a crash or Ctrl+C never loses progress.
        existing.fetchedAt = new Date().toISOString();
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, JSON.stringify(existing, null, 2));
      } catch (err) {
        console.warn(`  Failed on ${id}: ${err.message}`);
        failedCount++;
      }
      await sleep(400); // be polite to the server between requests
    }
  }

  console.log(`\nDone. Fetched ${fetchedCount} new parcels, ${failedCount} failed.`);
  console.log(`Saved to ${outPath}`);
  if (failedCount > 0) {
    console.log("Re-run this script to retry the failed ones — already-fetched parcels are skipped.");
  }
}

main().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
