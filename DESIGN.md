# AgriSense — Design

## 1. Two audiences, two designs (not one design, two sizes)

The single biggest design decision in this app: **Farmer Mode is not a
simplified version of the Officer dashboard.** They solve the same
underlying question ("does this field need water") for people with
fundamentally different needs, so they're built as separate visual
languages sharing only the data layer.

| | Officer / Detailed | Farmer Mode |
|---|---|---|
| Unit of info | Percentages, mm, m³, hours, confidence % | Green/Amber/Red + one sentence |
| Density | Everything visible: map, grid, gauges, panels | One field at a time |
| Navigation | Click any of 40 parcels on a grid/map | Prev/Next through fields, one at a time |
| Language | English, technical | EN/HI toggle, plain language only |
| Literacy assumption | Comfortable with dashboards/GIS terms | Icons + short sentences + optional voice |
| Tone | Mission-control / instrumented | Calm, reassuring, actionable |

If a future feature seems to need "a simpler version" of an officer
component, that's usually the wrong instinct — ask what the farmer
actually needs to *decide*, and design for that decision directly, the
way Farmer Mode's instruction card ("Water this field — about 24mm. Best
time: within 1–2 days.") replaces the officer's separate depth/volume/
duration/window grid entirely rather than shrinking it.

## 2. Color system

Single shared token object `C` in `App.jsx` — dark, low-saturation,
"mission control" palette used by both views (Farmer Mode keeps the same
dark background; the *content density* changes, not the visual identity):

```js
bg: "#0A0F0C"        // near-black green-tinted background
panel: "#121813"     // card background
panelAlt: "#171F19"  // nested/secondary card background
border: "#243128"    // default border
text: "#EDEAE0"      // primary text (warm off-white)
textMuted: "#8FA096" // secondary text
textFaint: "#576359" // tertiary/label text
veg: "#7FB069"        // vegetation green — primary accent
water: "#5B9AAE"      // water blue — irrigation figures
amber: "#E08B3E"      // caution/attention
signal: "#D9534F"     // alert/urgent red
```

Farmer Mode's traffic-light health colors (`HEALTH_STYLE`) are a distinct,
slightly higher-saturation trio layered on top of this base, precisely
because health status needs to read instantly at a glance, unlike the
officer view's more subdued stress-band gradient (`STRESS_BANDS`):

```js
good:   #5FAE68   (green)
watch:  #E0B23E   (amber)
urgent: #D9534F   (red — same as `C.signal`)
```

Never introduce a new ad-hoc hex color for status — extend `STRESS_BANDS`
or `HEALTH_STYLE`, whichever view it belongs to, so the two systems stay
internally consistent.

## 3. Typography & density

- Officer view: `font-mono` for nearly all data/labels (reinforces
  "instrument panel" feel), small type sizes (10–14px), high information
  density is intentional
- Farmer Mode: default sans font, larger type (base 16px+ for the
  instruction text, 24px for the health label), generous padding,
  deliberately low density — never more than one field's data on screen
  at once

## 4. Iconography

`lucide-react` throughout. Officer view uses more technical icons
(Satellite, Radio, BarChart3, RadioTower). Farmer Mode restricts itself to
a small, universally legible set tied to meaning, not decoration:

- Leaf → healthy
- Sun → watch/caution
- Droplets → needs water/urgent
- CloudRain → rain forecast
- Volume2 → listen (text-to-speech)
- TrendingUp/TrendingDown/Minus → trend direction
- Bell → alerts
- MapPin → location/coordinates

Keep this list closed rather than growing it per-feature — a farmer
learns "droplet = water needed" once; adding more icon meanings erodes
that.

## 5. Layout patterns

- Officer view: `max-w-6xl` centered, grid-based multi-panel dashboard,
  designed for a laptop/tablet screen primarily (this is the "judge-facing"
  view as much as the "officer-facing" one)
- Farmer Mode: `max-w-md` centered, single-column, designed mobile-first —
  assume a farmer is on a phone, not a laptop. Every interactive element
  in Farmer Mode should be comfortably tappable (buttons sized ≥44px where
  used as primary actions — see the 48×48px prev/next navigator buttons)

## 6. Honesty-in-UI pattern (real vs. simulated data)

This recurs throughout and is a design principle, not just a data rule:
wherever a number could be mistaken for "real satellite data" but isn't,
the UI must say so inline, not just in a README. Existing examples to
follow:

- The `REAL — Sentinel-2/1` pill only appears when `selected.realStress`
  is true; otherwise the officer panel shows simulated soil moisture with
  no such badge
- The trend sparkline caption explicitly says "Simulated trend shape
  ending at today's reading"
- The alerts panel SMS preview is labeled "Mock only — no SMS/WhatsApp
  gateway connected yet"

When adding a new feature that mixes real and simulated data, add the
equivalent inline disclosure — don't rely on the person reading
documentation to know which numbers to trust.

## 7. Motion & feedback

Minimal, functional only — no decorative animation:
- `scale(1.06)` transform + outline on the selected parcel in the grid
- Copy button flips to a checkmark + "Copied" label for 1.5s
- No page transitions, no loading skeletons beyond simple text
  ("fetching…", "Fetching 40 parcels… (~20s)") — the honesty principle
  extends to timing: buttons that trigger slow operations say roughly how
  slow up front.

## 8. Accessibility notes (current gaps, not yet addressed)

- Color is not the only signal for health status in Farmer Mode (icon +
  text label always accompany the traffic-light color), but officer-view
  stress bands rely on color+label without an icon — acceptable for its
  technical audience but worth revisiting if this ever needs to meet a
  stricter accessibility bar
- No keyboard navigation has been explicitly tested for the field grid or
  the coordinate-entry/GPS controls; mouse/touch only currently
