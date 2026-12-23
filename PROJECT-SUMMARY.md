# AgriSense — What We Built, What's Real, What's Simulated

A plain-language summary of the whole project, for you, your team, or
anyone (including a judge) who asks "wait, is this actually using real
satellite data?" Read this alongside `PRD.md` (the problem/goals),
`ARCHITECTURE.md` (the technical how), and `PHASES.md` (what's left).

---

## 1. What we achieved

Starting point: a working dashboard that pulled real satellite data over
a draggable map region, aimed at an analyst-style user.

Over this project we turned that into a two-audience product:

- **Farmer Mode** — the default view. One field at a time, a green/amber/
  red health light, one plain-language instruction, EN/Hindi toggle, a
  "Listen" button that reads the advice aloud, and a one-tap "Use my
  location" GPS button so a farmer never has to type coordinates.
- **Officer/Detailed view** — the original dashboard, kept for anyone who
  wants the full technical picture: NDVI/SAR numbers, per-parcel stress
  gauges, confidence scores, and a real-vs-simulated data badge on every
  reading.
- **Alerts & Advisories panel** — auto-flags every field at moderate
  stress or worse, with a mock SMS-style message you can preview and copy
  per field.
- **8-week stress trend** — a small chart (officer view) and a plain "getting
  better / worse / about the same" indicator (farmer view) per field.
- **Location control, two ways** — one-tap GPS ("Use my location") or
  typed coordinates, available in both views. Map-dragging was removed
  in favor of these (it wasn't usable one-handed on a phone, and even
  typed coordinates need a second app to look up — GPS removes that
  friction entirely). Either method now also auto-triggers a full
  real-data refresh, and the map now actually pans to follow it (an
  early version silently didn't).
- **Five planning docs** (`PRD.md`, `ARCHITECTURE.md`, `DESIGN.md`,
  `PHASES.md`, `.cursorrules`) so the project's reasoning is documented,
  not just the code.
- **Real regional crop-dominance reading** — a NASA GFSAD dataset queried
  via Earth Engine, honestly labeled as one value per region (1km
  resolution) rather than per-field, since that's genuinely all the data
  supports.
- **Four real bugs found and fixed** along the way: the map not
  re-centering when you changed location, the backend caching an
  *expired-token error* as if it were valid data for 15 minutes at a time,
  Hindi text-to-speech silently failing with no Hindi voice installed
  (now shows an honest message and picks the best available voice), and
  a debugging gap where the crop-dominance endpoint's logs were
  indistinguishable from the other three endpoints' — fixed with a
  dedicated `[crop-dominance]` log tag.

---

## 2. What's REAL — actual satellite/government data

This is the part worth being proud of and worth stating precisely to
judges, because it's the least common thing for a student project to
actually have:

| Data | Source | How it gets in |
|---|---|---|
| Land-use/land-cover classification | ISRO/NRSC **Bhuvan** API (`bhuvan-app1.nrsc.gov.in`) | Backend (`server.mjs`) calls Bhuvan's LULC endpoint for your region/parcels, using NRSC's official LULC 50K classification scheme |
| Vegetation health (NDVI) | **Sentinel-2** (Copernicus/ESA), accessed via **Google Earth Engine** | Backend computes a real NDVI composite per parcel when Earth Engine is configured |
| Soil/surface moisture proxy (SAR) | **Sentinel-1** radar backscatter, via Google Earth Engine | Same pipeline as above — this is what "REAL — Sentinel-2/1" badge in the officer view refers to |
| Regional crop dominance (ONE reading per region, not per-field) | **NASA GFSAD1000** crop dominance map, via Google Earth Engine (`USGS/GFSAD1000_V0`) | Backend queries the most-common crop-dominance class over your whole region at 1km resolution — real, but too coarse to assign to individual parcels (see the simulated-data table below for why per-field crop type still isn't real) |
| WhatsApp advisory delivery (optional) | Meta's own WhatsApp Cloud API | Backend calls Meta's Graph API directly to send the real advisory text to a real phone number over WhatsApp — free tier, but only delivers to up to 5 numbers you've explicitly added as verified test recipients. Needs your own Meta developer setup; the app works fine without it, just without real sending |
| Base map imagery | Esri World Imagery | Always real, always free, no key needed |

**Important honesty note:** these are only "live" if two things are true
at the moment you click a "Fetch real..." button: (1) `node server.mjs`
is running, and (2) your Bhuvan token / Earth Engine service account key
are valid. If either is missing or expired, the app automatically falls
back to **one saved static snapshot** of this same real data (captured
once, stored in `src/data/*.json`) — so it's still real data, just not
freshly re-fetched. The UI is supposed to tell you which one you're
looking at ("Live fetch" vs a snapshot timestamp) — this is the thing
that broke with the Bhuvan token expiry we debugged together.

---

## 3. What's SIMULATED — clearly labeled, deterministic, not random noise

Nothing in this list is "faked to look impressive" — it exists because
some inputs (per-field crop type, a farmer's actual planting choices,
week-by-week history) simply aren't available from any free public API,
and rather than leave those blank, the app fills them in a way that's
**consistent and honest about being simulated**:

| Simulated value | How it's generated | Why it's simulated, not real |
|---|---|---|
| Crop type per field (Sugarcane/Cotton/Wheat/Vegetables/Fallow) | Random pick, seeded by location, from a fixed 5-crop list | No public per-field satellite feed classifies crop type at this resolution for free. A real regional (not per-field) crop-dominance reading IS available and now wired in — see the REAL data table above; the 40 individual field values are still simulated because that dataset can't distinguish anything smaller than 1km |
| Growth stage (Sowing/Vegetative/Flowering/Maturity/Harvest-ready) | Random pick, seeded | Same reason — not derivable from NDVI alone without ground-truth |
| Soil moisture number shown when NOT in "REAL" mode | Formula: `38 − (stress × 26) + small random noise` | This is a *plausible-looking* number derived from the stress value, not a real moisture sensor or SAR reading — becomes real only when the officer view shows the "REAL — Sentinel-2/1" badge |
| Rainfall forecast (mm, next 5 days) | Random 0–14mm, seeded | No weather API is wired in yet — this is the one piece of "simulated" data with the least justification; a real forecast API (IMD, OpenWeather) would be a natural real upgrade |
| Vegetation stress value, when live/snapshot NDVI isn't available | Random, seeded, skewed toward lower stress | Falls back to this only when Earth Engine isn't configured/reachable |
| 8-week historical trend shape | A seeded random walk that always ends exactly at today's real-or-simulated stress value | There is no real archived weekly satellite record wired up — would need repeated historical Earth Engine composites, which is real work but out of scope so far |
| SMS/WhatsApp message *text* in the Alerts panel | Generated from the (real-or-simulated) irrigation numbers | The text itself is exactly what gets sent. Sending it for real (below) is optional and needs your own Meta WhatsApp Cloud API setup — without that, it's still just a preview |

**One detail worth knowing:** all of this simulated data is
**deterministic**, not random-every-time — it's seeded from your region's
coordinates (or the field's ID), so the same location always shows the
same simulated numbers on reload. That was a deliberate choice so demos
look consistent and repeatable, not different every time you refresh.

---

## 4. What's a REAL calculation, built on top of the above

Some numbers are 100% real *math*, even when their inputs are simulated —
worth distinguishing from "simulated data" above, since the formula
itself isn't fake:

- **Irrigation depth/volume/duration** — a genuine agronomic-style
  calculation (`irrigationFor()`): takes the stress band, the crop's own
  water-need factor, the field's area, and forecast rainfall, and
  computes mm needed → liters (via area) → minutes at an assumed flow
  rate. The *formula* is real engineering logic; it's only as accurate as
  its inputs (which, per §3, are sometimes simulated).
- **Region-to-field seeding** — the 40-field grid always regenerates
  consistently for the same location, using a real seeded-PRNG algorithm
  (`mulberry32`), not `Math.random()`.
- **Coordinate math for location jump/GPS** (`boundsFromCenter`) — genuine
  geographic math, recentering a bounding box on any lat/lon while keeping
  its size constant.

---

## 5. Outcome — where the project stands right now

- **Runs standalone**, no backend required, thanks to the static snapshot
  fallback — this was true from the start and we kept it true throughout.
- **Two real, working, distinct user experiences** (Farmer Mode vs
  Officer view) sharing one data/logic layer underneath — not two
  separate half-built apps.
- **Every simulated number is either labeled in the UI or documented
  here** — nothing is presented as real when it isn't.
- **Real bugs were found by testing, not by guessing** — the map
  re-centering issue and the stale-cached-error issue were both caught by
  you actually clicking through the app and reporting what you saw, which
  is exactly the right instinct before a live demo.
- **Not yet done** (see `PHASES.md` for the full list): confirming the
  exact SIH 2026 problem statement wording, the pitch deck, and a final
  pre-demo QA pass on your actual machine (Hindi rendering, voice
  readout, and the GPS button specifically need HTTPS or localhost to
  work — won't work over plain HTTP if you ever deploy this somewhere).

---

## 6. If a judge asks "is this real or fake?"

Short, honest answer you can give out loud:

> "The land-use and vegetation-health data comes from ISRO's Bhuvan API
> and Sentinel satellite imagery via Google Earth Engine — that part is
> genuinely live when our backend and API keys are working, and falls
> back to a saved real snapshot otherwise so the demo never breaks. We
> also pull a real NASA crop-dominance reading for the region, though
> that dataset is only 1km resolution, so it's one real number for the
> whole area, not per-field. What's still simulated is anything no free
> API can give us at field-level precision yet — exact per-field crop
> type, growth stage, and rainfall forecast — and we've deliberately
> labeled those in the UI rather than pretend they're live. The irrigation
> math and advisory logic on top of all of it is real, working code."
