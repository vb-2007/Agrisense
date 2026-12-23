// scripts/fetch-lulc.mjs
// Fetches real ISRO/NRSC Bhuvan LULC AOI-wise land-use statistics for the
// pilot region and saves them as a local JSON snapshot the app can read.
//
// Run this from your project root whenever you want fresh data:
//   node scripts/fetch-lulc.mjs
//
// Why a script instead of calling this straight from the browser?
// Bhuvan's API is not set up for cross-origin JS calls (fetch() from a
// browser tab will likely be blocked by CORS). Running it here, in Node,
// sidesteps that entirely — and gives you a stable snapshot to demo from
// instead of a live call that could fail on stage.

import fs from "fs";
import path from "path";

// Reads BHUVAN_TOKEN from a local .env file (never committed — see .gitignore)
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

// Pilot region bounding box (Nashik block, Maharashtra) — same box used in the map
const REGION_RING = [
  [73.75, 19.965],
  [73.83, 19.965],
  [73.83, 20.03],
  [73.75, 20.03],
  [73.75, 19.965], // closed ring — first and last point must match
];

function toWKTPolygon(ring) {
  const points = ring.map(([lon, lat]) => `${lon} ${lat}`).join(",");
  return `POLYGON((${points}))`;
}

async function main() {
  const token = loadEnvToken();
  const geom = toWKTPolygon(REGION_RING);
  const url = `https://bhuvan-app1.nrsc.gov.in/api/lulc/curl_aoi.php?geom=${encodeURIComponent(geom)}&token=${token}`;

  console.log("Fetching LULC AOI-wise stats from Bhuvan…");
  const res = await fetch(url, {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });

  if (!res.ok) {
    throw new Error(`Request failed: ${res.status} ${res.statusText}`);
  }

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // Save the raw response too — helps you see what actually came back
    // if the shape isn't what's expected (token issues, error pages, etc).
    console.warn("Response wasn't valid JSON. Saving raw text for inspection.");
    data = { raw: text };
  }

  const outPath = path.resolve("src/data/lulc-stats.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify({ fetchedAt: new Date().toISOString(), region: "Nashik block, Maharashtra", data }, null, 2)
  );

  console.log(`Saved to ${outPath}`);
  console.log(JSON.stringify(data, null, 2).slice(0, 500));
}

main().catch((err) => {
  console.error("Failed to fetch LULC stats:", err.message);
  process.exit(1);
});
