# AgriSense — Phases

Tracks what's built vs. planned. Update this file's status markers when a
phase's scope changes — don't let it silently drift from the code (see
`.cursorrules`).

Legend: ✅ done · 🚧 in progress · ⬜ not started

## Phase 0 — Core data pipeline (✅ done)

- Real Bhuvan LULC region + per-parcel fetch (backend proxy)
- Real Sentinel-2/1 NDVI + SAR via Earth Engine (backend proxy)
- Static JSON snapshot fallback for all three, so the app never has an
  empty/broken state with no backend running
- 40-parcel grid generation over the monitored region
- Deterministic simulated crop type / growth stage / soil moisture /
  rainfall (seeded, clearly labeled as simulated in the UI)
- Irrigation recommendation engine (`irrigationFor`)

## Phase 1 — Officer/Detailed dashboard (✅ done)

- Map view with crop-type and moisture-stress overlays
- Per-parcel detail panel (crop, stage, stress gauge, irrigation card)
- Bhuvan LULC WMS overlay toggle
- ~~Region drag-to-relocate~~ — removed in Phase 3.5, see below

## Phase 2 — Farmer usability (✅ done)

Trigger: app needed to be usable by the actual end user (a farmer), not
just an analyst. See DESIGN.md §1 for why this is a separate design, not a
simplified officer view.

- Farmer Mode: one field at a time, traffic-light health, plain-language
  instruction card
- EN / हिं language toggle for all farmer-facing strings
- Text-to-speech ("Listen") for the status + instruction
- Field-by-field prev/next navigator + tappable field grid picker
- Mode toggle between Farmer Mode and Officer/Detailed view (Farmer Mode
  is the default landing view)

## Phase 3 — Advisory & trend features (✅ done)

- **Alerts & Advisories panel** (officer view): auto-flags fields at
  moderate stress or worse, severity breakdown summary, dropdown to select
  one flagged field at a time, mock SMS/WhatsApp-style message preview +
  copy-to-clipboard. (Redesigned from an expandable full-list layout to a
  summary + dropdown after the full-list became unreadable at ~30+ flagged
  fields — see git history / conversation log for the before/after.)
- **Alert banner** (Farmer Mode): "X fields need attention" / "All fields
  look fine today" banner, taps through to the most urgent field
- **8-week stress trend**: deterministic simulated sparkline (officer
  view) + plain up/down/steady indicator (Farmer Mode), both derived from
  the same `generateStressHistory()` function
- **Coordinate entry** (`CoordinateJump`, both views): type a lat/lon to
  recenter the monitored region without resizing it.

## Phase 3.5 — Location UX overhaul (✅ done)

Trigger: drag-to-relocate wasn't actually usable by a farmer (needs a
mouse and precision), and even coordinate entry needs a second app
(Google Maps) to look up lat/lon — friction for exactly the audience
Farmer Mode was built to remove friction for.

- **Removed map-dragging entirely** — the region box is now a static
  visual outline; `RegionCorners`, its custom marker icon, and drag-state
  tracking were all deleted, along with the now-unused `Marker`/`L`
  (leaflet) imports
- **"Use my location" (GPS)** — one-tap relocate via
  `navigator.geolocation`, primary action in Farmer Mode, secondary
  option in Officer view; handles permission-denied/unsupported/timeout
  with translated error messages instead of failing silently
- **Auto-fetch integrated** — any location change (GPS or coordinate
  entry) now automatically fetches all four real datasets — region
  summary, all 40 parcels, NDVI/SAR, and crop dominance — with zero
  manual button presses. Safe to do now specifically because location
  changes are discrete one-shot actions, not a stream of drag-frame
  updates. Manual "Fetch real..." buttons remain, for re-fetching the
  same area without relocating.
- **Map auto-recenter fixed** — `FitBoundsOnce` (fired only on mount) was
  replaced with `FitBoundsOnChange` (fires on every `regionBounds`
  change), a real bug found via testing: coordinate entry previously
  updated the field grid/data but never actually panned the visible map.
- **Real regional crop dominance added** — `USGS/GFSAD1000_V0` (NASA
  GFSAD, 1km resolution) queried via Earth Engine, one honest real data
  point per region rather than pretending 40 fields can each have a real
  crop type at that resolution. New `/api/crop-dominance` backend
  endpoint, with its own `[crop-dominance]`-tagged log lines (a real
  debugging gap fixed after the shared generic log messages made it
  impossible to trace a failure to this specific endpoint).
- **Hindi text-to-speech hardened** — explicit voice selection (not just
  setting `.lang` and hoping), polling fallback for browsers where
  `onvoiceschanged` never fires, and a watchdog timer that surfaces an
  honest error if speech synthesis silently produces no sound — a real
  gap (Windows/Edge with no Hindi voice pack installed reads only
  numerals aloud and skips Devanagari text entirely, with zero error
  otherwise).
- **Backend caching bug fixed**: Bhuvan's `invalid_token` error response
  (HTTP 200, error in the body) was being cached as if it were valid data
  for 15 minutes — found via testing after a token refresh didn't seem to
  take effect. `fetchBhuvan()` now throws on Bhuvan's own error field, and
  all-failed batches are never cached.

## Phase 4 — SIH submission readiness (🚧 in progress)

- ⬜ Confirm exact SIH 2026 problem statement wording once the official
  list is released (tracking candidate: "Smart Crop Advisory System for
  Small and Marginal Farmers," Government of Punjab, Agriculture/FoodTech/
  Rural Development theme) and align PRD.md's problem framing to the exact
  PS text
- ⬜ Pitch deck / PPT — required at SIH idea-submission stage, separate
  deliverable from the app itself
- ⬜ Landing/persona screen ("I am a Farmer" / "I am an Officer") as an
  explicit entry point, instead of just defaulting to Farmer Mode with a
  small toggle — optional polish, discussed but not committed to yet
- ⬜ Feasibility/cost narrative for the pitch (data cost, hardware
  assumptions, scaling path to real SMS delivery)
- ⬜ Pre-demo QA pass: click through both views end-to-end with and
  without the backend running, test coordinate entry with invalid/edge-
  case input, verify Hindi rendering and text-to-speech on the actual demo
  machine/browser

## Phase 3.6 — Real WhatsApp delivery (✅ done)

- New `POST /api/send-whatsapp` backend endpoint, calling Meta's own
  WhatsApp Cloud API directly (Graph API, Bearer token, JSON body) —
  genuinely sends the advisory text over WhatsApp, not a mock
- Uses Meta's free developer test tier (`META_WHATSAPP_TOKEN` +
  `META_PHONE_NUMBER_ID`) — no business verification needed, but only
  delivers to up to 5 phone numbers you've explicitly added and verified
  as recipients in Meta's dashboard. Chosen over Twilio's sandbox
  specifically because it has no 30-day account expiration — Twilio's
  trial clock would have run out before a demo date more than a month
  out; Meta's free test tier doesn't expire on a calendar timer.
- `/api/health` reports `hasWhatsAppConfig`; the Alerts panel only shows
  the phone-number field and "Send via WhatsApp" button when it's
  actually configured, same gating pattern as the Earth Engine buttons
- Meta's own error payloads are surfaced directly (e.g. "recipient phone
  number not in allowed list") rather than a generic failure — same
  honesty pattern as the rest of the backend's error handling
- Entirely optional: omitting the Meta env vars leaves the Alerts panel
  exactly as it was — preview + copy, no sending

## Deliberately deferred (not current-phase, don't build unless asked)

- Production WhatsApp Business API at scale (registered business phone
  number, approved message templates, no 5-recipient cap) — the current
  integration is Meta's own free developer/test tier, real but
  demo-scoped, not a public rollout path
- User accounts / per-farmer login and data isolation
- Crop disease/pest detection
- Yield prediction
- Payment/subsidy integration
- Splitting `App.jsx` into multiple files (see ARCHITECTURE.md §2 "Why one
  file" — revisit only if a component crosses the stated threshold)
