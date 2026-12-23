# AgriSense — Product Requirements Document

## 1. Problem

Small and marginal farmers in India generally lack timely, actionable
insight into their crops' water stress and health. Two separate gaps exist:

- **Data gap**: satellite-derived crop/soil signals (NDVI, SAR backscatter,
  land-use classification) exist and are public (ISRO/Bhuvan, Sentinel via
  Earth Engine), but are locked behind GIS tooling, technical dashboards,
  and English-only interfaces that a smallholder farmer cannot use.
- **Usability gap**: even when agri-tech dashboards exist, they're built
  for agronomists/officers (percentages, NDVI values, mm/m³/duration
  figures) — not for a farmer glancing at a phone in a field.

Closest matching SIH problem statement (pending official 2026 confirmation):
**"Smart Crop Advisory System for Small and Marginal Farmers"** — Agriculture,
FoodTech & Rural Development theme, Government of Punjab (2025 numbering:
SIH25010; carried the same PS family in prior years, likely to recur).

## 2. Goal

Build one product that serves two real users from the same underlying
satellite data:

- **An officer/analyst** who needs the technical detail, wants to verify
  data provenance, and monitors many fields at once.
- **A farmer** who needs one plain-language instruction per field, in
  their language, with minimal reading and no jargon.

Both should be answering the same underlying question — "does this field
need water, and when" — at different levels of resolution.

## 3. Users & personas

| Persona | Needs | Current view |
|---|---|---|
| Small/marginal farmer | "Is my field OK? What do I do?" One glance, one action. | Farmer Mode |
| Agriculture officer / extension worker | Verify data, monitor many farmers' fields, export/cite figures | Officer/Detailed view |
| SIH judge (secondary but real) | Assess technical credibility, real-vs-simulated honesty, feasibility | Officer/Detailed view + README |

## 4. Core user stories

1. As a farmer, I open the app and immediately see whether any of my
   fields need attention today, in my language.
2. As a farmer, I tap into a field and get one instruction ("water this
   field, about X mm, within Y days") without needing to interpret a
   percentage or a chart.
3. As a farmer, I can have the instruction read aloud instead of reading it.
4. As a farmer, I can relocate to my actual field's coordinates with one
   tap (GPS), without needing to type or understand a map at all.
5. As an officer, I can see per-field NDVI/SAR/LULC data, confidence
   scores, and irrigation math (depth/volume/duration), and can tell at a
   glance which numbers are real satellite reads vs. simulated.
6. As an officer, I can see which fields are flagged and preview/copy the
   exact advisory message that would be sent to a farmer.
7. As an officer, I can see an 8-week trend per field, not just today's
   snapshot.
8. As anyone, I can move the monitored region via one-tap GPS or by typing
   exact coordinates — both trigger a full real-data refresh automatically.

## 5. Feature scope (current state — see PHASES.md for what's next)

**Done:**
- Real ISRO/Bhuvan LULC snapshot (region + per-parcel) via static JSON or
  live backend fetch
- Real NDVI/SAR stress via Earth Engine (backend-dependent), with graceful
  fallback to simulated stress
- Real regional crop-dominance reading (NASA GFSAD1000, 1km resolution —
  one value per region, not per-field) via Earth Engine
- 40-parcel grid over the monitored region, crop-type view and
  moisture-stress view
- Deterministic simulated crop type, growth stage, soil moisture, rainfall
  forecast (clearly labeled where not real)
- Irrigation recommendation engine (depth/volume/duration/window) driving
  both views
- Farmer Mode: traffic-light health, plain-language instruction, EN/HI
  toggle, text-to-speech (with graceful no-Hindi-voice-installed
  detection), field-by-field navigator
- Alerts & Advisories panel (officer): auto-flagged fields, mock
  SMS/WhatsApp-style message preview + copy
- 8-week stress trend: sparkline (officer), plain up/down indicator (farmer)
- Location control (both views): one-tap GPS ("Use my location") or typed
  coordinates — the only two ways to relocate; map-dragging was removed
  in favor of these. Either one auto-triggers a full real-data refresh
  (region, parcels, NDVI/SAR, crop dominance) for the new area.

**Explicitly out of scope for now:**
- Real SMS/WhatsApp delivery (message content is real, sending is mocked)
- User accounts / multi-farmer data isolation
- Crop disease/pest detection
- Yield prediction
- Payment/subsidy integration

## 6. Non-functional requirements

- Must run and demo with **zero backend** (`node server.mjs` not running) —
  static snapshots are the floor, not an error state.
- Must build and run via `npm install && npm run dev` on a judge's machine
  with no other setup.
- Every simulated data point must be visibly distinguishable from real
  satellite data in the UI (see `.cursorrules` rule 1).
- Farmer Mode must be usable by someone unfamiliar with NDVI, percentages,
  or technical dashboards — plain language and iconography only.

## 7. Success criteria for SIH submission

- App runs end-to-end in front of judges without crashing regardless of
  backend/network state.
- Judges can clearly see (a) real satellite data is genuinely being used,
  and (b) the farmer-facing surface is meaningfully different from a
  "shrunk dashboard."
- Pitch deck (see separate deliverable, not yet built — PHASES.md) maps
  every claim in the PPT to something actually running in the app.
