// -----------------------------------------------------------------------
// db.mjs — Postgres persistence layer.
//
// Works with any standard Postgres connection string: Neon, Supabase,
// Railway Postgres, or a local instance all work identically here, since
// this only depends on the `pg` driver and plain SQL, not a vendor SDK.
//
// DATABASE_URL is optional. If it's unset, every export below becomes a
// no-op (isEnabled() returns false, queries resolve to empty results) so
// the rest of the app keeps working exactly as it did before — in-memory
// cache and the JSON trend-log fallback still cover local dev without a
// database. This mirrors the same env-var-optional, fail-soft pattern as
// BHUVAN_TOKEN / OPENWEATHER_API_KEY / DATA_GOV_IN_API_KEY.
// -----------------------------------------------------------------------
import pg from "pg";

const { Pool } = pg;

let pool = null;
if (process.env.DATABASE_URL) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // Most managed Postgres hosts (Neon, Supabase, Railway) require SSL
    // and use a certificate chain `pg` doesn't verify by default — this
    // matches the standard connection snippet each of those hosts gives
    // you. Not a concern for a locally-hosted Postgres without SSL, since
    // this flag only affects certificate verification, not whether a
    // plaintext connection is accepted.
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30_000,
  });
  pool.on("error", (err) => {
    // A dropped idle connection shouldn't crash the whole server.
    console.log("  -> [db] pool error (non-fatal):", err.message);
  });
}

export function isEnabled() {
  return pool !== null;
}

// Runs once at server startup. CREATE TABLE IF NOT EXISTS is idempotent —
// safe to run on every boot, no separate migration step required.
export async function initSchema() {
  if (!pool) {
    console.log("  -> [db] DATABASE_URL not set — running without a database (in-memory/JSON fallback only)");
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS farmers (
      id SERIAL PRIMARY KEY,
      name TEXT,
      phone TEXT UNIQUE,
      preferred_lang TEXT DEFAULT 'en',
      created_at TIMESTAMPTZ DEFAULT now()
    );

    -- Added for multi-farmer login/registration — ADD COLUMN IF NOT
    -- EXISTS so this is safe to run against a database that already has
    -- the older, auth-less version of this table from an earlier deploy.
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS username TEXT;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS password_hash TEXT;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'farmer';
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS south DOUBLE PRECISION;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS west DOUBLE PRECISION;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS north DOUBLE PRECISION;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS east DOUBLE PRECISION;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS region_key TEXT;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS crop_type TEXT;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS sowing_date DATE;
    -- The real ISRO Bhuvan LULC (land-use/land-cover) classification for
    -- this farmer's whole registered region — fetched once at registration
    -- (see fetchBhuvan/enqueueBhuvan in server.mjs), same as the NDVI/SAR
    -- stress reading, so it never needs to be re-fetched on login.
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS bhuvan_data JSONB;
    ALTER TABLE farmers ADD COLUMN IF NOT EXISTS bhuvan_fetched_at TIMESTAMPTZ;

    -- Case-insensitive uniqueness so "Akshat" and "akshat" can't both
    -- register — partial (WHERE username IS NOT NULL) so it doesn't
    -- choke on any pre-existing rows from before this column existed.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_farmers_username
      ON farmers (LOWER(username)) WHERE username IS NOT NULL;

    CREATE TABLE IF NOT EXISTS parcels (
      id TEXT PRIMARY KEY,              -- e.g. "A1" .. "E8", matches fieldId() in server.mjs/App.jsx
      region_key TEXT NOT NULL,         -- regionKey(south,west,north,east) of the region this parcel belongs to
      row_idx INTEGER NOT NULL,
      col_idx INTEGER NOT NULL,
      south DOUBLE PRECISION NOT NULL,
      west DOUBLE PRECISION NOT NULL,
      north DOUBLE PRECISION NOT NULL,
      east DOUBLE PRECISION NOT NULL,
      farmer_id INTEGER REFERENCES farmers(id),
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE (region_key, row_idx, col_idx)
    );

    CREATE TABLE IF NOT EXISTS stress_readings (
      id SERIAL PRIMARY KEY,
      region_key TEXT NOT NULL,
      parcel_id TEXT,                   -- nullable: region-level aggregate readings have no single parcel
      reading_date DATE NOT NULL,
      avg_stress DOUBLE PRECISION,
      ndvi DOUBLE PRECISION,
      vv DOUBLE PRECISION,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE (region_key, parcel_id, reading_date)
    );

    -- Postgres never treats two NULLs as equal for a plain UNIQUE
    -- constraint, so the constraint above can't dedupe the region-level
    -- rows we actually write (parcel_id IS NULL). This partial index
    -- covers that case specifically, so ON CONFLICT below can target it.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_stress_region_date_agg
      ON stress_readings (region_key, reading_date) WHERE parcel_id IS NULL;

    CREATE TABLE IF NOT EXISTS weather_forecasts (
      id SERIAL PRIMARY KEY,
      region_key TEXT NOT NULL,
      forecast_date DATE NOT NULL,
      main TEXT,
      temp_min DOUBLE PRECISION,
      temp_max DOUBLE PRECISION,
      rain_mm DOUBLE PRECISION,
      humidity DOUBLE PRECISION,
      is_real BOOLEAN DEFAULT false,
      fetched_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE (region_key, forecast_date)
    );

    CREATE TABLE IF NOT EXISTS mandi_prices (
      id SERIAL PRIMARY KEY,
      commodity TEXT NOT NULL,
      market TEXT,
      district TEXT,
      state TEXT,
      min_price DOUBLE PRECISION,
      max_price DOUBLE PRECISION,
      modal_price DOUBLE PRECISION,
      price_date DATE,
      is_real BOOLEAN DEFAULT false,
      fetched_at TIMESTAMPTZ DEFAULT now()
    );

    -- Farmer-to-farmer community posts (photo + note about a crop issue).
    -- farmer_username is denormalized (kept even if the farmer row is ever
    -- deleted) so a post never shows as authored by "nobody".
    CREATE TABLE IF NOT EXISTS community_posts (
      id SERIAL PRIMARY KEY,
      farmer_id INTEGER REFERENCES farmers(id),
      farmer_username TEXT NOT NULL,
      lat DOUBLE PRECISION NOT NULL,
      lon DOUBLE PRECISION NOT NULL,
      crop_type TEXT,
      note TEXT NOT NULL,
      photo_data TEXT,
      validated BOOLEAN DEFAULT false,
      validated_by TEXT,
      highlighted BOOLEAN DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    -- Optional self-reported disease/pest category (from the frontend's
    -- IPM_GUIDANCE lookup — see App.jsx) — free text, not validated
    -- server-side, since this is a farmer's own guess, not a diagnosis.
    -- Storing it (plus the lat/lon already on every post) is what would
    -- let a future officer-facing hotspot map cluster reports by issue
    -- and location — that map isn't built yet, this just lays the data
    -- down so it's there when it is.
    ALTER TABLE community_posts ADD COLUMN IF NOT EXISTS suspected_issue TEXT;

    CREATE INDEX IF NOT EXISTS idx_stress_region_date ON stress_readings (region_key, reading_date DESC);
    CREATE INDEX IF NOT EXISTS idx_weather_region_date ON weather_forecasts (region_key, forecast_date);
    CREATE INDEX IF NOT EXISTS idx_mandi_commodity_date ON mandi_prices (commodity, fetched_at DESC);
    CREATE INDEX IF NOT EXISTS idx_community_posts_created ON community_posts (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_community_posts_location ON community_posts (lat, lon);
  `);
  console.log("  -> [db] schema ready");
}

// ---- community posts (farmer-to-farmer) --------------------------------

export async function createCommunityPost({ farmerId, farmerUsername, lat, lon, cropType, note, photoData, suspectedIssue }) {
  requireDb();
  const { rows } = await pool.query(
    `INSERT INTO community_posts (farmer_id, farmer_username, lat, lon, crop_type, note, photo_data, suspected_issue)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, farmer_username AS "farmerUsername", lat, lon, crop_type AS "cropType",
               note, photo_data AS "photoData", suspected_issue AS "suspectedIssue", validated,
               validated_by AS "validatedBy", highlighted, created_at AS "createdAt"`,
    [farmerId, farmerUsername, lat, lon, cropType || null, note, photoData || null, suspectedIssue || null]
  );
  return rows[0];
}

// "Nearby" is a simple bounding-box approximation (no PostGIS/earthdistance
// extension required, consistent with boundsFromCenter's plain-math
// approach elsewhere in this app) — radiusDeg ~0.5 is roughly 50km.
export async function getNearbyCommunityPosts(lat, lon, radiusDeg = 0.5, limit = 50) {
  if (!pool) return [];
  await deleteStaleCommunityPosts();
  const { rows } = await pool.query(
    `SELECT id, farmer_username AS "farmerUsername", lat, lon, crop_type AS "cropType",
            note, photo_data AS "photoData", suspected_issue AS "suspectedIssue", validated,
            validated_by AS "validatedBy", highlighted, created_at AS "createdAt"
     FROM community_posts
     WHERE lat BETWEEN $1::double precision - $3::double precision AND $1::double precision + $3::double precision
       AND lon BETWEEN $2::double precision - $3::double precision AND $2::double precision + $3::double precision
     ORDER BY highlighted DESC, created_at DESC
     LIMIT $4`,
    [lat, lon, radiusDeg, limit]
  );
  return rows;
}

// Officer view — everyone's posts, not distance-filtered, since an
// officer's job is oversight across many farmers, not one location.
export async function getAllCommunityPosts(limit = 100) {
  if (!pool) return [];
  await deleteStaleCommunityPosts();
  const { rows } = await pool.query(
    `SELECT id, farmer_username AS "farmerUsername", lat, lon, crop_type AS "cropType",
            note, photo_data AS "photoData", suspected_issue AS "suspectedIssue", validated,
            validated_by AS "validatedBy", highlighted, created_at AS "createdAt"
     FROM community_posts
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit]
  );
  return rows;
}

// Community posts are meant to be short-lived, local chatter about a
// current crop issue — not a permanent archive — so anything older than
// 5 days is deleted. Run opportunistically on every read (see the two
// functions above) rather than on a timer: simpler, needs no setInterval
// to manage, and self-corrects even after a server restart, since the
// next read just cleans up whatever's overdue at that point.
const COMMUNITY_POST_MAX_AGE_DAYS = 5;

async function deleteStaleCommunityPosts() {
  if (!pool) return;
  try {
    await pool.query(
      `DELETE FROM community_posts WHERE created_at < now() - ($1 || ' days')::interval`,
      [COMMUNITY_POST_MAX_AGE_DAYS]
    );
  } catch (err) {
    console.log("  -> [db] deleteStaleCommunityPosts failed (non-fatal):", err.message);
  }
}

export async function setCommunityPostValidated(id, officerUsername) {
  requireDb();
  const { rows } = await pool.query(
    `UPDATE community_posts SET validated = true, validated_by = $2 WHERE id = $1
     RETURNING id, validated, validated_by AS "validatedBy"`,
    [id, officerUsername]
  );
  return rows[0] || null;
}

export async function setCommunityPostHighlighted(id, highlighted) {
  requireDb();
  const { rows } = await pool.query(
    `UPDATE community_posts SET highlighted = $2 WHERE id = $1 RETURNING id, highlighted`,
    [id, highlighted]
  );
  return rows[0] || null;
}

// ---- farmers (auth + profile) -------------------------------------------

// Throws if DB is disabled — auth endpoints require a real database
// (there's nowhere sensible to fall back to for account storage), unlike
// the rest of this module which quietly no-ops without one.
function requireDb() {
  if (!pool) throw new Error("No database configured — set DATABASE_URL to enable accounts.");
}

export async function createFarmer({ username, passwordHash, south, west, north, east, regionKeyStr, cropType, sowingDate }) {
  requireDb();
  const { rows } = await pool.query(
    `INSERT INTO farmers (username, password_hash, role, south, west, north, east, region_key, crop_type, sowing_date)
     VALUES ($1, $2, 'farmer', $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, username, role, south, west, north, east, region_key AS "regionKey", crop_type AS "cropType", sowing_date AS "sowingDate"`,
    [username, passwordHash, south, west, north, east, regionKeyStr, cropType, sowingDate]
  );
  return rows[0];
}

// Called when a farmer confirms they've harvested and names what they're
// planting next — resets the cycle (sowing date = today) rather than
// creating a new account, so their location/history stays attached.
export async function replantFarmerCrop(id, cropType, sowingDate) {
  requireDb();
  const { rows } = await pool.query(
    `UPDATE farmers SET crop_type = $2, sowing_date = $3 WHERE id = $1
     RETURNING id, username, role, south, west, north, east, region_key AS "regionKey",
               crop_type AS "cropType", sowing_date AS "sowingDate", bhuvan_data AS "bhuvanData"`,
    [id, cropType, sowingDate]
  );
  return rows[0] || null;
}

export async function findFarmerByUsername(username) {
  requireDb();
  const { rows } = await pool.query(
    `SELECT id, username, password_hash AS "passwordHash", role, south, west, north, east,
            region_key AS "regionKey", crop_type AS "cropType", sowing_date AS "sowingDate",
            bhuvan_data AS "bhuvanData"
     FROM farmers WHERE LOWER(username) = LOWER($1)`,
    [username]
  );
  return rows[0] || null;
}

export async function findFarmerById(id) {
  requireDb();
  const { rows } = await pool.query(
    `SELECT id, username, role, south, west, north, east,
            region_key AS "regionKey", crop_type AS "cropType", sowing_date AS "sowingDate",
            bhuvan_data AS "bhuvanData"
     FROM farmers WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

// Saved once, right after registration (see enqueueBhuvan in server.mjs) —
// a farmer's location doesn't change, so this never needs re-fetching on
// login, same reasoning as the NDVI/SAR stress reading.
export async function saveFarmerBhuvanData(id, bhuvanData) {
  requireDb();
  await pool.query(
    `UPDATE farmers SET bhuvan_data = $2, bhuvan_fetched_at = now() WHERE id = $1`,
    [id, JSON.stringify(bhuvanData)]
  );
}

export async function updateFarmerLocation(id, { south, west, north, east, regionKeyStr }) {
  requireDb();
  await pool.query(
    `UPDATE farmers SET south = $2, west = $3, north = $4, east = $5, region_key = $6 WHERE id = $1`,
    [id, south, west, north, east, regionKeyStr]
  );
}

// ---- parcels -----------------------------------------------------------

// Idempotent upsert — safe to call every time a region's parcel grid is
// generated, whether or not rows already exist for it.
export async function upsertParcels(regionKeyStr, parcels) {
  if (!pool || parcels.length === 0) return;
  const values = [];
  const rows = parcels.map((p, i) => {
    const base = i * 8;
    values.push(p.id, regionKeyStr, p.row, p.col, p.south, p.west, p.north, p.east);
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`;
  });
  await pool.query(
    `INSERT INTO parcels (id, region_key, row_idx, col_idx, south, west, north, east)
     VALUES ${rows.join(", ")}
     ON CONFLICT (region_key, row_idx, col_idx) DO NOTHING`,
    values
  );
}

// ---- stress readings -----------------------------------------------------

export async function recordStressReading(regionKeyStr, avgStress) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO stress_readings (region_key, parcel_id, reading_date, avg_stress)
     VALUES ($1, NULL, CURRENT_DATE, $2)
     ON CONFLICT (region_key, reading_date) WHERE parcel_id IS NULL
     DO UPDATE SET avg_stress = EXCLUDED.avg_stress`,
    [regionKeyStr, avgStress]
  );
}

export async function getStressHistory(regionKeyStr, limit = 90) {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT reading_date AS date, avg_stress AS "avgStress"
     FROM stress_readings
     WHERE region_key = $1 AND parcel_id IS NULL
     ORDER BY reading_date ASC
     LIMIT $2`,
    [regionKeyStr, limit]
  );
  return rows.map((r) => ({ date: r.date.toISOString().slice(0, 10), avgStress: Number(r.avgStress) }));
}

// Just today's (or the most recent) real reading for one farmer's region —
// used to show real satellite-derived stress on a farmer's own dashboard,
// not just in the shared demo region.
export async function getLatestStress(regionKeyStr) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `SELECT avg_stress AS "avgStress", reading_date AS date
     FROM stress_readings
     WHERE region_key = $1 AND parcel_id IS NULL
     ORDER BY reading_date DESC
     LIMIT 1`,
    [regionKeyStr]
  );
  if (rows.length === 0) return null;
  return { avgStress: Number(rows[0].avgStress), date: rows[0].date.toISOString().slice(0, 10) };
}

// ---- weather cache ---------------------------------------------------

// Returns cached forecast rows for a region if they're fresh (fetched
// within maxAgeHours), else null so the caller knows to hit the API.
export async function getCachedWeather(regionKeyStr, maxAgeHours = 3) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `SELECT forecast_date AS date, main, temp_min AS "tempMin", temp_max AS "tempMax",
            rain_mm AS "rainMm", humidity, is_real AS real
     FROM weather_forecasts
     WHERE region_key = $1 AND fetched_at > now() - ($2 || ' hours')::interval
     ORDER BY forecast_date ASC`,
    [regionKeyStr, maxAgeHours]
  );
  if (rows.length === 0) return null;
  return rows.map((r) => ({ ...r, date: r.date.toISOString().slice(0, 10) }));
}

export async function saveWeather(regionKeyStr, days, real) {
  if (!pool || days.length === 0) return;
  const values = [];
  const rows = days.map((d, i) => {
    const base = i * 7;
    values.push(regionKeyStr, d.date, d.main, d.tempMin, d.tempMax, d.rainMm, d.humidity);
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, ${real})`;
  });
  await pool.query(
    `INSERT INTO weather_forecasts (region_key, forecast_date, main, temp_min, temp_max, rain_mm, humidity, is_real)
     VALUES ${rows.join(", ")}
     ON CONFLICT (region_key, forecast_date)
     DO UPDATE SET main = EXCLUDED.main, temp_min = EXCLUDED.temp_min, temp_max = EXCLUDED.temp_max,
                   rain_mm = EXCLUDED.rain_mm, humidity = EXCLUDED.humidity, is_real = EXCLUDED.is_real,
                   fetched_at = now()`,
    values
  );
}

// ---- mandi price cache -------------------------------------------------

export async function getCachedMandi(commodity, maxAgeHours = 24) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `SELECT market, district, state, min_price AS min, max_price AS max, modal_price AS modal,
            price_date AS date, is_real AS real
     FROM mandi_prices
     WHERE commodity = $1 AND fetched_at > now() - ($2 || ' hours')::interval
     ORDER BY fetched_at DESC
     LIMIT 10`,
    [commodity, maxAgeHours]
  );
  if (rows.length === 0) return null;
  return rows.map((r) => ({ ...r, date: r.date ? r.date.toISOString().slice(0, 10) : null }));
}

export async function saveMandi(commodity, records, real) {
  if (!pool || records.length === 0) return;
  // Row i needs 6 params (market, district, state, min, max, modal) plus
  // the shared $1 (commodity) — so row i's params start at index 2+i*6.
  const values = [commodity];
  const rowClauses = records.map((r, i) => {
    const base = 2 + i * 6;
    values.push(r.market, r.district || null, r.state || null, r.min, r.max, r.modal);
    return `($1, $${base}, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, CURRENT_DATE, ${real})`;
  });
  await pool.query(
    `INSERT INTO mandi_prices (commodity, market, district, state, min_price, max_price, modal_price, price_date, is_real)
     VALUES ${rowClauses.join(", ")}`,
    values
  );
}

export async function closePool() {
  if (pool) await pool.end();
}
