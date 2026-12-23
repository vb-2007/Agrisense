# AgriSense — Architecture

## 1. High-level shape

```
┌───────────────────────────────┐      ┌──────────────────────────────┐
│  Browser (React SPA)          │      │  Local Node backend          │
│  src/App.jsx                  │◄────►│  server.mjs                  │
│  - Officer/Detailed view      │ HTTP │  /api/health                 │
│  - Farmer Mode view           │      │  /api/region  (Bhuvan)       │
│  - Leaflet map (no drag)      │      │  /api/parcels (Bhuvan)       │
│  - Static JSON fallback data  │      │  /api/ndvi    (Earth Engine) │
│                               │      │  /api/crop-dominance (E.E.)  │
└────────────────┬──────────────┘      └────────────────┬─────────────┘
                 │                                      │
                 │ falls back to                        │ proxies to
                 ▼                                      ▼
        src/data/*.json                     ISRO/NRSC Bhuvan WMS/API
        (committed snapshots)                Google Earth Engine API
```

The backend is **optional at all times**. The frontend pings
`/api/health` once on mount; if it's unreachable, every "live fetch"
feature simply doesn't offer itself, and the app renders from the
committed static snapshots in `src/data/`. This is a deliberate
demo-resilience decision, not a TODO — don't "fix" it by making the backend
required.

## 2. Frontend structure

Everything currently lives in `src/App.jsx` (~1500 lines). This is
intentional, not neglect — see "Why one file" below.

### State model

All state lives in `App()`, the single top-level component:

| State | Purpose |
|---|---|
| `regionBounds` | The single source of truth for "where are we looking" — `[[south,west],[north,east]]`. Drives the map, the field grid, and all data fetches. |
| `mode` | `"farmer"` \| `"officer"` — which top-level view renders |
| `lang` | `"en"` \| `"hi"` — Farmer Mode language |
| `selectedId` | Which of the 40 fields is currently focused, shared between views |
| `liveNdvi`, `liveRegion`, `liveParcels`, `liveCropDominance` | Results of live backend fetches, `null` until fetched |
| `backendOnline`, `hasEarthEngineKey` | Capability flags from `/api/health`, gate which "fetch real data" buttons appear |
| `showBhuvan`, `viewMode` | Officer-view-only display toggles |

`fields` is a `useMemo` derived from `regionBounds` + `liveNdvi`: it
always starts from `generateFields(seedFromBounds(regionBounds))`
(deterministic simulation), then overlays real stress values wherever
`liveNdvi` or the static NDVI snapshot has them. This merge order (live >
static snapshot > simulated) is the pattern to follow for any new
real/simulated data source.

### Two views, one data model

`App()` computes `fields`, `selectedId`, etc. once, then branches:

```js
if (mode === "farmer") return <FarmerView ... />;
return ( /* officer dashboard JSX */ );
```

`FarmerView` and the officer dashboard both read from the exact same
`fields` array and the exact same `irrigationFor()` function — they never
compute health/advisory independently. If you're tempted to special-case
logic differently per view, that's usually a sign the logic belongs in a
shared function instead (e.g. `farmerHealth(band)` maps the same stress
band both views already agree on into farmer-friendly buckets).

### Key shared functions (module scope, not component-local)

- `generateFields(seed)` — deterministic simulated field grid
- `generateStressHistory(field, weeks)` — deterministic simulated 8-week
  trend, always ending at the field's real-or-simulated current stress
- `irrigationFor(field)` — the one irrigation-math function; both views
  call this, never duplicate its logic
- `stressBandFor(value)` — maps a 0–1 stress value to a named band + color
- `boundsFromCenter(lat, lon, refBounds)` — recenters a bounds box without
  resizing it, used by `CoordinateJump`
- `seedFromBounds(bounds)` — turns a location into a stable PRNG seed

### Why one file (for now)

The component tree is shallow and almost everything shares state through
props from `App()`, not through deep trees — splitting it currently buys
little except import bookkeeping. Split when (a) a component exceeds
~150 lines AND (b) it has no shared state with `App()` beyond its own
props (see `.cursorrules`). `FarmerView` and `AlertsPanel` are the closest
current candidates but aren't split yet.

## 3. Backend (`server.mjs`)

Plain Node `http` server (no framework), five endpoints:

- `GET /api/health` — reports whether the server is up and whether an
  Earth Engine service account key is configured
- `GET /api/region` — proxies a Bhuvan LULC stats call for the current
  bounds (cheap, ~1 call)
- `GET /api/parcels` — proxies per-parcel Bhuvan LULC for all 40 parcels
  (~20s)
- `GET /api/ndvi` — computes real NDVI (Sentinel-2) + SAR (Sentinel-1)
  composites per parcel via Earth Engine (can take minutes)
- `GET /api/crop-dominance` — queries `USGS/GFSAD1000_V0` (NASA GFSAD,
  1km resolution) via Earth Engine for the region's dominant crop class;
  one value for the whole region, not per-parcel — see
  `CROP_DOMINANCE_CLASSES` in `server.mjs` for the class table. Its log
  lines are tagged `[crop-dominance]`, distinct from the other three
  endpoints' generic logging, specifically so a failure here is
  traceable amid the much noisier per-parcel NDVI logging.

All four data endpoints exist purely to work around Bhuvan/Earth Engine
not supporting direct browser `fetch()` (CORS) — the backend does nothing
but proxy and reshape, no business logic lives here. Advisory text,
irrigation math, and health classification all live in the frontend.

Both Bhuvan-backed endpoints (`/api/region`, `/api/parcels`) explicitly
check Bhuvan's response body for an `error` field before treating it as
valid data — Bhuvan returns HTTP 200 even when a request fails (e.g. an
expired token), so without this check a failure looks identical to real
data and was previously getting cached as such for the full 15-minute
TTL. A batch where every parcel failed is never cached, for the same
reason.

## 4. Data flow for a location change

There is no map-dragging — location only changes via `CoordinateJump`,
either GPS (`navigator.geolocation`) or typed coordinates. Both funnel
through the same path:

1. User taps "Use my location" or submits typed coordinates →
   `setRegionBounds(boundsFromCenter(lat, lon, regionBounds))`
2. `fields` (`useMemo`) recomputes: reseeds simulated grid from
   `seedFromBounds(newBounds)`, keeps whatever real data is still cached
   in `liveNdvi`/static snapshot (keyed by field ID, so it silently goes
   stale for the new location until refetched — this is a known
   limitation, see PRD.md)
3. A debounced (`800ms`) `useEffect` fires **all four** real-data fetches
   for the new bounds if the backend is online: `/api/region` (cheap),
   `/api/parcels` (~20s), `/api/ndvi` (can take minutes), and
   `/api/crop-dominance`. This is intentionally safe to do automatically
   now — it wasn't when drag-to-relocate existed, since drag fired a
   continuous stream of bounds updates per mouse-move frame; a one-shot
   GPS/coordinate action has no such risk.
4. `FitBoundsOnChange` (a `useMap()`-based effect keyed on `regionBounds`)
   pans/zooms the visible map to the new location — this replaced an
   earlier `FitBoundsOnce` that only ran on mount and silently never
   re-centered on subsequent changes, a real bug caught via testing.
5. Field grid redraws, both views re-render from the same updated `fields`

## 5. Static data snapshots (`src/data/`)

- `lulc-stats.json` — one-time region-level Bhuvan snapshot
- `lulc-parcels.json` — one-time per-parcel Bhuvan snapshot
- `ndvi-stress-parcels.json` — one-time per-parcel NDVI/SAR snapshot

Regenerated by `scripts/fetch-lulc.mjs`, `scripts/fetch-lulc-parcels.mjs`,
`scripts/fetch-ndvi-parcels.mjs` respectively (run manually, not on
build). These exist so the app never has a "no data" empty state even
with zero setup.

## 6. External dependencies worth knowing

- **Esri World Imagery** — public basemap tiles, no key required, always
  works
- **ISRO/NRSC Bhuvan WMS** — thematic overlay + LULC data; URL/layer name
  in `BHUVAN_WMS` const must be re-verified periodically (Bhuvan doesn't
  guarantee stable layer names)
- **Google Earth Engine** — real NDVI/SAR; requires a service account key
  (`service-account.json`, gitignored) — entirely optional, gated by
  `hasEarthEngineKey`
