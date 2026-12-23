import React, { useState, useMemo, useEffect } from "react";
import { MapContainer, TileLayer, WMSTileLayer, Rectangle, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import "./App.css";
import InstallAppButton from "./components/InstallAppButton.jsx";
import {
  Leaf,
  Droplets,
  Satellite,
  AlertTriangle,
  CloudRain,
  Radio,
  ChevronRight,
  ChevronLeft,
  RadioTower,
  BarChart3,
  Volume2,
  Sprout,
  LayoutGrid,
  Sun,
  Bell,
  TrendingUp,
  TrendingDown,
  Minus,
  MapPin,
  Download,
  Cloud,
  IndianRupee,
  Users,
} from "lucide-react";

/* =============================================================================
   REAL ISRO LULC DATA
   -----------------------------------------------------------------------------
   This reads src/data/lulc-stats.json — a local snapshot of real ISRO/NRSC
   Bhuvan land-use statistics for the pilot region, fetched via
   scripts/fetch-lulc.mjs (run: `node scripts/fetch-lulc.mjs`).

   It's a snapshot, not a live call, on purpose: Bhuvan's API isn't set up for
   direct browser fetch() calls (CORS), so pulling it once server-side and
   committing the JSON gives you a stable, honest "real ISRO data" source that
   won't break mid-demo. Re-run the script any time you want a fresh pull.
============================================================================= */
// Static import — Vite bundles JSON natively. A placeholder file ships with
// the project (src/data/lulc-stats.json, fetchedAt: null) so this import
// never breaks the build; scripts/fetch-lulc.mjs overwrites it with real data.
import lulcSnapshot from "./data/lulc-stats.json";
import lulcParcelsStatic from "./data/lulc-parcels.json";
import ndviStressStatic from "./data/ndvi-stress-parcels.json";

// Backend (server.mjs) — proxies Bhuvan requests server-side to avoid
// browser CORS. Run it separately: `node server.mjs`. If it's not running,
// the app quietly falls back to the static snapshots above.
//
// In production this must point at your deployed backend, not localhost —
// set VITE_BACKEND_URL at build time (Vite only exposes env vars prefixed
// VITE_ to the client bundle; this URL is public info, not a secret, so
// that's fine — the actual secrets stay server-side, see server.mjs).
const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:5174";

/* =============================================================================
   ISRO / BHUVAN CONFIG — replace before your demo
   -----------------------------------------------------------------------------
   The satellite base layer below (Esri World Imagery) is a public, no-key
   basemap so the map works out of the box. The Bhuvan overlay is ISRO/NRSC's
   actual thematic WMS layer (e.g. Land Use / Land Cover) and needs YOUR exact
   layer URL — Bhuvan does not publish one universal, permanently-stable URL.

   To get it:
   1. Go to https://bhuvan.nrsc.gov.in -> Thematic Services.
   2. Open the layer you want (e.g. LULC 50K, Agriculture Drought Assessment).
   3. Use "Add to Map" / "WMS info" to copy the exact service URL + layer name.
   4. Paste them into BHUVAN_WMS below. Toggle "Bhuvan overlay" in the app to
      confirm it renders before your demo — WMS layer names change over time.
============================================================================= */
const BHUVAN_WMS = {
  url: "https://bhuvan5.nrsc.gov.in/bhuvan/wms", // ⚠️ verify via Bhuvan Thematic Services
  layers: "lulc:lulc50k_1516",                    // ⚠️ placeholder — replace with your layer name
  format: "image/png",
  transparent: true,
  version: "1.1.1",
};

const REGION_CENTER = [19.9975, 73.7898]; // Nashik block, Maharashtra — initial default
const DEFAULT_REGION_BOUNDS = [
  [19.965, 73.75],
  [20.03, 73.83],
];

// ---------------------------------------------------------------------------
// Design tokens — light theme. The two reference dashboards (a dark
// sidebar+world-map admin panel, and a dark govtech scheduler with a map
// pane) get reinterpreted here on a warm, light "field mist" surface: white
// cards, a soft sage-tinted background and hairlines, and deep, saturated
// accents (not pastel) so text stays legible on white. The satellite/pixel
// map panels stay intentionally dark — a deliberate "night surface" inset
// into the light shell, echoing both references' dark map hero.
// ---------------------------------------------------------------------------
const C = {
  bg: "#F5F6EF",
  panel: "#FFFFFF",
  panelAlt: "#EEF1E5",
  border: "#DEE4D2",
  borderSoft: "#E8ECE0",
  text: "#1D2A1E",
  textMuted: "#5B6B58",
  textFaint: "#8B9986",
  soil: "#9C6B41",
  veg: "#3C7A34",
  water: "#276C8A",
  amber: "#A8600F",
  signal: "#B33B2E",
};

const STRESS_BANDS = [
  { key: "none", label: "No stress", max: 0.2, color: "#3C7A34" },
  { key: "mild", label: "Mild", max: 0.4, color: "#6E7A2E" },
  { key: "moderate", label: "Moderate", max: 0.6, color: "#A8790F" },
  { key: "high", label: "High", max: 0.8, color: "#B35A1F" },
  { key: "severe", label: "Severe", max: 1.01, color: "#B33B2E" },
];

const CROPS = [
  { name: "Sugarcane", color: "#5C8A4A", waterFactor: 1.3 },
  { name: "Cotton", color: "#C9C2A8", waterFactor: 1.0 },
  { name: "Wheat", color: "#CBA35C", waterFactor: 0.9 },
  { name: "Vegetables", color: "#8FA84A", waterFactor: 0.8 },
  { name: "Fallow", color: "#5A5148", waterFactor: 0 },
];

const STAGES = ["Sowing", "Vegetative", "Flowering", "Maturity", "Harvest-ready"];

// The two map/pixel-grid panels stay a deliberate dark "night surface" in an
// otherwise light shell — see the design-tokens comment above.
const MAP_BG = "#0B120E";

const SENSORS = [
  { name: "Sentinel-2", type: "Optical" },
  { name: "LISS-IV", type: "Optical" },
  { name: "Sentinel-1", type: "SAR" },
  { name: "EOS-4", type: "SAR" },
];

// ---------------------------------------------------------------------------
// Farmer Mode — plain-language strings, English + Hindi.
// Kept separate from the technical dashboard copy on purpose: an officer
// wants precision (mm, m³, confidence %), a farmer wants one clear
// instruction. Add more languages here later by adding another key.
// ---------------------------------------------------------------------------
const T = {
  en: {
    farmerToggle: "Simple View",
    officerToggle: "Detailed View",
    myFields: "My Fields",
    fieldOf: (n, total) => `Field ${n} of ${total}`,
    prev: "Previous field",
    next: "Next field",
    healthGood: "Field is healthy",
    healthWatch: "Keep an eye on this field",
    healthUrgent: "Needs water soon",
    rainForecast: "Rain expected in next 5 days",
    noRainForecast: "No rain expected in next 5 days",
    mm: "mm",
    instructionHold: "No need to water now. Recheck in a few days.",
    instructionWater: (mm, window) => `Water this field — about ${mm} mm. Best time: ${window}.`,
    windowUrgent: "within the next 1–2 days",
    windowSoon: "within the next 3 days",
    windowLater: "within the next 5 days",
    windowNone: "not needed right now",
    fallow: "No crop is growing in this field right now.",
    listen: "Listen",
    noHindiVoice: "No Hindi voice found on this device — playing with the closest available voice instead.",
    speechFailed: "Couldn't play audio. Try again, or check your device's volume/text-to-speech settings.",
    speechUnsupported: "This browser doesn't support reading text aloud.",
    stageLabel: "Stage",
    cropLabel: "Crop",
    stageNames: { Sowing: "Sowing", Vegetative: "Growing", Flowering: "Flowering", Maturity: "Ripening", "Harvest-ready": "Ready to harvest", Fallow: "No crop" },
    cropNames: { Sugarcane: "Sugarcane", Cotton: "Cotton", Wheat: "Wheat", Vegetables: "Vegetables", Fallow: "Empty field" },
    lastChecked: "Last checked from satellite",
    tapAField: "Tap a field below to check it",
    alertsNeedAttention: (n) => n === 1 ? "1 field needs attention" : `${n} fields need attention`,
    allFieldsOk: "All fields look fine today",
    viewAlerts: "View",
    trendImproving: "Getting better over the past 2 months",
    trendWorsening: "Getting worse over the past 2 months",
    trendSteady: "About the same over the past 2 months",
    enterCoordinates: "Enter coordinates",
    latitude: "Latitude",
    longitude: "Longitude",
    apply: "Apply",
    cancel: "Cancel",
    invalid: "Enter a valid latitude (-90 to 90) and longitude (-180 to 180).",
    changeLocation: "Change location",
    useMyLocation: "Use my location",
    locating: "Finding you...",
    locationDenied: "Location permission was denied. Please allow location access, or enter coordinates manually.",
    locationFailed: "Couldn't get your location. Please try again, or enter coordinates manually.",
    locationUnsupported: "This device doesn't support location. Please enter coordinates manually.",
    orEnterManually: "Or enter coordinates manually",
    weatherTitle: "Weather", weatherToday: "Today", weatherForecast5: "5-day forecast", weatherLoading: "Loading weather…", weatherUnavailable: "Weather data unavailable right now.", weatherRain: "Rain", weatherHumidity: "Humidity",
    mandiTitle: "Market Price", mandiModal: "Typical price", mandiMin: "Min", mandiMax: "Max", mandiPerQuintal: "per quintal", mandiUnavailable: "Market price unavailable right now.", mandiMarket: "Market", mandiSource: "Source: data.gov.in (Agmarknet)",
    selectFieldAlert: "Jump to a flagged field", noFieldsFlagged: "No fields flagged right now", langLabel: "Language",
    stressBandLabels: { none: "No stress", mild: "Mild", moderate: "Moderate", high: "High", severe: "Severe" },
  },
  hi: {
    farmerToggle: "सरल व्यू",
    officerToggle: "विस्तृत व्यू",
    myFields: "मेरे खेत",
    fieldOf: (n, total) => `खेत ${n} / ${total}`,
    prev: "पिछला खेत",
    next: "अगला खेत",
    healthGood: "खेत स्वस्थ है",
    healthWatch: "इस खेत पर नज़र रखें",
    healthUrgent: "जल्द पानी की ज़रूरत है",
    rainForecast: "अगले 5 दिनों में बारिश की संभावना",
    noRainForecast: "अगले 5 दिनों में बारिश की संभावना नहीं",
    mm: "मिमी",
    instructionHold: "अभी पानी देने की ज़रूरत नहीं। कुछ दिनों बाद फिर देखें।",
    instructionWater: (mm, window) => `इस खेत को पानी दें — लगभग ${mm} मिमी। सही समय: ${window}।`,
    windowUrgent: "अगले 1–2 दिनों में",
    windowSoon: "अगले 3 दिनों में",
    windowLater: "अगले 5 दिनों में",
    windowNone: "अभी ज़रूरत नहीं",
    fallow: "इस खेत में अभी कोई फसल नहीं है।",
    listen: "सुनें",
    noHindiVoice: "इस डिवाइस पर हिंदी आवाज़ नहीं मिली — सबसे नज़दीकी उपलब्ध आवाज़ में चला रहे हैं।",
    speechFailed: "आवाज़ नहीं चल सकी। फिर से कोशिश करें, या डिवाइस की आवाज़/टेक्स्ट-टू-स्पीच सेटिंग जांचें।",
    speechUnsupported: "यह ब्राउज़र टेक्स्ट पढ़कर सुनाने की सुविधा नहीं देता।",
    stageLabel: "अवस्था",
    cropLabel: "फसल",
    stageNames: { Sowing: "बुवाई", Vegetative: "बढ़वार", Flowering: "फूल आना", Maturity: "पकाई", "Harvest-ready": "कटाई के लिए तैयार", Fallow: "फसल नहीं" },
    cropNames: { Sugarcane: "गन्ना", Cotton: "कपास", Wheat: "गेहूं", Vegetables: "सब्ज़ियां", Fallow: "खाली खेत" },
    lastChecked: "उपग्रह से अंतिम जांच",
    tapAField: "जांचने के लिए नीचे किसी खेत को टैप करें",
    alertsNeedAttention: (n) => n === 1 ? "1 खेत पर ध्यान देने की ज़रूरत है" : `${n} खेतों पर ध्यान देने की ज़रूरत है`,
    allFieldsOk: "आज सभी खेत ठीक हैं",
    viewAlerts: "देखें",
    trendImproving: "पिछले 2 महीनों में सुधार हो रहा है",
    trendWorsening: "पिछले 2 महीनों में हालत बिगड़ रही है",
    trendSteady: "पिछले 2 महीनों में लगभग वैसा ही है",
    enterCoordinates: "निर्देशांक दर्ज करें",
    latitude: "अक्षांश (Latitude)",
    longitude: "देशांतर (Longitude)",
    apply: "लागू करें",
    cancel: "रद्द करें",
    invalid: "मान्य अक्षांश (-90 से 90) और देशांतर (-180 से 180) दर्ज करें।",
    changeLocation: "जगह बदलें",
    useMyLocation: "मेरी जगह का उपयोग करें",
    locating: "आपकी जगह खोज रहे हैं...",
    locationDenied: "जगह की अनुमति नहीं मिली। कृपया अनुमति दें, या निर्देशांक खुद दर्ज करें।",
    locationFailed: "आपकी जगह नहीं मिल सकी। कृपया फिर से कोशिश करें, या निर्देशांक खुद दर्ज करें।",
    locationUnsupported: "यह डिवाइस जगह की सुविधा नहीं देता। कृपया निर्देशांक खुद दर्ज करें।",
    orEnterManually: "या निर्देशांक खुद दर्ज करें",
    weatherTitle: "मौसम", weatherToday: "आज", weatherForecast5: "5-दिन का पूर्वानुमान", weatherLoading: "मौसम लोड हो रहा है…", weatherUnavailable: "अभी मौसम की जानकारी उपलब्ध नहीं है।", weatherRain: "बारिश", weatherHumidity: "नमी",
    mandiTitle: "बाज़ार भाव", mandiModal: "सामान्य भाव", mandiMin: "न्यूनतम", mandiMax: "अधिकतम", mandiPerQuintal: "प्रति क्विंटल", mandiUnavailable: "अभी बाज़ार भाव उपलब्ध नहीं है।", mandiMarket: "मंडी", mandiSource: "स्रोत: data.gov.in (एगमार्कनेट)",
    selectFieldAlert: "चिन्हित खेत पर जाएं", noFieldsFlagged: "अभी कोई खेत चिन्हित नहीं है", langLabel: "भाषा",
    stressBandLabels: { none: "तनाव नहीं", mild: "हल्का", moderate: "मध्यम", high: "अधिक", severe: "गंभीर" },
  },
};

// ---------------------------------------------------------------------------
// Deterministic PRNG so the demo looks the same on every load
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLS = 8;
const ROWS = 5;

// Subdivide a region's bounds into a COLS x ROWS grid so every parcel has a
// real, georeferenced position — bounds is passed in (not fixed) so
// changing location (GPS or coordinate entry) re-slices the grid live.
function fieldBounds(row, col, bounds) {
  const [[southLat, westLon], [northLat, eastLon]] = bounds;
  const latStep = (northLat - southLat) / ROWS;
  const lonStep = (eastLon - westLon) / COLS;
  const north = northLat - row * latStep; // row 0 = northernmost
  const south = north - latStep;
  const west = westLon + col * lonStep;
  const east = west + lonStep;
  return [
    [south, west],
    [north, east],
  ];
}

function stressBandFor(v) {
  return STRESS_BANDS.find((b) => v <= b.max) || STRESS_BANDS[STRESS_BANDS.length - 1];
}

// Turns the region's coordinates into a deterministic seed, so the same
// location always looks the same, but a different location produces a
// genuinely different (still simulated) set of crop/stress values —
// instead of the same 40 fixed values regardless of where the box sits.
function seedFromBounds(bounds) {
  const [[south, west], [north, east]] = bounds;
  const raw = Math.abs((south * 7919 + west * 6151 + north * 3571 + east * 1013) * 10000);
  return Math.floor(raw) % 2147483647;
}

function generateFields(seed = 42) {
  const rand = mulberry32(seed);
  const fields = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const crop = CROPS[Math.floor(rand() * CROPS.length)];
      const isFallow = crop.name === "Fallow";
      const stress = isFallow ? rand() * 0.15 : Math.min(1, Math.pow(rand(), 1.4) * 1.15);
      const stage = isFallow ? "Fallow" : STAGES[Math.floor(rand() * STAGES.length)];
      const confidence = 82 + Math.round(rand() * 15);
      const soilMoisture = Math.round(38 - stress * 26 + rand() * 6);
      const area = +(0.6 + rand() * 2.2).toFixed(1);
      const rainForecast = Math.round(rand() * 14);
      fields.push({
        id: `${String.fromCharCode(65 + r)}${c + 1}`,
        row: r,
        col: c,
        crop,
        stage,
        stress,
        confidence,
        soilMoisture,
        area,
        rainForecast,
      });
    }
  }
  return fields;
}

function irrigationFor(field) {
  const band = stressBandFor(field.stress);
  if (field.crop.name === "Fallow") {
    return { band, action: "No crop present — no irrigation to schedule.", depth: 0, volume: 0, duration: 0, window: "—" };
  }
  const baseDepth = { none: 0, mild: 8, moderate: 15, high: 24, severe: 34 }[band.key];
  const depth = Math.round(baseDepth * field.crop.waterFactor);
  const netDepth = Math.max(0, depth - field.rainForecast * 0.4);
  const volume = Math.round((netDepth / 1000) * field.area * 10000);
  const duration = netDepth > 0 ? Math.max(1, Math.round(volume / 18)) : 0;
  const window =
    band.key === "severe" || band.key === "high"
      ? "Next 24–48 hrs"
      : band.key === "moderate"
      ? "Next 3 days"
      : band.key === "mild"
      ? "Within 5 days"
      : "Not required";
  const action =
    netDepth === 0
      ? "Field moisture is adequate. Hold irrigation and recheck after the next satellite pass."
      : `Irrigate — apply ${Math.round(netDepth)} mm, accounting for ${field.rainForecast} mm forecast rainfall.`;
  return { band, action, depth: Math.round(netDepth), volume, duration, window };
}

// Deterministic per-field "history" — there's no real historical satellite
// archive wired up (that would mean re-running Earth Engine composites for
// every past week, which is well beyond a hackathon backend), so this is a
// seeded random walk that always ends exactly at the field's current
// (real-or-simulated) stress value. It's honest about being illustrative:
// the trend SHAPE is simulated, but it demonstrates the "sensing over time"
// capability the product is meant to have once a real time-series feed
// (e.g. weekly Sentinel-2 composites) is connected.
const HISTORY_WEEKS = 8;
function generateStressHistory(field, weeks = HISTORY_WEEKS) {
  let seed = 7;
  for (const ch of field.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = mulberry32(seed);
  const points = [];
  let val = Math.max(0.05, Math.min(0.95, field.stress + (rand() - 0.5) * 0.5));
  for (let w = 0; w < weeks - 1; w++) {
    const drift = (field.stress - val) * 0.18;
    val = Math.max(0, Math.min(1, val + drift + (rand() - 0.5) * 0.12));
    points.push(val);
  }
  points.push(field.stress); // last point always matches today's real/simulated reading
  return points;
}

// Recentre a bounds box on a new lat/lon, keeping the same width/height as
// whatever box it's replacing — so typing coordinates behaves like sliding
// the existing dashed box to a new spot, not resizing it.
function boundsFromCenter(lat, lon, refBounds) {
  const [[s, w], [n, e]] = refBounds;
  const latSpan = n - s;
  const lonSpan = e - w;
  return [
    [lat - latSpan / 2, lon - lonSpan / 2],
    [lat + latSpan / 2, lon + lonSpan / 2],
  ];
}

function parseCoord(str, min, max) {
  const v = parseFloat(str);
  if (Number.isNaN(v) || v < min || v > max) return null;
  return v;
}

// Shared "jump to coordinates" control — used in both the officer/detailed
// map panel and Farmer Mode (which has no visible map, so this is the only
// way a farmer can relocate). All labels are passed in so each caller can
// supply English or translated (Hindi) copy.
function CoordinateJump({ regionBounds, setRegionBounds, labels, compact = false }) {
  const [open, setOpen] = useState(false);
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [showManual, setShowManual] = useState(!compact); // officer view: manual fields always visible; farmer view: GPS-first, manual is a fallback toggle
  const [error, setError] = useState(null);
  const [locating, setLocating] = useState(false);

  function applyCoords() {
    const parsedLat = parseCoord(lat, -90, 90);
    const parsedLon = parseCoord(lon, -180, 180);
    if (parsedLat === null || parsedLon === null) {
      setError(labels.invalid);
      return;
    }
    setRegionBounds(boundsFromCenter(parsedLat, parsedLon, regionBounds));
    setError(null);
    setOpen(false);
    setLat("");
    setLon("");
  }

  function useMyLocation() {
    if (!("geolocation" in navigator)) {
      setError(labels.locationUnsupported);
      return;
    }
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setRegionBounds(boundsFromCenter(pos.coords.latitude, pos.coords.longitude, regionBounds));
        setOpen(false);
      },
      (geoErr) => {
        setLocating(false);
        setError(geoErr.code === geoErr.PERMISSION_DENIED ? labels.locationDenied : labels.locationFailed);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className={compact ? "w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-medium" : "text-[11px] font-mono px-2 py-1 rounded"}
        style={{ border: `1px solid ${C.border}`, color: compact ? C.textMuted : C.water }}
      >
        {compact ? <MapPin size={13} /> : <MapPin size={11} style={{ display: "inline", marginRight: 4, verticalAlign: -2 }} />}
        {labels.enterCoordinates}
      </button>
    );
  }

  return (
    <div
      className={compact ? "w-full rounded-xl p-4" : "rounded-md p-3"}
      style={{ background: compact ? C.panel : C.panelAlt, border: `1px solid ${C.border}` }}
    >
      {/* GPS button — primary action in Farmer Mode (one tap, no typing).
          Also offered (smaller) in the officer view for convenience. */}
      <button
        onClick={useMyLocation}
        disabled={locating}
        className={compact ? "w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-medium mb-3" : "flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium mb-2"}
        style={{ background: C.veg, color: "#0A0F0C", opacity: locating ? 0.7 : 1 }}
      >
        <MapPin size={compact ? 16 : 12} />
        {locating ? labels.locating : labels.useMyLocation}
      </button>

      {/* Error message shown regardless of whether manual entry is
          expanded — it needs to be visible for GPS failures too (denied
          permission, timeout), not just manual-entry validation errors. */}
      {error && <p className="text-[11px] mb-2" style={{ color: C.signal }}>{error}</p>}

      {compact && !showManual && (
        <button
          onClick={() => setShowManual(true)}
          className="w-full text-xs underline mb-1"
          style={{ color: C.textFaint }}
        >
          {labels.orEnterManually}
        </button>
      )}

      {showManual && (
        <>
          <div className="flex items-center gap-2 mb-2" style={{ marginTop: compact ? 8 : 0 }}>
            <input
              type="text"
              inputMode="decimal"
              placeholder={labels.latitude}
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              className="flex-1 min-w-0 px-2 py-1.5 rounded text-xs font-mono"
              style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.text }}
            />
            <input
              type="text"
              inputMode="decimal"
              placeholder={labels.longitude}
              value={lon}
              onChange={(e) => setLon(e.target.value)}
              className="flex-1 min-w-0 px-2 py-1.5 rounded text-xs font-mono"
              style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.text }}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={applyCoords}
              className="px-3 py-1.5 rounded text-xs font-medium"
              style={{ background: C.veg, color: "#0A0F0C" }}
            >
              {labels.apply}
            </button>
            <button
              onClick={() => { setOpen(false); setError(null); }}
              className="px-3 py-1.5 rounded text-xs font-medium"
              style={{ border: `1px solid ${C.border}`, color: C.textMuted }}
            >
              {labels.cancel}
            </button>
          </div>
        </>
      )}

      {!showManual && error && <p className="text-[11px] mt-1" style={{ color: C.signal }}>{error}</p>}
      {!showManual && (
        <button
          onClick={() => { setOpen(false); setError(null); }}
          className="w-full text-xs mt-2"
          style={{ color: C.textFaint }}
        >
          {labels.cancel}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------
function Pill({ children, tone = C.textMuted }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-mono uppercase tracking-wider"
      style={{ border: `1px solid ${C.border}`, color: tone }}
    >
      {children}
    </span>
  );
}

function StatCard({ label, value, sub, icon: Icon, accent }) {
  return (
    <div className="rounded-lg p-4 flex flex-col gap-3" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
      <div className="flex items-center justify-between">
        <span
          className="flex items-center justify-center rounded-full flex-shrink-0"
          style={{ width: 30, height: 30, background: `${accent}1A` }}
        >
          <Icon size={14} style={{ color: accent }} />
        </span>
        <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>{label}</span>
      </div>
      <div className="text-2xl font-semibold" style={{ color: C.text }}>{value}</div>
      {sub && <div className="text-xs" style={{ color: C.textMuted }}>{sub}</div>}
    </div>
  );
}

// Floating detail card over the live map — same idea as a map-pin popup on
// an ops dashboard: the currently-selected parcel's headline numbers,
// without leaving the map view.
function MapDetailCard({ field, irrigation }) {
  if (!field) return null;
  const band = stressBandFor(field.stress);
  const rows = [
    ["Stress band", band.label, band.color],
    ["Irrigation", `${irrigation.depth} mm`, C.water],
    ["Window", irrigation.window, C.amber],
  ];
  return (
    <div
      className="absolute left-3 bottom-3 rounded-lg p-3 w-56"
      style={{ background: C.panel, border: `1px solid ${C.border}`, boxShadow: "0 10px 28px rgba(29,42,30,0.22)", zIndex: 1000 }}
    >
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>Parcel {field.id}</span>
        <span className="w-1.5 h-1.5 rounded-full" style={{ background: band.color }} />
      </div>
      <div className="text-sm font-semibold mb-2" style={{ color: C.text }}>{field.crop.name}</div>
      {rows.map(([label, value, color]) => (
        <div key={label} className="flex items-center justify-between text-[11px] py-1.5" style={{ borderTop: `1px solid ${C.borderSoft}` }}>
          <span style={{ color: C.textMuted }}>{label}</span>
          <span className="font-mono" style={{ color }}>{value}</span>
        </div>
      ))}
    </div>
  );
}

// Note: the "field queue" list-panel that used to live here was removed —
// it duplicated FieldAlertDropdown below (same job: jump to a flagged
// field), and having both was confusing. The dropdown is now the single
// way to do this, in both views.

// Left nav rail, styled after the reference dashboard's sidebar — a static
// current-page indicator (no client-side router here) plus in-page anchor
// links to the sections below, with Farmer Mode tucked in the footer where
// the reference kept secondary/utility links.
const SIDEBAR_NAV_ITEMS = [
  { id: "overview", label: "Overview", icon: LayoutGrid },
  { id: "field-queue", label: "Field queue", icon: Bell },
  { id: "parcels", label: "Parcel detail", icon: MapPin },
  { id: "pipeline", label: "Data pipeline", icon: BarChart3 },
];

function Sidebar({ setMode, onLogout, currentFarmer }) {
  const navItems = SIDEBAR_NAV_ITEMS;
  const [activeId, setActiveId] = useState("overview");

  // Real scroll-spy: whichever section's heading is closest to the top
  // of the viewport (without having scrolled past it) is "active" —
  // rather than always hard-coding "Overview" as selected.
  useEffect(() => {
    const sections = navItems
      .map((item) => document.getElementById(item.id))
      .filter(Boolean);
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // Among sections currently intersecting the trigger band, pick the
        // one nearest the top — matches how a reader's eye tracks scroll.
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) setActiveId(visible[0].target.id);
      },
      { rootMargin: "-10% 0px -70% 0px", threshold: 0 }
    );
    sections.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  return (
    <aside
      className="hidden lg:flex flex-col w-56 flex-shrink-0 px-4 py-6 sticky top-0 h-screen"
      style={{ background: C.panel, borderRight: `1px solid ${C.border}` }}
    >
      <div className="flex items-center gap-2 px-2 mb-8">
        <Sprout size={20} style={{ color: C.veg }} />
        <span className="text-sm font-semibold" style={{ color: C.text }}>AgriSense</span>
      </div>
      <nav className="flex flex-col gap-1">
        {navItems.map((item) => {
          const active = item.id === activeId;
          return (
            <a
              key={item.id}
              href={`#${item.id}`}
              className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] font-medium"
              style={{
                background: active ? C.panelAlt : "transparent",
                color: active ? C.veg : C.textMuted,
                borderLeft: active ? `2px solid ${C.veg}` : "2px solid transparent",
              }}
            >
              <item.icon size={15} />
              {item.label}
            </a>
          );
        })}
      </nav>
      <div className="mt-auto pt-4 flex flex-col gap-1" style={{ borderTop: `1px solid ${C.border}` }}>
        {onLogout ? (
          <>
            {currentFarmer && (
              <div className="px-2.5 py-1 text-[11px]" style={{ color: C.textFaint }}>
                Signed in as <span style={{ color: C.text }}>{currentFarmer.username}</span>
              </div>
            )}
            <button
              onClick={onLogout}
              className="flex items-center gap-2.5 px-2.5 py-2 mt-2 rounded-md text-[13px] font-medium text-left"
              style={{ color: C.signal }}
            >
              <ChevronLeft size={15} /> Log out
            </button>
          </>
        ) : (
          <button
            onClick={() => setMode("farmer")}
            className="flex items-center gap-2.5 px-2.5 py-2 mt-4 rounded-md text-[13px] font-medium text-left"
            style={{ color: C.textMuted }}
          >
            <Leaf size={15} /> Farmer Mode
          </button>
        )}
        <a
          href="https://github.com/vb-2007/Agrisense"
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px]"
          style={{ color: C.textFaint }}
        >
          <ChevronRight size={15} /> Documentation
        </a>
      </div>
    </aside>
  );
}

// The pilot region is fixed to Nashik district, Maharashtra (see
// REGION_CENTER) — mandi prices are filtered by state+district, and
// there's no reverse-geocoding here to derive those from an arbitrary
// panned location, so they stay fixed even if the map view moves.
const PILOT_STATE = "Maharashtra";
const PILOT_DISTRICT = "Nashik";

// OpenWeather returns a small fixed set of "main" categories — translating
// just these (rather than the full description string) keeps the weather
// widget multilingual without needing every language's full T block done.
const WEATHER_COND = {
  en: { Clear: "Clear", Clouds: "Cloudy", Rain: "Rain", Drizzle: "Drizzle", Thunderstorm: "Thunderstorm", Snow: "Snow", Mist: "Mist", Haze: "Haze", Fog: "Fog", Smoke: "Smoke" },
  hi: { Clear: "साफ़", Clouds: "बादल", Rain: "बारिश", Drizzle: "हल्की बारिश", Thunderstorm: "आंधी-तूफ़ान", Snow: "बर्फ़", Mist: "धुंध", Haze: "धुंध", Fog: "कोहरा", Smoke: "धुआं" },
};
function weatherCondLabel(main, lang) {
  return (WEATHER_COND[lang] || WEATHER_COND.en)[main] || main;
}
function weatherIconFor(main) {
  if (main === "Clear") return Sun;
  if (main === "Rain" || main === "Drizzle" || main === "Thunderstorm") return CloudRain;
  return Cloud; // Clouds, Mist, Haze, Fog, Smoke, and anything unrecognized
}
function dayLabel(dateStr, index, lang, t) {
  if (index === 0) return t.weatherToday;
  const locale = lang === "hi" ? "hi-IN" : "en-IN";
  try {
    return new Date(dateStr + "T00:00:00").toLocaleDateString(locale, { weekday: "short" });
  } catch {
    return dateStr;
  }
}

// Today + next-5-days forecast. Real data via OpenWeather (server-proxied,
// see server.mjs /api/weather) with a clearly-labeled simulated fallback
// when OPENWEATHER_API_KEY isn't set — same real-vs-simulated convention
// as the rest of this app.
function WeatherWidget({ lat, lon, lang, t }) {
  const [state, setState] = useState({ status: "loading", data: null });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading", data: null });
    fetch(`${BACKEND_URL}/api/weather?lat=${lat}&lon=${lon}`)
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled) setState({ status: "ok", data: json });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", data: null });
      });
    return () => { cancelled = true; };
  }, [lat, lon]);

  return (
    <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Cloud size={14} style={{ color: C.water }} />
          <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>{t.weatherTitle}</span>
        </div>
        {state.status === "ok" && (
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full" style={{ background: C.panelAlt, color: state.data.real ? C.veg : C.textFaint, border: `1px solid ${C.border}` }}>
            {state.data.real ? "REAL — OpenWeather" : "SIMULATED"}
          </span>
        )}
      </div>

      {state.status === "loading" && <p className="text-xs" style={{ color: C.textMuted }}>{t.weatherLoading}</p>}
      {state.status === "error" && <p className="text-xs" style={{ color: C.signal }}>{t.weatherUnavailable}</p>}

      {state.status === "ok" && state.data.days?.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {state.data.days.slice(0, 6).map((day, i) => {
            const Icon = weatherIconFor(day.main);
            return (
              <div key={day.date} className="rounded-md p-2 text-center" style={{ background: i === 0 ? C.panelAlt : "transparent", border: `1px solid ${C.borderSoft}` }}>
                <div className="text-[10px] font-mono mb-1" style={{ color: C.textFaint }}>{dayLabel(day.date, i, lang, t)}</div>
                <Icon size={16} className="mx-auto mb-1" style={{ color: day.main === "Clear" ? C.amber : C.water }} />
                <div className="text-[10px]" style={{ color: C.textMuted }}>{weatherCondLabel(day.main, lang)}</div>
                <div className="text-xs font-semibold mt-1" style={{ color: C.text }}>{day.tempMax}°/{day.tempMin}°</div>
                <div className="text-[10px] font-mono mt-0.5" style={{ color: C.water }}>{day.rainMm > 0 ? `${day.rainMm}${T.en.mm}` : "—"}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Current mandi (market) price for a field's crop, via data.gov.in's
// Agmarknet dataset (server-proxied, see server.mjs /api/mandi-price)
// with a clearly-labeled simulated fallback when DATA_GOV_IN_API_KEY
// isn't set. "Vegetables" (a simulated category, not a real commodity)
// is priced as Tomato server-side — see CROP_TO_COMMODITY in server.mjs.
function MandiPriceWidget({ crop, t }) {
  const [state, setState] = useState({ status: "loading", data: null });

  useEffect(() => {
    if (!crop || crop === "Fallow") {
      setState({ status: "empty", data: null });
      return;
    }
    let cancelled = false;
    setState({ status: "loading", data: null });
    fetch(`${BACKEND_URL}/api/mandi-price?crop=${encodeURIComponent(crop)}&state=${encodeURIComponent(PILOT_STATE)}&district=${encodeURIComponent(PILOT_DISTRICT)}`)
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled) setState({ status: "ok", data: json });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "error", data: null });
      });
    return () => { cancelled = true; };
  }, [crop]);

  if (state.status === "empty") return null;

  const record = state.data?.records?.[0];

  return (
    <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <IndianRupee size={14} style={{ color: C.amber }} />
          <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>{t.mandiTitle}</span>
        </div>
        {state.status === "ok" && (
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full" style={{ background: C.panelAlt, color: state.data.real ? C.veg : C.textFaint, border: `1px solid ${C.border}` }}>
            {state.data.real ? "REAL — Agmarknet" : "SIMULATED"}
          </span>
        )}
      </div>

      {state.status === "loading" && <p className="text-xs" style={{ color: C.textMuted }}>{t.weatherLoading}</p>}
      {(state.status === "error" || (state.status === "ok" && !record)) && (
        <p className="text-xs" style={{ color: C.signal }}>{t.mandiUnavailable}</p>
      )}

      {state.status === "ok" && record && (
        <>
          <div className="flex items-baseline gap-2 mb-2">
            <span className="text-2xl font-semibold" style={{ color: C.text }}>₹{record.modal?.toLocaleString()}</span>
            <span className="text-xs" style={{ color: C.textMuted }}>{t.mandiPerQuintal}</span>
          </div>
          <div className="flex items-center gap-4 text-[11px] font-mono mb-2">
            <span style={{ color: C.textFaint }}>{t.mandiMin}: <span style={{ color: C.textMuted }}>₹{record.min?.toLocaleString()}</span></span>
            <span style={{ color: C.textFaint }}>{t.mandiMax}: <span style={{ color: C.textMuted }}>₹{record.max?.toLocaleString()}</span></span>
          </div>
          <div className="text-[10px]" style={{ color: C.textFaint }}>{t.mandiMarket}: {record.market} · {t.mandiSource}</div>
        </>
      )}
    </div>
  );
}

// Restored field-picker dropdown (the non-messaging half of the old
// AlertsPanel) — jump straight to any flagged field without scrolling
// or tapping through the tile grid.
function FieldAlertDropdown({ fields, selectedId, setSelectedId, t, anchorId, scrollTargetId }) {
  const flagged = fields
    .map((f) => ({ field: f, irrigation: irrigationFor(f) }))
    .filter((a) => a.field.crop.name !== "Fallow" && (a.irrigation.band.key === "high" || a.irrigation.band.key === "severe" || a.irrigation.band.key === "moderate"))
    .sort((a, b) => b.field.stress - a.field.stress);

  function handleSelect(fieldId) {
    if (!fieldId) return;
    setSelectedId(fieldId);
    // The picked field's detail usually renders somewhere the user isn't
    // currently scrolled to — jump them there so the selection is
    // actually visible, not just a silent state change.
    if (scrollTargetId) {
      const el = document.getElementById(scrollTargetId);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  return (
    <div id={anchorId} className="rounded-lg p-3 mb-4 flex items-center gap-2.5 scroll-mt-6" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
      <Bell size={14} style={{ color: flagged.length > 0 ? C.amber : C.textFaint, flexShrink: 0 }} />
      {flagged.length === 0 ? (
        <span className="text-xs" style={{ color: C.textMuted }}>{t.noFieldsFlagged}</span>
      ) : (
        <select
          value={flagged.some((a) => a.field.id === selectedId) ? selectedId : ""}
          onChange={(e) => handleSelect(e.target.value)}
          className="flex-1 min-w-0 text-xs font-mono px-2 py-1.5 rounded-md"
          style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }}
        >
          <option value="" disabled>{t.selectFieldAlert}</option>
          {flagged.map(({ field, irrigation }) => (
            <option key={field.id} value={field.id}>
              {field.id} · {field.crop.name} · {irrigation.band.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function StressGauge({ value, color }) {
  const angle = Math.min(1, Math.max(0, value)) * 180;
  const r = 54, cx = 64, cy = 60;
  const toXY = (deg) => {
    const rad = (Math.PI * (180 - deg)) / 180;
    return [cx + r * Math.cos(rad), cy - r * Math.sin(rad)];
  };
  const [ex, ey] = toXY(angle);
  const largeArc = angle > 180 ? 1 : 0;
  return (
    <svg viewBox="0 0 128 72" width="128" height="72">
      <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke={C.borderSoft} strokeWidth="10" strokeLinecap="round" />
      <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 ${largeArc} 1 ${ex} ${ey}`} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" />
      <text x={cx} y={cy - 6} textAnchor="middle" fontSize="18" fontFamily="monospace" fill={C.text}>{Math.round(value * 100)}%</text>
    </svg>
  );
}

// Weekly stress trend as a small SVG line chart — no charting library
// needed for a single sparkline. Points are 0..1 stress values; higher
// stress draws higher on the chart (inverted y), colored by whichever band
// the most recent (current) reading falls in.
function TrendSparkline({ points, color, width = 260, height = 64 }) {
  const pad = 6;
  const w = width - pad * 2;
  const h = height - pad * 2;
  const stepX = w / (points.length - 1);
  const coords = points.map((v, i) => [pad + i * stepX, pad + (1 - v) * h]);
  const linePath = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L ${coords[coords.length - 1][0].toFixed(1)} ${height - pad} L ${coords[0][0].toFixed(1)} ${height - pad} Z`;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      <path d={areaPath} fill={color} opacity={0.12} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {coords.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={i === coords.length - 1 ? 3 : 1.5} fill={i === coords.length - 1 ? color : C.textFaint} />
      ))}
    </svg>
  );
}

function StageTrack({ stage }) {
  if (stage === "Fallow") {
    return <div className="text-xs font-mono" style={{ color: C.textFaint }}>No active growth cycle — field is fallow.</div>;
  }
  const idx = STAGES.indexOf(stage);
  return (
    <div className="flex items-center w-full">
      {STAGES.map((s, i) => (
        <React.Fragment key={s}>
          <div className="flex flex-col items-center" style={{ minWidth: 0 }}>
            <div className="rounded-full flex-shrink-0" style={{ width: i === idx ? 10 : 6, height: i === idx ? 10 : 6, background: i <= idx ? C.veg : "transparent", border: `1.5px solid ${i <= idx ? C.veg : C.border}` }} />
            <div className="text-[9px] font-mono mt-1.5 text-center leading-tight" style={{ color: i === idx ? C.text : C.textFaint, maxWidth: 56 }}>{s}</div>
          </div>
          {i < STAGES.length - 1 && <div className="flex-1 h-px mx-1" style={{ background: i < idx ? C.veg : C.border }} />}
        </React.Fragment>
      ))}
    </div>
  );
}

function LiveClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  return (
    <span className="font-mono text-xs" style={{ color: C.textMuted }}>
      {hh}:{mm}:{ss} UTC
    </span>
  );
}

// Recentre the map whenever `bounds` changes — now the only trigger is a
// deliberate, discrete action (GPS locate or typed coordinates), since
// drag-to-relocate was removed. No debouncing/suppression needed anymore.
function FitBoundsOnChange({ bounds }) {
  const map = useMap();
  useEffect(() => {
    map.fitBounds(bounds, { padding: [20, 20] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds[0][0], bounds[0][1], bounds[1][0], bounds[1][1]]);
  return null;
}

// Deliberately NOT a smaller version of the officer dashboard — different
// goal, different design: one field at a time, one traffic-light status,
// one plain-language instruction. No %, no mm-of-NDVI, no jargon.
// ---------------------------------------------------------------------------
function farmerHealth(band) {
  if (band.key === "none" || band.key === "mild") return "good";
  if (band.key === "moderate") return "watch";
  return "urgent";
}

const HEALTH_STYLE = {
  good: { color: "#5FAE68", glow: "rgba(95,174,104,0.35)" },
  watch: { color: "#E0B23E", glow: "rgba(224,178,62,0.35)" },
  urgent: { color: "#D9534F", glow: "rgba(217,83,79,0.35)" },
};

function FarmerHealthLight({ health }) {
  const style = HEALTH_STYLE[health];
  return (
    <div
      className="rounded-full flex items-center justify-center flex-shrink-0"
      style={{ width: 96, height: 96, background: style.color, boxShadow: `0 0 0 10px ${style.glow}` }}
    >
      {health === "good" ? (
        <Leaf size={40} color="#0A0F0C" />
      ) : health === "watch" ? (
        <Sun size={40} color="#0A0F0C" />
      ) : (
        <Droplets size={40} color="#0A0F0C" />
      )}
    </div>
  );
}

// Shared by FarmerView and MyFarmDashboard — same careful voice-matching,
// async-voice-loading, and silent-failure-watchdog logic either way, so a
// real farmer's Listen button is exactly as reliable as the demo's.
function speakFieldAdvisory({ text, lang, t, setSpeechError }) {
  if (!("speechSynthesis" in window)) {
    setSpeechError(t.speechUnsupported);
    return;
  }
  setSpeechError(null);
  window.speechSynthesis.cancel();
  const targetLang = lang === "hi" ? "hi-IN" : "en-IN";

  const speakWithBestVoice = () => {
    const voices = window.speechSynthesis.getVoices();
    const exact = voices.find((v) => v.lang === targetLang);
    const family = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(lang));
    const match = exact || family;

    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = targetLang;
    utter.rate = 0.95;
    if (match) {
      utter.voice = match;
    } else if (lang === "hi") {
      setSpeechError(t.noHindiVoice);
    }

    let started = false;
    const watchdog = setTimeout(() => {
      if (!started) setSpeechError((prev) => prev || t.speechFailed);
    }, 2500);
    utter.onstart = () => {
      started = true;
      clearTimeout(watchdog);
      setSpeechError(null);
    };
    utter.onerror = () => {
      clearTimeout(watchdog);
      setSpeechError(t.speechFailed);
    };
    window.speechSynthesis.speak(utter);
  };

  if (window.speechSynthesis.getVoices().length === 0) {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.speechSynthesis.onvoiceschanged = null;
      clearInterval(poll);
      speakWithBestVoice();
    };
    window.speechSynthesis.onvoiceschanged = finish;
    const poll = setInterval(() => {
      if (window.speechSynthesis.getVoices().length > 0) finish();
    }, 200);
    setTimeout(finish, 2000);
    window.speechSynthesis.getVoices();
  } else {
    speakWithBestVoice();
  }
}

function FarmerView({ fields, selectedId, setSelectedId, lang, setLang, setMode, regionBounds, setRegionBounds, allowLocationChange = true, onLogout }) {
  const t = T[lang];
  const idx = Math.max(0, fields.findIndex((f) => f.id === selectedId));
  const field = fields[idx];
  const irrigation = irrigationFor(field);
  const bandKey = irrigation.band.key;
  const isFallow = field.crop.name === "Fallow";
  const health = isFallow ? "good" : farmerHealth(irrigation.band);
  const healthLabel = health === "good" ? t.healthGood : health === "watch" ? t.healthWatch : t.healthUrgent;

  const windowText =
    bandKey === "severe" || bandKey === "high" ? t.windowUrgent :
    bandKey === "moderate" ? t.windowSoon :
    bandKey === "mild" ? t.windowLater : t.windowNone;

  const instruction = isFallow
    ? t.fallow
    : irrigation.depth === 0
    ? t.instructionHold
    : t.instructionWater(irrigation.depth, windowText);

  const history = generateStressHistory(field);
  const trendDelta = history[history.length - 1] - history[0];
  const trendDirection = isFallow ? null : trendDelta > 0.08 ? "worsening" : trendDelta < -0.08 ? "improving" : "steady";
  const [speechError, setSpeechError] = useState(null);

  function goPrev() {
    setSelectedId(fields[(idx - 1 + fields.length) % fields.length].id);
  }
  function goNext() {
    setSelectedId(fields[(idx + 1) % fields.length].id);
  }

  function speak() {
    const cropName = t.cropNames[field.crop.name] || field.crop.name;
    const text = isFallow ? `${cropName}. ${instruction}` : `${cropName}. ${healthLabel}. ${instruction}`;
    speakFieldAdvisory({ text, lang, t, setSpeechError });
  }

  return (
    <div className="w-full min-h-screen font-sans" style={{ background: C.bg, color: C.text }}>
      <div className="max-w-md mx-auto px-4 py-5">
        {/* Header */}
        <div id="farmer-top" className="flex items-center justify-between mb-5 scroll-mt-4">
          <div className="flex items-center gap-2">
            <Sprout size={22} style={{ color: C.veg }} />
            <h1 className="text-lg font-semibold">AgriSense</h1>
          </div>
          <div className="flex items-center gap-2">
            <InstallAppButton colors={C} />
            <div className="flex rounded-md overflow-hidden" style={{ border: `1px solid ${C.border}` }}>
              {["en", "hi"].map((code) => (
                <button
                  key={code}
                  onClick={() => setLang(code)}
                  className="px-2.5 py-1.5 text-xs font-medium"
                  style={{ background: lang === code ? C.panelAlt : "transparent", color: lang === code ? C.text : C.textFaint }}
                >
                  {code === "en" ? "EN" : "हिं"}
                </button>
              ))}
            </div>
            {onLogout ? (
              <button
                onClick={onLogout}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium"
                style={{ border: `1px solid ${C.border}`, color: C.signal }}
              >
                Log out
              </button>
            ) : (
              <button
                onClick={() => setMode("officer")}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium"
                style={{ border: `1px solid ${C.border}`, color: C.textMuted }}
                title={t.officerToggle}
              >
                <LayoutGrid size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Change location — coordinate entry (no map shown in Farmer Mode).
            Hidden for a real authenticated farmer: their location is their
            registered account location, not something to nudge locally
            without it actually updating their stored account. */}
        {allowLocationChange && (
          <div className="mb-4">
            <CoordinateJump
              regionBounds={regionBounds}
              setRegionBounds={setRegionBounds}
              labels={{ ...t, enterCoordinates: t.changeLocation }}
              compact
            />
          </div>
        )}

        {/* Alert banner — quick summary of how many fields need attention */}
        {(() => {
          const urgentFields = fields.filter((f) => {
            if (f.crop.name === "Fallow") return false;
            const b = irrigationFor(f).band.key;
            return b === "moderate" || b === "high" || b === "severe";
          });
          if (urgentFields.length === 0) {
            return (
              <div className="flex items-center gap-2 mb-4 px-4 py-3 rounded-xl" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
                <Leaf size={16} style={{ color: HEALTH_STYLE.good.color }} />
                <span className="text-sm" style={{ color: C.textMuted }}>{t.allFieldsOk}</span>
              </div>
            );
          }
          return (
            <button
              onClick={() => setSelectedId(urgentFields[0].id)}
              className="w-full flex items-center justify-between mb-4 px-4 py-3 rounded-xl"
              style={{ background: "rgba(217,83,79,0.12)", border: `1px solid ${HEALTH_STYLE.urgent.color}` }}
            >
              <div className="flex items-center gap-2">
                <Bell size={16} style={{ color: HEALTH_STYLE.urgent.color }} />
                <span className="text-sm font-medium" style={{ color: C.text }}>{t.alertsNeedAttention(urgentFields.length)}</span>
              </div>
              <span className="text-xs font-medium" style={{ color: HEALTH_STYLE.urgent.color }}>{t.viewAlerts} →</span>
            </button>
          );
        })()}

        {/* Field navigator — only meaningful with more than one field
            (the demo's 40-field grid); a real farmer's single field skips
            straight to the status card below. */}
        {fields.length > 1 && (
          <div className="flex items-center justify-between mb-4">
            <button
              onClick={goPrev}
            aria-label={t.prev}
            className="rounded-full flex items-center justify-center flex-shrink-0"
            style={{ width: 48, height: 48, background: C.panel, border: `1px solid ${C.border}` }}
          >
            <ChevronLeft size={22} style={{ color: C.text }} />
          </button>
          <span className="text-sm font-medium" style={{ color: C.textMuted }}>{t.fieldOf(idx + 1, fields.length)}</span>
          <button
            onClick={goNext}
            aria-label={t.next}
            className="rounded-full flex items-center justify-center flex-shrink-0"
            style={{ width: 48, height: 48, background: C.panel, border: `1px solid ${C.border}` }}
          >
            <ChevronRight size={22} style={{ color: C.text }} />
          </button>
        </div>
        )}

        {/* Main status card */}
        <div className="rounded-2xl p-6 mb-4 flex flex-col items-center text-center gap-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <FarmerHealthLight health={health} />
          <div>
            <div className="text-2xl font-semibold" style={{ color: HEALTH_STYLE[health].color }}>{healthLabel}</div>
            <div className="text-sm mt-1" style={{ color: C.textMuted }}>
              {t.cropLabel}: {t.cropNames[field.crop.name] || field.crop.name}
              {!isFallow && <> · {t.stageLabel}: {t.stageNames[field.stage] || field.stage}</>}
            </div>
          </div>

          <div className="w-full rounded-xl p-4" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
            <p className="text-base leading-relaxed" style={{ color: C.text }}>{instruction}</p>
          </div>

          {trendDirection && (
            <div className="w-full rounded-xl p-3 flex items-center gap-3" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
              {trendDirection === "improving" ? (
                <TrendingUp size={20} style={{ color: HEALTH_STYLE.good.color }} />
              ) : trendDirection === "worsening" ? (
                <TrendingDown size={20} style={{ color: HEALTH_STYLE.urgent.color }} />
              ) : (
                <Minus size={20} style={{ color: C.textMuted }} />
              )}
              <span className="text-sm text-left" style={{ color: C.textMuted }}>
                {trendDirection === "improving" ? t.trendImproving : trendDirection === "worsening" ? t.trendWorsening : t.trendSteady}
              </span>
            </div>
          )}

          <button
            onClick={speak}
            className="flex items-center gap-2 px-5 py-3 rounded-full text-sm font-medium"
            style={{ background: C.veg, color: "#0A0F0C" }}
          >
            <Volume2 size={16} /> {t.listen}
          </button>
          {speechError && (
            <p className="text-xs text-center px-2" style={{ color: C.amber }}>{speechError}</p>
          )}

          <div className="flex items-center gap-1.5 text-xs" style={{ color: C.textFaint }}>
            <CloudRain size={13} />
            {field.rainForecast > 2 ? t.rainForecast : t.noRainForecast}
            {field.rainForecast > 2 ? ` (~${field.rainForecast} ${t.mm})` : ""}
          </div>
        </div>

        {/* Field grid picker — same "only with more than one field" gate */}
        {fields.length > 1 && (
          <div className="rounded-2xl p-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="text-xs font-medium mb-3" style={{ color: C.textFaint }}>{t.tapAField}</div>
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0,1fr))` }}>
            {fields.map((f, i) => {
              const fIrr = irrigationFor(f);
              const fHealth = f.crop.name === "Fallow" ? "good" : farmerHealth(fIrr.band);
              const isSelected = f.id === selectedId;
              return (
                <button
                  key={f.id}
                  onClick={() => setSelectedId(f.id)}
                  aria-label={t.fieldOf(i + 1, fields.length)}
                  className="aspect-square rounded-lg"
                  style={{
                    background: HEALTH_STYLE[fHealth].color,
                    opacity: f.crop.name === "Fallow" ? 0.4 : 0.9,
                    outline: isSelected ? `3px solid ${C.text}` : "none",
                    outlineOffset: 2,
                  }}
                />
              );
            })}
          </div>
        </div>
        )}

        <FieldAlertDropdown fields={fields} selectedId={selectedId} setSelectedId={setSelectedId} t={t} scrollTargetId="farmer-top" />
        <WeatherWidget lat={(regionBounds[0][0] + regionBounds[1][0]) / 2} lon={(regionBounds[0][1] + regionBounds[1][1]) / 2} lang={lang} t={t} />
        <MandiPriceWidget crop={field.crop.name} t={t} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Auth — token storage + the login/register/officer-login gate, and a
// dedicated dashboard for an authenticated farmer's own (real, persisted)
// field, separate from the shared pilot-region demo the rest of the app
// showcases. See auth.mjs/server.mjs for the backend half of this.
// ---------------------------------------------------------------------------
const AUTH_TOKEN_KEY = "agrisense_token";

function getStoredToken() {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null; // storage disabled/unavailable (private browsing, etc.)
  }
}
function storeToken(token) {
  try {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
  } catch {
    // Nothing we can do if storage is unavailable — session just won't
    // survive a page refresh, but the current one keeps working.
  }
}
function clearStoredToken() {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // see storeToken
  }
}

async function authFetch(path, options = {}) {
  const token = getStoredToken();
  const res = await fetch(`${BACKEND_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (HTTP ${res.status})`);
  return json;
}

function AuthGate({ onAuthenticated, onGuest }) {
  const [tab, setTab] = useState("login"); // "login" | "register" | "officer"
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [cropType, setCropType] = useState("");
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  // Real crop choices only — Fallow is a state the shared demo grid uses
  // for its "nothing planted" tiles, not something a real registering
  // farmer would pick.
  const cropOptions = CROPS.filter((c) => c.name !== "Fallow").map((c) => c.name);

  function useMyLocation() {
    if (!("geolocation" in navigator)) {
      setError("This device/browser doesn't support location. Enter latitude/longitude manually.");
      return;
    }
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setLat(pos.coords.latitude.toFixed(5));
        setLon(pos.coords.longitude.toFixed(5));
      },
      (geoErr) => {
        setLocating(false);
        setError(geoErr.code === geoErr.PERMISSION_DENIED ? "Location permission was denied — enter coordinates manually instead." : "Couldn't get your location — enter coordinates manually instead.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }

  async function submitLogin(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const json = await authFetch("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
      storeToken(json.token);
      onAuthenticated({ role: "farmer", farmer: json.farmer });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitRegister(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const latNum = Number(lat);
      const lonNum = Number(lon);
      if (Number.isNaN(latNum) || Number.isNaN(lonNum)) {
        setError("Enter your field's location (use \"Use my location\" or type coordinates).");
        setBusy(false);
        return;
      }
      if (!cropType) {
        setError("Choose which crop you're planting.");
        setBusy(false);
        return;
      }
      setNotice("Setting up your field — this checks real satellite data for your location and can take a little while, especially if others are registering at the same time.");
      const json = await authFetch("/api/auth/register", { method: "POST", body: JSON.stringify({ username, password, lat: latNum, lon: lonNum, cropType }) });
      storeToken(json.token);
      onAuthenticated({ role: "farmer", farmer: json.farmer });
    } catch (err) {
      setError(err.message);
      setNotice(null);
    } finally {
      setBusy(false);
    }
  }

  async function submitOfficer(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const json = await authFetch("/api/auth/admin-login", { method: "POST", body: JSON.stringify({ username, password }) });
      storeToken(json.token);
      onAuthenticated({ role: "officer" });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const tabs = [
    { id: "login", label: "Log in" },
    { id: "register", label: "Register" },
    { id: "officer", label: "Officer" },
  ];

  return (
    <div className="w-full min-h-screen flex items-center justify-center font-sans px-4" style={{ background: C.bg, color: C.text }}>
      <div className="w-full max-w-sm rounded-lg p-6" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
        <div className="flex items-center gap-2 mb-6">
          <Sprout size={22} style={{ color: C.veg }} />
          <span className="text-lg font-semibold">AgriSense</span>
        </div>

        <div className="flex rounded-md overflow-hidden mb-5" style={{ border: `1px solid ${C.border}` }}>
          {tabs.map((tb) => (
            <button
              key={tb.id}
              onClick={() => { setTab(tb.id); setError(null); setNotice(null); }}
              className="flex-1 px-2 py-1.5 text-xs font-medium"
              style={{ background: tab === tb.id ? C.panelAlt : "transparent", color: tab === tb.id ? C.veg : C.textFaint }}
            >
              {tb.label}
            </button>
          ))}
        </div>

        {tab === "login" && (
          <form onSubmit={submitLogin} className="flex flex-col gap-3">
            <p className="text-xs" style={{ color: C.textMuted }}>Log in to see your own field — real weather, market price, and irrigation advice for your location, no re-checking satellite data needed.</p>
            <input required value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" className="px-3 py-2 rounded-md text-sm" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="px-3 py-2 rounded-md text-sm" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            {error && <p className="text-xs" style={{ color: C.signal }}>{error}</p>}
            <button disabled={busy} type="submit" className="px-4 py-2 rounded-md text-sm font-medium" style={{ background: C.veg, color: "#fff", opacity: busy ? 0.7 : 1 }}>
              {busy ? "Logging in…" : "Log in"}
            </button>
          </form>
        )}

        {tab === "register" && (
          <form onSubmit={submitRegister} className="flex flex-col gap-3">
            <p className="text-xs" style={{ color: C.textMuted }}>One-time setup — your location is checked against real satellite data once, then reused every time you log in.</p>
            <input required value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Choose a username" className="px-3 py-2 rounded-md text-sm" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Create a password (6+ characters)" className="px-3 py-2 rounded-md text-sm" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            <button type="button" onClick={useMyLocation} disabled={locating} className="flex items-center justify-center gap-2 px-3 py-2 rounded-md text-sm font-medium" style={{ background: C.veg, color: "#fff", opacity: locating ? 0.7 : 1 }}>
              <MapPin size={14} /> {locating ? "Finding you…" : "Use my location"}
            </button>
            <div className="flex items-center gap-2">
              <input value={lat} onChange={(e) => setLat(e.target.value)} placeholder="Latitude" inputMode="decimal" className="flex-1 min-w-0 px-3 py-2 rounded-md text-sm font-mono" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
              <input value={lon} onChange={(e) => setLon(e.target.value)} placeholder="Longitude" inputMode="decimal" className="flex-1 min-w-0 px-3 py-2 rounded-md text-sm font-mono" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            </div>
            <select
              required
              value={cropType}
              onChange={(e) => setCropType(e.target.value)}
              className="px-3 py-2 rounded-md text-sm"
              style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: cropType ? C.text : C.textFaint }}
            >
              <option value="" disabled>What crop are you planting?</option>
              {cropOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            {notice && <p className="text-xs" style={{ color: C.water }}>{notice}</p>}
            {error && <p className="text-xs" style={{ color: C.signal }}>{error}</p>}
            <button disabled={busy} type="submit" className="px-4 py-2 rounded-md text-sm font-medium" style={{ background: C.veg, color: "#fff", opacity: busy ? 0.7 : 1 }}>
              {busy ? "Setting up your field…" : "Register"}
            </button>
          </form>
        )}

        {tab === "officer" && (
          <form onSubmit={submitOfficer} className="flex flex-col gap-3">
            <p className="text-xs" style={{ color: C.textMuted }}>For agriculture department staff — opens the detailed dashboard directly.</p>
            <input required value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Officer username" className="px-3 py-2 rounded-md text-sm" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="px-3 py-2 rounded-md text-sm" style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }} />
            {error && <p className="text-xs" style={{ color: C.signal }}>{error}</p>}
            <button disabled={busy} type="submit" className="px-4 py-2 rounded-md text-sm font-medium" style={{ background: C.text, color: C.panel, opacity: busy ? 0.7 : 1 }}>
              {busy ? "Logging in…" : "Officer log in"}
            </button>
          </form>
        )}

        <button onClick={onGuest} className="w-full text-center text-xs underline mt-5" style={{ color: C.textFaint }}>
          Skip — just view the regional demo
        </button>
      </div>
    </div>
  );
}

// A small, general IPM (integrated pest & disease management) reference —
// NOT a diagnosis and NOT pesticide-specific advice (no chemical names or
// doses — that's exactly the "excessive/inappropriate pesticide use" risk
// the problem statement calls out). It's a starting point for a farmer to
// recognize a *common* issue and know when to escalate, always ending in
// "ask an extension officer" rather than a confident verdict. A real
// image-based diagnosis (see README → "Disease detection") would replace
// this dropdown's guesswork with an actual classification.
const IPM_GUIDANCE = {
  Wheat: [
    { issue: "Yellow/orange rust", tip: "Orange-yellow powdery pustules on leaves. Avoid excess nitrogen. Ask your extension officer about resistant varieties and timing before spraying anything." },
    { issue: "Aphids", tip: "Clusters of small insects, often under leaves. Natural predators (ladybird beetles) often control this on their own — check before treating." },
    { issue: "Other / not sure", tip: "Describe what you're seeing below — an officer can help identify it from your note and photo." },
  ],
  Cotton: [
    { issue: "Bollworm damage", tip: "Holes in bolls or squares. Pheromone traps help catch this early. Avoid blanket spraying — it also kills the insects that naturally keep bollworm down." },
    { issue: "Whitefly", tip: "Tiny white insects on leaf undersides, sticky residue on leaves. Yellow sticky traps are a safer first step than broad-spectrum spraying." },
    { issue: "Other / not sure", tip: "Describe what you're seeing below — an officer can help identify it from your note and photo." },
  ],
  Sugarcane: [
    { issue: "Red rot", tip: "Reddish discoloration inside the stalk, often a sour smell. Remove and destroy affected clumps — don't replant the same spot right away." },
    { issue: "Early shoot borer", tip: "The central shoot dries out and pulls away easily (\"dead heart\"). Remove and destroy affected shoots as soon as you spot them." },
    { issue: "Other / not sure", tip: "Describe what you're seeing below — an officer can help identify it from your note and photo." },
  ],
  Vegetables: [
    { issue: "Leaf blight / spots", tip: "Brown or dark spots spreading on leaves, more common in humid weather. Better spacing and airflow, and watering in the morning not the evening, both help." },
    { issue: "Fruit/pod borer", tip: "Small holes in the fruit or pods. Removing and destroying affected fruit helps break the pest's cycle." },
    { issue: "Other / not sure", tip: "Describe what you're seeing below — an officer can help identify it from your note and photo." },
  ],
};

// Farmer-to-farmer community posts — a farmer shares a note (with an
// optional photo) about a crop issue; nearby farmers see it; an officer
// can validate or highlight it. Posts auto-expire after 5 days server-side
// (see deleteStaleCommunityPosts in db.mjs) — this is meant to be current
// local chatter, not a permanent archive.
function CommunityFeed({ role, cropType }) {
  const [posts, setPosts] = useState([]);
  const [status, setStatus] = useState("loading"); // loading | ok | error
  const [note, setNote] = useState("");
  const [photoData, setPhotoData] = useState(null);
  const [suspectedIssue, setSuspectedIssue] = useState("");
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState(null);
  const [detecting, setDetecting] = useState(false);
  const [detection, setDetection] = useState(null); // { available, predictions? , reason? }
  const guidanceOptions = IPM_GUIDANCE[cropType] || [];
  const selectedGuidance = guidanceOptions.find((g) => g.issue === suspectedIssue);

  async function loadPosts() {
    try {
      const json = await authFetch("/api/community/posts");
      setPosts(json.posts);
      setStatus("ok");
    } catch {
      setStatus("error");
    }
  }

  useEffect(() => {
    loadPosts();
  }, []);

  function handlePhotoChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3_000_000) {
      setPostError("Photo is too large — please use one under 3MB.");
      e.target.value = "";
      return;
    }
    setPostError(null);
    setDetection(null);
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result; // a data:image/... URL
      setPhotoData(dataUrl);
      // Best-effort AI suggestion — this never blocks posting, and a
      // failure here just means no suggestion shows, not an error the
      // farmer has to deal with.
      setDetecting(true);
      try {
        const json = await authFetch("/api/community/detect-disease", {
          method: "POST",
          body: JSON.stringify({ imageData: dataUrl }),
        });
        setDetection(json);
      } catch {
        setDetection(null);
      } finally {
        setDetecting(false);
      }
    };
    reader.readAsDataURL(file);
  }

  // Model labels are the raw training-class strings (e.g.
  // "Tomato___Early_blight", "Tomato_leaf") — cleaned up for display, not
  // remapped onto IPM_GUIDANCE's own (coarser, hand-written) categories.
  // These are two intentionally separate things: an unverified AI guess,
  // and the farmer's own manual selection.
  function formatLabel(label) {
    return label.replace(/___/g, ": ").replace(/_/g, " ");
  }

  async function submitPost(e) {
    e.preventDefault();
    if (!note.trim()) return;
    setPosting(true);
    setPostError(null);
    try {
      await authFetch("/api/community/posts", { method: "POST", body: JSON.stringify({ note: note.trim(), photoData, suspectedIssue: suspectedIssue || null }) });
      setNote("");
      setPhotoData(null);
      setSuspectedIssue("");
      setDetection(null);
      await loadPosts();
    } catch (err) {
      setPostError(err.message);
    } finally {
      setPosting(false);
    }
  }

  async function validate(id) {
    try {
      await authFetch("/api/community/posts/validate", { method: "POST", body: JSON.stringify({ id }) });
    } finally {
      loadPosts(); // refresh either way — a stale/removed post just disappears silently
    }
  }

  async function toggleHighlight(id, current) {
    try {
      await authFetch("/api/community/posts/highlight", { method: "POST", body: JSON.stringify({ id, highlighted: !current }) });
    } finally {
      loadPosts();
    }
  }

  return (
    <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
      <div className="flex items-center gap-2 mb-3">
        <Users size={14} style={{ color: C.veg }} />
        <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>
          Community {role === "officer" ? "— all posts" : "— nearby farmers"}
        </span>
      </div>

      {role === "farmer" && (
        <form onSubmit={submitPost} className="mb-4 pb-4" style={{ borderBottom: `1px solid ${C.borderSoft}` }}>
          {guidanceOptions.length > 0 && (
            <select
              value={suspectedIssue}
              onChange={(e) => setSuspectedIssue(e.target.value)}
              className="w-full px-3 py-2 rounded-md text-xs mb-2"
              style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: suspectedIssue ? C.text : C.textFaint }}
            >
              <option value="">What looks like the issue? (optional)</option>
              {guidanceOptions.map((g) => (
                <option key={g.issue} value={g.issue}>{g.issue}</option>
              ))}
            </select>
          )}
          {selectedGuidance && (
            <p className="text-[11px] mb-2 px-2.5 py-2 rounded-md" style={{ background: C.panelAlt, color: C.textMuted, border: `1px solid ${C.borderSoft}` }}>
              {selectedGuidance.tip}
            </p>
          )}
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Share a crop issue — what are you seeing?"
            rows={2}
            className="w-full px-3 py-2 rounded-md text-xs mb-2"
            style={{ background: C.panelAlt, border: `1px solid ${C.border}`, color: C.text }}
          />
          <div className="flex items-center gap-2">
            <label className="text-[11px] px-2.5 py-1.5 rounded-md cursor-pointer" style={{ border: `1px solid ${C.border}`, color: C.textMuted }}>
              <input type="file" accept="image/*" onChange={handlePhotoChange} className="hidden" />
              {photoData ? "Photo attached ✓" : "Add photo (optional)"}
            </label>
            <button
              disabled={posting || !note.trim()}
              type="submit"
              className="ml-auto text-xs font-medium px-3 py-1.5 rounded-md"
              style={{ background: C.veg, color: "#fff", opacity: posting || !note.trim() ? 0.6 : 1 }}
            >
              {posting ? "Posting…" : "Post"}
            </button>
          </div>
          {postError && <p className="text-[11px] mt-1.5" style={{ color: C.signal }}>{postError}</p>}

          {detecting && (
            <p className="text-[11px] mt-2" style={{ color: C.textFaint }}>Checking photo against the disease model…</p>
          )}
          {!detecting && detection && detection.available && detection.predictions?.length > 0 && (
            <div className="mt-2 p-2.5 rounded-md" style={{ background: C.panelAlt, border: `1px solid ${C.borderSoft}` }}>
              <div className="text-[10px] font-mono uppercase tracking-wider mb-1.5" style={{ color: C.textFaint }}>
                AI suggestion (unverified — not a diagnosis)
              </div>
              {detection.predictions.slice(0, 3).map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setNote((n) => (n ? n : `Possible: ${formatLabel(p.label)}`))}
                  className="flex items-center justify-between w-full text-left text-[11px] py-1"
                  style={{ color: C.text }}
                >
                  <span>{formatLabel(p.label)}</span>
                  <span className="font-mono" style={{ color: C.textFaint }}>{Math.round(p.confidence * 100)}%</span>
                </button>
              ))}
              <p className="text-[10px] mt-1" style={{ color: C.textFaint }}>
                Tap a suggestion to add it to your note. Still confirm with your extension officer before acting on it.
              </p>
            </div>
          )}
          {!detecting && detection && detection.available === false && (
            <p className="text-[11px] mt-2" style={{ color: C.textFaint }}>{detection.reason}</p>
          )}
        </form>
      )}


      {status === "loading" && <p className="text-xs" style={{ color: C.textMuted }}>Loading…</p>}
      {status === "error" && <p className="text-xs" style={{ color: C.signal }}>Couldn't load community posts right now.</p>}
      {status === "ok" && posts.length === 0 && (
        <p className="text-xs" style={{ color: C.textMuted }}>No posts yet{role === "farmer" ? " nearby" : ""}.</p>
      )}

      {status === "ok" && posts.map((post, i) => (
        <div key={post.id} className="py-3" style={{ borderTop: i === 0 && role !== "farmer" ? "none" : `1px solid ${C.borderSoft}` }}>
          <div className="flex items-center justify-between mb-1 gap-2">
            <span className="text-xs font-medium truncate" style={{ color: C.text }}>
              {post.farmerUsername}{post.cropType ? ` · ${post.cropType}` : ""}{post.suspectedIssue ? ` · ${post.suspectedIssue}` : ""}
            </span>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              {post.highlighted && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: C.panelAlt, color: C.amber, border: `1px solid ${C.border}` }}>★ Highlighted</span>
              )}
              {post.validated && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: C.panelAlt, color: C.veg, border: `1px solid ${C.border}` }}>✓ Officer verified</span>
              )}
            </div>
          </div>
          <p className="text-xs mb-1.5" style={{ color: C.textMuted }}>{post.note}</p>
          {post.photoData && <img src={post.photoData} alt="Crop issue" className="rounded-md max-h-40 mb-1.5" />}
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono" style={{ color: C.textFaint }}>{new Date(post.createdAt).toLocaleDateString()}</span>
            {role === "officer" && (
              <div className="flex items-center gap-1.5">
                {!post.validated && (
                  <button onClick={() => validate(post.id)} className="text-[11px] px-2 py-1 rounded-md" style={{ border: `1px solid ${C.veg}`, color: C.veg }}>
                    Validate
                  </button>
                )}
                <button onClick={() => toggleHighlight(post.id, post.highlighted)} className="text-[11px] px-2 py-1 rounded-md" style={{ border: `1px solid ${C.amber}`, color: C.amber }}>
                  {post.highlighted ? "Unhighlight" : "Highlight"}
                </button>
              </div>
            )}
          </div>
        </div>
      ))}

      <p className="text-[10px] mt-3" style={{ color: C.textFaint }}>Posts are removed automatically after 5 days.</p>
    </div>
  );
}

// A real, authenticated farmer's own dashboard — their persisted crop,
// location, and predicted harvest date, plus real weather and market
// price for their exact spot. Deliberately separate from the pilot-region
// demo (App/FarmerView above): that demo is a 40-field showcase of the
// UI; this is one real farmer's one real field.
function MyFarmDashboard({ farmer, onLogout, onViewDemo, onFarmerUpdate }) {
  const [lang, setLang] = useState("en");
  const t = T[lang];
  const cropLabel = t.cropNames[farmer.cropType] || farmer.cropType;
  const sowingDate = farmer.sowingDate ? new Date(farmer.sowingDate) : null;
  const harvestDate = farmer.harvestDate ? new Date(farmer.harvestDate) : null;
  const daysToHarvest = harvestDate ? Math.max(0, Math.ceil((harvestDate - new Date()) / 86400000)) : null;
  const currentStage = farmer.currentStage || "Vegetative";
  const isReadyToHarvest = harvestDate !== null && new Date() >= harvestDate;

  // Once the estimated harvest date has passed, ask whether it's actually
  // been harvested — "Not yet" dismisses this for the rest of the
  // session (re-asking on every render would be nagging); confirming
  // "yes" opens the replant form. Dismissal doesn't persist across a
  // fresh login on purpose — if it's still overdue next time, ask again.
  const [harvestPromptDismissed, setHarvestPromptDismissed] = useState(false);
  const [showReplantForm, setShowReplantForm] = useState(false);
  const [nextCrop, setNextCrop] = useState("");
  const [replanting, setReplanting] = useState(false);
  const [replantError, setReplantError] = useState(null);
  const cropOptions = CROPS.filter((c) => c.name !== "Fallow").map((c) => c.name);

  async function confirmReplant(e) {
    e.preventDefault();
    if (!nextCrop) return;
    setReplanting(true);
    setReplantError(null);
    try {
      const json = await authFetch("/api/farmer/replant", { method: "POST", body: JSON.stringify({ cropType: nextCrop }) });
      setShowReplantForm(false);
      setHarvestPromptDismissed(false);
      setNextCrop("");
      onFarmerUpdate(json.farmer);
    } catch (err) {
      setReplantError(err.message);
    } finally {
      setReplanting(false);
    }
  }

  const lat = farmer.south != null ? (farmer.south + farmer.north) / 2 : REGION_CENTER[0];
  const lon = farmer.west != null ? (farmer.west + farmer.east) / 2 : REGION_CENTER[1];

  const [stressHistory, setStressHistory] = useState([]);
  const [rainNext5, setRainNext5] = useState(0);
  const [speechError, setSpeechError] = useState(null);

  // Real stress history for this farmer's own region — same /api/trend
  // endpoint the officer dashboard's 8-week chart reads from. Empty until
  // at least one real Earth Engine pass has completed for this location.
  useEffect(() => {
    if (farmer.south == null) return;
    let cancelled = false;
    fetch(`${BACKEND_URL}/api/trend?south=${farmer.south}&west=${farmer.west}&north=${farmer.north}&east=${farmer.east}`)
      .then((r) => r.json())
      .then((json) => { if (!cancelled) setStressHistory(json.history || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [farmer.south, farmer.west, farmer.north, farmer.east]);

  // A second, separate weather fetch (same cached endpoint WeatherWidget
  // uses below) just to get the 5-day rain total for the irrigation math
  // — cheap, since the backend already caches this per region.
  useEffect(() => {
    let cancelled = false;
    fetch(`${BACKEND_URL}/api/weather?lat=${lat}&lon=${lon}`)
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        const total = (json.days || []).slice(1, 6).reduce((sum, d) => sum + (d.rainMm || 0), 0);
        setRainNext5(Math.round(total * 10) / 10);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [lat, lon]);

  const hasRealStress = stressHistory.length > 0;
  const latestStress = hasRealStress ? stressHistory[stressHistory.length - 1].avgStress : 0.3;
  const cropDef = CROPS.find((c) => c.name === farmer.cropType) || CROPS[0];
  // Shaped exactly like the demo's field objects so the same
  // irrigationFor()/farmerHealth() rules apply here too — one set of
  // logic for a real farmer and the demo, not two different ones.
  const syntheticField = {
    id: farmer.username,
    crop: cropDef,
    stress: latestStress,
    rainForecast: rainNext5,
    area: 2.8, // hectares — representative, not a real surveyed field boundary
  };
  const irrigation = irrigationFor(syntheticField);
  const bandKey = irrigation.band.key;
  const health = farmerHealth(irrigation.band);
  const healthLabel = health === "good" ? t.healthGood : health === "watch" ? t.healthWatch : t.healthUrgent;
  const windowText =
    bandKey === "severe" || bandKey === "high" ? t.windowUrgent :
    bandKey === "moderate" ? t.windowSoon :
    bandKey === "mild" ? t.windowLater : t.windowNone;
  const instruction = irrigation.depth === 0 ? t.instructionHold : t.instructionWater(irrigation.depth, windowText);

  // Trend only ever shown from real accumulated readings — never
  // fabricated for a real farmer's own field the way the demo does for
  // its simulated fields.
  let trendDirection = null;
  if (stressHistory.length >= 2) {
    const delta = stressHistory[stressHistory.length - 1].avgStress - stressHistory[0].avgStress;
    trendDirection = delta > 0.08 ? "worsening" : delta < -0.08 ? "improving" : "steady";
  }

  function speak() {
    speakFieldAdvisory({ text: `${cropLabel}. ${healthLabel}. ${instruction}`, lang, t, setSpeechError });
  }

  return (
    <div className="w-full min-h-screen font-sans" style={{ background: C.bg, color: C.text }}>
      <div className="max-w-md mx-auto px-4 py-5">
        <div className="flex items-center justify-between mb-5 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sprout size={22} style={{ color: C.veg }} />
            <h1 className="text-lg font-semibold">AgriSense</h1>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-md overflow-hidden" style={{ border: `1px solid ${C.border}` }}>
              {["en", "hi"].map((code) => (
                <button
                  key={code}
                  onClick={() => setLang(code)}
                  className="px-2.5 py-1.5 text-xs font-medium"
                  style={{ background: lang === code ? C.panelAlt : "transparent", color: lang === code ? C.text : C.textFaint }}
                >
                  {code === "en" ? "EN" : "हिं"}
                </button>
              ))}
            </div>
            <InstallAppButton colors={C} />
            <button onClick={onLogout} className="text-xs font-medium px-2.5 py-1.5 rounded-md" style={{ border: `1px solid ${C.border}`, color: C.signal }}>
              Log out
            </button>
          </div>
        </div>

        <p className="text-xs mb-4" style={{ color: C.textFaint }}>Signed in as <span style={{ color: C.text }}>{farmer.username}</span></p>

        {/* Harvest confirmation — only appears once the estimated harvest
            date has passed, and only until dismissed for this session or
            replanted. Never shows while a crop is still growing. */}
        {isReadyToHarvest && !harvestPromptDismissed && !showReplantForm && (
          <div className="rounded-lg p-4 mb-4" style={{ background: C.panelAlt, border: `1px solid ${C.amber}` }}>
            <p className="text-sm font-medium mb-1" style={{ color: C.text }}>Your {cropLabel.toLowerCase()} should be ready to harvest.</p>
            <p className="text-xs mb-3" style={{ color: C.textMuted }}>Have you harvested it?</p>
            <div className="flex items-center gap-2">
              <button onClick={() => setShowReplantForm(true)} className="text-xs font-medium px-3 py-1.5 rounded-md" style={{ background: C.veg, color: "#fff" }}>
                Yes, harvested
              </button>
              <button onClick={() => setHarvestPromptDismissed(true)} className="text-xs px-3 py-1.5 rounded-md" style={{ border: `1px solid ${C.border}`, color: C.textMuted }}>
                Not yet
              </button>
            </div>
          </div>
        )}

        {showReplantForm && (
          <form onSubmit={confirmReplant} className="rounded-lg p-4 mb-4" style={{ background: C.panelAlt, border: `1px solid ${C.veg}` }}>
            <p className="text-sm font-medium mb-2" style={{ color: C.text }}>What are you planting next?</p>
            <select
              required
              value={nextCrop}
              onChange={(e) => setNextCrop(e.target.value)}
              className="w-full px-3 py-2 rounded-md text-sm mb-2"
              style={{ background: C.panel, border: `1px solid ${C.border}`, color: nextCrop ? C.text : C.textFaint }}
            >
              <option value="" disabled>Choose a crop</option>
              {cropOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            {replantError && <p className="text-xs mb-2" style={{ color: C.signal }}>{replantError}</p>}
            <div className="flex items-center gap-2">
              <button disabled={replanting || !nextCrop} type="submit" className="text-xs font-medium px-3 py-1.5 rounded-md" style={{ background: C.veg, color: "#fff", opacity: replanting || !nextCrop ? 0.6 : 1 }}>
                {replanting ? "Saving…" : "Start new crop"}
              </button>
              <button type="button" onClick={() => setShowReplantForm(false)} className="text-xs px-3 py-1.5 rounded-md" style={{ border: `1px solid ${C.border}`, color: C.textMuted }}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Health status, instruction, listen — same shape as the demo's health card */}
        <div className="rounded-lg p-4 mb-4 flex flex-col items-center text-center" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <FarmerHealthLight health={health} />
          <div className="text-lg font-semibold mt-3" style={{ color: HEALTH_STYLE[health].color }}>{healthLabel}</div>
          <div className="text-xs mt-1" style={{ color: C.textMuted }}>{t.cropLabel}: {cropLabel} · {t.stageLabel}: {t.stageNames[currentStage] || currentStage}</div>

          <div className="w-full rounded-md p-3 mt-4 text-sm" style={{ background: C.panelAlt, color: C.text }}>
            {instruction}
          </div>

          {trendDirection && (
            <div className="flex items-center gap-1.5 w-full rounded-md p-2.5 mt-2 text-xs justify-center" style={{ background: C.panelAlt }}>
              {trendDirection === "improving" ? (
                <TrendingUp size={14} style={{ color: HEALTH_STYLE.good.color }} />
              ) : trendDirection === "worsening" ? (
                <TrendingDown size={14} style={{ color: HEALTH_STYLE.urgent.color }} />
              ) : (
                <Minus size={14} style={{ color: C.textFaint }} />
              )}
              <span style={{ color: C.textMuted }}>{trendDirection === "improving" ? t.trendImproving : trendDirection === "worsening" ? t.trendWorsening : t.trendSteady}</span>
            </div>
          )}

          <button onClick={speak} className="flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium mt-4" style={{ background: C.veg, color: "#fff" }}>
            <Volume2 size={15} /> {t.listen}
          </button>
          {speechError && <p className="text-[11px] mt-2" style={{ color: C.signal }}>{speechError}</p>}

          <div className="flex items-center gap-1.5 text-xs mt-3" style={{ color: C.textFaint }}>
            <CloudRain size={13} />
            <span>{rainNext5 > 0 ? `${t.rainForecast} (~${rainNext5}${t.mm})` : t.noRainForecast}</span>
          </div>
        </div>

        {/* Growth stage */}
        <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="text-[10px] font-mono uppercase tracking-wider mb-3" style={{ color: C.textFaint }}>{t.stageLabel}</div>
          <StageTrack stage={currentStage} />
        </div>

        {/* Sowing / harvest */}
        <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="text-[10px] font-mono uppercase tracking-wider mb-1" style={{ color: C.textFaint }}>Your field</div>
          <div className="text-xl font-semibold mb-3">{cropLabel}</div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div style={{ color: C.textFaint }}>Sown</div>
              <div className="font-mono" style={{ color: C.text }}>{sowingDate ? sowingDate.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"}</div>
            </div>
            <div>
              <div style={{ color: C.textFaint }}>Est. harvest</div>
              <div className="font-mono" style={{ color: C.veg }}>{harvestDate ? harvestDate.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"}</div>
            </div>
          </div>
          {daysToHarvest !== null && (
            <div className="mt-3 pt-3 text-xs" style={{ borderTop: `1px solid ${C.borderSoft}`, color: C.textMuted }}>
              About <span style={{ color: C.amber, fontWeight: 600 }}>{daysToHarvest} days</span> to go — estimated from typical growth duration for {cropLabel.toLowerCase()}, not a field-specific measurement. See README for the source table.
            </div>
          )}
          {!hasRealStress && (
            <div className="mt-3 pt-3 text-[11px]" style={{ borderTop: `1px solid ${C.borderSoft}`, color: C.textFaint }}>
              Moisture stress above is a starting estimate — it'll switch to a real satellite reading once your first Earth Engine check completes.
            </div>
          )}
        </div>

        {/* Real ISRO Bhuvan land-use classification for this farmer's own
            region — fetched once at registration (see /api/auth/register),
            same "check once, reuse forever" pattern as the stress reading
            above. Same rendering shape as the officer dashboard's LULC
            snapshot panel, just for one farmer's own area. */}
        <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="text-[10px] font-mono uppercase tracking-wider mb-3" style={{ color: C.textFaint }}>
            ISRO / NRSC Bhuvan — land use, your area
          </div>
          {Array.isArray(farmer.bhuvanData) && farmer.bhuvanData[0] ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                {Object.entries(farmer.bhuvanData[0])
                  .filter(([key]) => key !== "State")
                  .sort((a, b) => Number(b[1]) - Number(a[1]))
                  .slice(0, 4)
                  .map(([key, value]) => (
                    <div key={key} className="rounded-md p-2" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
                      <div className="text-[10px] font-mono" style={{ color: C.textMuted }}>Class {key.replace(/'/g, "").toUpperCase()}</div>
                      <div className="text-sm font-mono" style={{ color: C.veg }}>{value} km²</div>
                    </div>
                  ))}
              </div>
              <p className="text-[10px] font-mono mt-2" style={{ color: C.textFaint }}>
                NRSC LULC 50K class codes (State: {farmer.bhuvanData[0]?.State || "—"}).
              </p>
            </>
          ) : (
            <p className="text-xs" style={{ color: C.textMuted }}>
              Real land-use classification is still pending — it'll appear here once your first Bhuvan check completes.
            </p>
          )}
        </div>

        <WeatherWidget lat={lat} lon={lon} lang={lang} t={t} />
        <MandiPriceWidget crop={farmer.cropType} t={t} />
        <CommunityFeed role="farmer" cropType={farmer.cropType} />

        <button onClick={onViewDemo} className="w-full text-center text-xs underline mt-2" style={{ color: C.textFaint }}>
          View the regional demo dashboard →
        </button>
      </div>
    </div>
  );
}

// Top-level entry point: checks for a saved session on load, then renders
// the login gate, a farmer's own dashboard, or the officer/demo App —
// this is what index.html's root actually mounts (see main.jsx).
function AppRoot() {
  const [authState, setAuthState] = useState({ status: "checking" }); // checking | guest | farmer | officer

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthState({ status: "gate" });
      return;
    }
    authFetch("/api/auth/me")
      .then((json) => {
        if (json.role === "officer") setAuthState({ status: "officer" });
        else setAuthState({ status: "farmer", farmer: json.farmer });
      })
      .catch(() => {
        clearStoredToken();
        setAuthState({ status: "gate" });
      });
  }, []);

  function handleLogout() {
    clearStoredToken();
    setAuthState({ status: "gate" });
  }

  if (authState.status === "checking") {
    return (
      <div className="w-full min-h-screen flex items-center justify-center" style={{ background: C.bg, color: C.textMuted }}>
        <span className="text-xs font-mono">Loading…</span>
      </div>
    );
  }

  if (authState.status === "gate") {
    return (
      <AuthGate
        onAuthenticated={(result) => {
          if (result.role === "officer") setAuthState({ status: "officer" });
          else setAuthState({ status: "farmer", farmer: result.farmer });
        }}
        onGuest={() => setAuthState({ status: "guest" })}
      />
    );
  }

  if (authState.status === "farmer") {
    return (
      <MyFarmDashboard
        farmer={authState.farmer}
        onLogout={handleLogout}
        onViewDemo={() => setAuthState({ status: "guest" })}
        onFarmerUpdate={(updatedFarmer) => setAuthState({ status: "farmer", farmer: updatedFarmer })}
      />
    );
  }

  if (authState.status === "officer") {
    return <App initialMode="officer" onLogout={handleLogout} />;
  }

  // Guest — the original shared pilot-region demo, unauthenticated.
  return <App initialMode="farmer" />;
}

// ---------------------------------------------------------------------------
// Main app
// ---------------------------------------------------------------------------
function App({ initialMode = "farmer", onLogout, currentFarmer }) {
  const [regionBounds, setRegionBounds] = useState(DEFAULT_REGION_BOUNDS);
  const [liveNdvi, setLiveNdvi] = useState(null); // { fetchedAt, parcels, cached } — declared here, above `fields`, since fields reads it
  // Regenerating on regionBounds means relocating gives you a
  // different-looking simulated field mix too — not just a different real
  // ISRO panel — so the whole dashboard actually reacts to where you are.
  const fields = useMemo(() => {
    const base = generateFields(seedFromBounds(regionBounds));
    // Live (freshly fetched for wherever the box currently is) wins over the
    // static one-time snapshot, which in turn wins over pure simulation.
    return base.map((f) => {
      const live = liveNdvi?.parcels?.[f.id];
      const real = live && typeof live.stress === "number" ? live : ndviStressStatic?.parcels?.[f.id];
      if (real && typeof real.stress === "number") {
        return { ...f, stress: real.stress, realStress: true, realStressLive: !!live, ndvi: real.ndvi, sarVV: real.vv };
      }
      return f;
    });
  }, [regionBounds, liveNdvi]);
  const [selectedId, setSelectedId] = useState(fields[12].id);
  const [viewMode, setViewMode] = useState("crop");
  const [showBhuvan, setShowBhuvan] = useState(false);
  const [backendOnline, setBackendOnline] = useState(null); // null = unknown yet
  const [liveRegion, setLiveRegion] = useState(null); // { fetchedAt, data, cached }
  const [regionLoading, setRegionLoading] = useState(false);
  const [liveParcels, setLiveParcels] = useState(null); // { fetchedAt, parcels, cached }
  const [parcelsLoading, setParcelsLoading] = useState(false);
  const [parcelsError, setParcelsError] = useState(null);
  const [hasEarthEngineKey, setHasEarthEngineKey] = useState(null);
  const [ndviLoading, setNdviLoading] = useState(false);
  const [ndviError, setNdviError] = useState(null);
  const [liveCropDominance, setLiveCropDominance] = useState(null); // { fetchedAt, data, cached } — real but region-wide, not per-field, see PROJECT-SUMMARY.md
  const [cropDominanceLoading, setCropDominanceLoading] = useState(false);
  const [cropDominanceError, setCropDominanceError] = useState(null);
  const [mode, setMode] = useState(initialMode); // "farmer" | "officer"
  const [lang, setLang] = useState("en"); // "en" | "hi" — Farmer Mode language

  // Ping the backend once on mount so we know whether to attempt live calls.
  useEffect(() => {
    fetch(`${BACKEND_URL}/api/health`)
      .then((r) => r.json())
      .then((json) => {
        setBackendOnline(true);
        setHasEarthEngineKey(!!json.hasEarthEngineKey);
      })
      .catch(() => setBackendOnline(false));
  }, []);

  // Auto-refetch the cheap region summary AND the two slower real datasets
  // (parcels ~20s, NDVI/SAR can take minutes) whenever the location
  // changes — debounced in case GPS/coordinate entry fires in quick
  // succession. This is safe to do automatically now that location only
  // changes via a deliberate one-shot action (GPS locate or typed
  // coordinates), not a continuous stream of drag-frame updates. The
  // "Fetch real..." buttons below remain, for a manual re-fetch of the
  // same area without changing location (e.g. after fixing an expired
  // token).
  useEffect(() => {
    if (!backendOnline) return;
    const timer = setTimeout(async () => {
      setRegionLoading(true);
      const [[south, west], [north, east]] = regionBounds;
      try {
        const res = await fetch(`${BACKEND_URL}/api/region?south=${south}&west=${west}&north=${north}&east=${east}`);
        const json = await res.json();
        setLiveRegion({ fetchedAt: new Date().toISOString(), data: json.data, cached: json.cached });
      } catch {
        // backend went away mid-session — just keep showing last known data
        setBackendOnline(false);
      } finally {
        setRegionLoading(false);
      }
      fetchParcelsForCurrentArea();
      fetchNdviForCurrentArea();
      fetchCropDominanceForCurrentArea();
    }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionBounds, backendOnline]);

  async function fetchParcelsForCurrentArea() {
    setParcelsLoading(true);
    setParcelsError(null);
    const [[south, west], [north, east]] = regionBounds;
    try {
      const res = await fetch(`${BACKEND_URL}/api/parcels?south=${south}&west=${west}&north=${north}&east=${east}`);
      const json = await res.json();
      setLiveParcels({ fetchedAt: new Date().toISOString(), parcels: json.data, cached: json.cached });
    } catch (err) {
      setParcelsError("Couldn't reach the backend. Is `node server.mjs` running?");
    } finally {
      setParcelsLoading(false);
    }
  }

  // Slow — Earth Engine computes real satellite composites per parcel, so
  // this can take several minutes, not the ~20s the LULC fetch takes.
  async function fetchNdviForCurrentArea() {
    setNdviLoading(true);
    setNdviError(null);
    const [[south, west], [north, east]] = regionBounds;
    try {
      const res = await fetch(`${BACKEND_URL}/api/ndvi?south=${south}&west=${west}&north=${north}&east=${east}`);
      const json = await res.json();
      setLiveNdvi({ fetchedAt: new Date().toISOString(), parcels: json.data, cached: json.cached });
    } catch (err) {
      setNdviError("Couldn't reach the backend, or Earth Engine auth failed — check the server.mjs terminal.");
    } finally {
      setNdviLoading(false);
    }
  }

  // Real data (NASA GFSAD, 1km resolution), but only ONE value for the
  // whole region — not per-field. See PROJECT-SUMMARY.md's "What's REAL"
  // section for why this can't be broken down further.
  async function fetchCropDominanceForCurrentArea() {
    setCropDominanceLoading(true);
    setCropDominanceError(null);
    const [[south, west], [north, east]] = regionBounds;
    try {
      const res = await fetch(`${BACKEND_URL}/api/crop-dominance?south=${south}&west=${west}&north=${north}&east=${east}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      setLiveCropDominance({ fetchedAt: new Date().toISOString(), data: json.data, cached: json.cached });
    } catch (err) {
      setCropDominanceError("Couldn't reach the backend, or Earth Engine auth failed — check the server.mjs terminal.");
    } finally {
      setCropDominanceLoading(false);
    }
  }

  // Live data wins when we have it; otherwise fall back to the static
  // snapshots saved on disk — the app never breaks even with no backend.
  const effectiveRegion = liveRegion
    ? { fetchedAt: liveRegion.fetchedAt, region: "Live — current area", data: liveRegion.data }
    : lulcSnapshot;
  const effectiveParcels = liveParcels ? { parcels: liveParcels.parcels } : lulcParcelsStatic;

  const selected = fields.find((f) => f.id === selectedId);
  const irrigation = irrigationFor(selected);

  const stressedFields = fields.filter((f) => f.crop.name !== "Fallow" && f.stress > 0.4);
  const totalVolume = fields.reduce((sum, f) => sum + irrigationFor(f).volume, 0);
  const avgConfidence = Math.round(fields.reduce((s, f) => s + f.confidence, 0) / fields.length);

  const boundsChanged = JSON.stringify(regionBounds) !== JSON.stringify(DEFAULT_REGION_BOUNDS);
  const regionConfigSnippet = `const REGION_BOUNDS = [\n  [${regionBounds[0][0].toFixed(4)}, ${regionBounds[0][1].toFixed(4)}],\n  [${regionBounds[1][0].toFixed(4)}, ${regionBounds[1][1].toFixed(4)}],\n];`;

  if (mode === "farmer") {
    return (
      <FarmerView
        fields={fields}
        selectedId={selectedId}
        setSelectedId={setSelectedId}
        lang={lang}
        setLang={setLang}
        setMode={setMode}
        regionBounds={regionBounds}
        setRegionBounds={setRegionBounds}
      />
    );
  }

  return (
    <div className="w-full min-h-screen font-sans flex" style={{ background: C.bg, color: C.text }}>
      <Sidebar setMode={setMode} onLogout={onLogout} currentFarmer={currentFarmer} />
      <div className="flex-1 min-w-0">
      <div className="max-w-6xl mx-auto px-5 py-6">
        {/* Mission-control header */}
        <div
          id="overview"
          className="flex flex-wrap items-center justify-between gap-3 mb-5 rounded-lg px-4 py-3 scroll-mt-6"
          style={{ background: C.panel, border: `1px solid ${C.border}` }}
        >
          <div className="flex items-center gap-3">
            <div className="relative lg:hidden">
              <Satellite size={18} style={{ color: C.veg }} />
              <span
                className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full"
                style={{ background: C.signal, boxShadow: `0 0 6px ${C.signal}` }}
              />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight lg:hidden">AgriSense</h1>
                <span className="text-xs font-mono" style={{ color: C.textFaint }}>Pilot region · Nashik block, Maharashtra</span>
              </div>
              <p className="text-[11px]" style={{ color: C.textMuted }}>40 monitored parcels · crop &amp; moisture advisory</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <InstallAppButton colors={C} />
            <button
              onClick={() => setMode("farmer")}
              className="lg:hidden flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1.5 rounded-md"
              style={{ border: `1px solid ${C.border}`, color: C.veg }}
            >
              <Sprout size={12} /> {T.en.farmerToggle}
            </button>
            <a
              href="#field-queue"
              className="relative flex items-center justify-center rounded-md"
              style={{ width: 30, height: 30, border: `1px solid ${C.border}` }}
              title="Field queue"
            >
              <Bell size={14} style={{ color: C.textMuted }} />
              {stressedFields.length > 0 && (
                <span
                  className="absolute -top-1 -right-1 flex items-center justify-center rounded-full text-[9px] font-mono text-white"
                  style={{ width: 15, height: 15, background: C.amber }}
                >
                  {stressedFields.length}
                </span>
              )}
            </a>
            <div className="flex items-center gap-1.5 text-[11px] font-mono" style={{ color: C.amber }}>
              <RadioTower size={12} /> NEXT PASS 04:12:33
            </div>
            <LiveClock />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 mb-5">
          {SENSORS.map((s) => (
            <Pill key={s.name} tone={s.type === "SAR" ? C.water : C.veg}><Radio size={9} /> {s.name}</Pill>
          ))}
          <Pill tone={C.amber}><Satellite size={9} /> ISRO / NRSC Bhuvan</Pill>
        </div>

        {/* Summary strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          <StatCard label="Classification accuracy" value={`${avgConfidence}%`} sub="Avg. confidence, this pass" icon={Leaf} accent={C.veg} />
          <StatCard label="Fields monitored" value={fields.length} sub="10–30 m parcel resolution" icon={Satellite} accent={C.textMuted} />
          <StatCard label="Fields under stress" value={stressedFields.length} sub="Moderate or higher" icon={AlertTriangle} accent={C.amber} />
          <StatCard label="Water demand today" value={`${totalVolume.toLocaleString()} m³`} sub="Across flagged fields" icon={Droplets} accent={C.water} />
        </div>

        {/* Real ISRO LULC snapshot */}
        <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>
              ISRO / NRSC Bhuvan — land use, AOI snapshot
            </span>
            <div className="flex items-center gap-2">
              {regionLoading && <span className="text-[10px] font-mono" style={{ color: C.amber }}>fetching…</span>}
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: backendOnline ? C.veg : backendOnline === false ? C.signal : C.textFaint }}
                title={backendOnline ? "Backend connected" : backendOnline === false ? "Backend offline — showing saved snapshot" : "Checking backend…"}
              />
              <BarChart3 size={14} style={{ color: C.amber }} />
            </div>
          </div>
          {!effectiveRegion?.fetchedAt ? (
            <p className="text-xs" style={{ color: C.textMuted }}>
              No snapshot yet. Run <code className="font-mono" style={{ color: C.amber }}>node scripts/fetch-lulc.mjs</code>, or start{" "}
              <code className="font-mono" style={{ color: C.amber }}>node server.mjs</code> for live fetches as you move the map.
            </p>
          ) : (
            <>
              <p className="text-[11px] font-mono mb-2" style={{ color: C.textFaint }}>
                {liveRegion ? "Live fetch" : "Saved snapshot"} · {new Date(effectiveRegion.fetchedAt).toLocaleString()}
                {liveRegion?.cached ? " (from cache)" : ""}
              </p>
              {Array.isArray(effectiveRegion.data) && effectiveRegion.data[0] ? (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {Object.entries(effectiveRegion.data[0])
                    .filter(([key]) => key !== "State")
                    .sort((a, b) => Number(b[1]) - Number(a[1]))
                    .map(([key, value]) => {
                      const code = key.replace(/'/g, "").toUpperCase();
                      return (
                        <div key={code} className="rounded-md p-2" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
                          <div className="text-[10px] font-mono" style={{ color: C.textMuted }}>Class {code}</div>
                          <div className="text-sm font-mono" style={{ color: C.veg }}>{value} km²</div>
                        </div>
                      );
                    })}
                </div>
              ) : (
                <pre className="text-[10px] font-mono overflow-x-auto p-2 rounded-md" style={{ background: C.panelAlt, color: C.textMuted }}>
                  {JSON.stringify(effectiveRegion.data, null, 2)}
                </pre>
              )}
              <p className="text-[10px] font-mono mt-2" style={{ color: C.textFaint }}>
                Class codes are NRSC's LULC 50K nomenclature (State: {effectiveRegion.data?.[0]?.State || "—"}). Cross-check exact
                class names against Bhuvan's published legend before citing them in your presentation.
              </p>
            </>
          )}
        </div>

        {/* Real (but region-wide, not per-field) crop dominance — see
            PROJECT-SUMMARY.md for why this can't be broken down per parcel. */}
        <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="flex items-center justify-between mb-3">
            <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>
              NASA GFSAD — regional crop dominance (real, 1km)
            </span>
            <div className="flex items-center gap-2">
              {cropDominanceLoading && <span className="text-[10px] font-mono" style={{ color: C.amber }}>fetching…</span>}
              <Sprout size={14} style={{ color: C.veg }} />
            </div>
          </div>
          {!liveCropDominance ? (
            <p className="text-xs" style={{ color: C.textMuted }}>
              {cropDominanceError || (backendOnline ? "No data yet — waiting for the auto-fetch, or start a location change." : "Start `node server.mjs` for this real (but region-wide) crop-dominance reading.")}
            </p>
          ) : (
            <>
              <p className="text-[11px] font-mono mb-2" style={{ color: C.textFaint }}>
                Live fetch · {new Date(liveCropDominance.fetchedAt).toLocaleString()}
                {liveCropDominance.cached ? " (from cache)" : ""}
              </p>
              <div className="rounded-md p-2.5" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
                <div className="text-sm" style={{ color: C.veg }}>{liveCropDominance.data.label}</div>
                <div className="text-[10px] font-mono mt-1" style={{ color: C.textFaint }}>
                  Class {liveCropDominance.data.classCode} · resolution: {liveCropDominance.data.resolution}
                </div>
              </div>
              <p className="text-[10px] font-mono mt-2" style={{ color: C.textFaint }}>
                REAL data (NASA GFSAD1000), but this is ONE reading for the whole region, not per-field —
                the 40-parcel crop types shown elsewhere are still simulated. See PROJECT-SUMMARY.md.
              </p>
            </>
          )}
        </div>

        {/* Live map panel */}
        <div className="rounded-lg p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
          <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>Live satellite view</span>
            <div className="flex items-center gap-3 flex-wrap">
              {backendOnline && (
                <button
                  onClick={fetchParcelsForCurrentArea}
                  disabled={parcelsLoading}
                  className="text-[11px] font-mono px-2 py-1 rounded"
                  style={{ color: parcelsLoading ? C.textFaint : C.water, border: `1px solid ${C.border}` }}
                >
                  {parcelsLoading ? "Fetching 40 parcels… (~20s)" : "Fetch real parcel data for this area"}
                </button>
              )}
              {backendOnline && hasEarthEngineKey && (
                <button
                  onClick={fetchNdviForCurrentArea}
                  disabled={ndviLoading}
                  className="text-[11px] font-mono px-2 py-1 rounded"
                  style={{ color: ndviLoading ? C.textFaint : C.veg, border: `1px solid ${C.border}` }}
                >
                  {ndviLoading ? "Computing NDVI/SAR… (could take minutes)" : "Fetch real NDVI/SAR stress for this area"}
                </button>
              )}
              {backendOnline && hasEarthEngineKey && (
                <button
                  onClick={fetchCropDominanceForCurrentArea}
                  disabled={cropDominanceLoading}
                  className="text-[11px] font-mono px-2 py-1 rounded"
                  style={{ color: cropDominanceLoading ? C.textFaint : C.veg, border: `1px solid ${C.border}` }}
                >
                  {cropDominanceLoading ? "Fetching crop dominance…" : "Fetch real regional crop dominance"}
                </button>
              )}
              {boundsChanged && (
                <button
                  onClick={() => setRegionBounds(DEFAULT_REGION_BOUNDS)}
                  className="text-[11px] font-mono px-2 py-1 rounded"
                  style={{ color: C.amber, border: `1px solid ${C.border}` }}
                >
                  Reset area
                </button>
              )}
              <CoordinateJump
                regionBounds={regionBounds}
                setRegionBounds={setRegionBounds}
                labels={{ ...T.en, enterCoordinates: "Enter coordinates" }}
              />
              <label className="flex items-center gap-2 text-[11px] font-mono cursor-pointer" style={{ color: C.textMuted }}>
                <input type="checkbox" checked={showBhuvan} onChange={(e) => setShowBhuvan(e.target.checked)} />
                Bhuvan LULC overlay
              </label>
            </div>
          </div>
          <div className="relative rounded-md overflow-hidden" style={{ border: `1px solid ${C.borderSoft}`, height: 320 }}>
            <MapContainer center={REGION_CENTER} zoom={13} style={{ height: "100%", width: "100%", background: MAP_BG }} zoomControl={true} scrollWheelZoom={false}>
              <TileLayer
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                attribution="Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics"
              />
              {showBhuvan && (
                <WMSTileLayer
                  url={BHUVAN_WMS.url}
                  layers={BHUVAN_WMS.layers}
                  format={BHUVAN_WMS.format}
                  transparent={BHUVAN_WMS.transparent}
                  version={BHUVAN_WMS.version}
                  attribution="Layer &copy; ISRO / NRSC Bhuvan"
                  opacity={0.65}
                />
              )}
              <Rectangle bounds={regionBounds} pathOptions={{ color: C.veg, weight: 1.5, fillOpacity: 0, dashArray: "4 4" }} />
              {fields.map((f) => {
                const band = stressBandFor(f.stress);
                const color = viewMode === "crop" ? f.crop.color : band.color;
                const isSelected = f.id === selectedId;
                return (
                  <Rectangle
                    key={f.id}
                    bounds={fieldBounds(f.row, f.col, regionBounds)}
                    pathOptions={{
                      color: isSelected ? "#FFFFFF" : color,
                      weight: isSelected ? 2 : 0.5,
                      fillColor: color,
                      fillOpacity: 0.55,
                    }}
                    eventHandlers={{ click: () => setSelectedId(f.id) }}
                  />
                );
              })}
              <FitBoundsOnChange bounds={regionBounds} />
            </MapContainer>
            <MapDetailCard field={selected} irrigation={irrigation} />
          </div>
          <p className="text-[10px] font-mono mt-2" style={{ color: C.textFaint }}>
            Use "Enter coordinates" or "Use my location" above the map to redefine the pilot region. Base imagery: Esri World Imagery.
            Overlay: ISRO/NRSC Bhuvan thematic WMS — confirm the exact layer URL in Bhuvan's Thematic Services portal before presenting.
          </p>
          {parcelsError && (
            <p className="text-[10px] font-mono mt-2" style={{ color: C.signal }}>{parcelsError}</p>
          )}
          {ndviError && (
            <p className="text-[10px] font-mono mt-2" style={{ color: C.signal }}>{ndviError}</p>
          )}
          {boundsChanged && (
            <div className="mt-2 rounded-md p-2" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
              {backendOnline ? (
                <p className="text-[10px] font-mono" style={{ color: C.amber }}>
                  Area moved — region stats refetch automatically from Bhuvan. Simulated field crop/stress data doesn't regenerate
                  (only its position moves). Click "Fetch real parcel data for this area" above for real per-parcel numbers here too.
                </p>
              ) : (
                <>
                  <p className="text-[10px] font-mono mb-1" style={{ color: C.amber }}>
                    Area moved, but no backend is running — showing the last saved snapshot, which still belongs to the old
                    location. Run <code>node server.mjs</code> for live fetches, or manually paste this into{" "}
                    <code>REGION_BOUNDS</code> in <code>scripts/fetch-lulc.mjs</code> (as <code>REGION_RING</code>, lon/lat order)
                    and <code>scripts/fetch-lulc-parcels.mjs</code>, then re-run them.
                  </p>
                  <pre className="text-[10px] font-mono overflow-x-auto" style={{ color: C.textMuted }}>{regionConfigSnippet}</pre>
                </>
              )}
            </div>
          )}
        </div>

        {/* Parcel map + detail */}
        <div id="parcels" className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4 scroll-mt-6">
          <div className="rounded-lg p-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
            <div className="flex items-center justify-between mb-3">
              <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>Parcel map</span>
              <div className="flex rounded-md overflow-hidden" style={{ border: `1px solid ${C.border}` }}>
                {[{ key: "crop", label: "Crop type" }, { key: "stress", label: "Moisture stress" }].map((opt) => (
                  <button key={opt.key} onClick={() => setViewMode(opt.key)} className="px-3 py-1.5 text-[11px] font-mono" style={{ background: viewMode === opt.key ? C.panelAlt : "transparent", color: viewMode === opt.key ? C.text : C.textFaint }}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative rounded-md p-2" style={{ background: MAP_BG, border: `1px solid ${C.borderSoft}` }}>
              <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}>
                {fields.map((f) => {
                  const band = stressBandFor(f.stress);
                  const color = viewMode === "crop" ? f.crop.color : band.color;
                  const isSelected = f.id === selectedId;
                  return (
                    <button key={f.id} onClick={() => setSelectedId(f.id)} className="aspect-square rounded-sm transition-transform" title={`${f.id} · ${f.crop.name}`} style={{ background: color, opacity: f.crop.name === "Fallow" && viewMode === "crop" ? 0.5 : 0.92, outline: isSelected ? `2px solid ${C.text}` : "none", outlineOffset: 1, transform: isSelected ? "scale(1.06)" : "scale(1)" }} />
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap gap-3 mt-3">
              {(viewMode === "crop" ? CROPS : STRESS_BANDS).map((item) => (
                <div key={item.name || item.key} className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: item.color, border: `1px solid ${C.border}` }} />
                  <span className="text-[10px] font-mono" style={{ color: C.textMuted }}>{item.name || item.label}</span>
                </div>
              ))}
            </div>

            <div className="mt-4">
              <FieldAlertDropdown fields={fields} selectedId={selectedId} setSelectedId={setSelectedId} t={T.en} anchorId="field-queue" scrollTargetId="parcels" />
              <WeatherWidget lat={REGION_CENTER[0]} lon={REGION_CENTER[1]} lang="en" t={T.en} />
              {/* Real officer session only — the guest/demo view has no
                  real officer identity, so posting/moderation wouldn't
                  mean anything there. */}
              {onLogout && <CommunityFeed role="officer" />}
            </div>
          </div>

          <div className="rounded-lg p-4 flex flex-col gap-4" style={{ background: C.panel, border: `1px solid ${C.border}` }}>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>Parcel {selected.id}</div>
                <div className="text-base font-semibold" style={{ color: C.text }}>{selected.crop.name}</div>
              </div>
              <span className="text-xs font-mono" style={{ color: C.textMuted }}>{selected.confidence}% conf.</span>
            </div>

            <div>
              <div className="text-[10px] font-mono uppercase tracking-wider mb-2" style={{ color: C.textFaint }}>Growth stage</div>
              <StageTrack stage={selected.stage} />
            </div>

            <div className="flex items-center gap-4">
              <StressGauge value={selected.stress} color={irrigation.band.color} />
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider flex items-center gap-1.5" style={{ color: C.textFaint }}>
                  Moisture stress
                  {selected.realStress && (
                    <span className="px-1 py-0.5 rounded text-[9px]" style={{ background: C.panel, color: C.veg, border: `1px solid ${C.border}` }}>
                      REAL — Sentinel-2/1{selected.realStressLive ? " (this area)" : " (saved snapshot)"}
                    </span>
                  )}
                </div>
                <div className="text-sm font-medium" style={{ color: irrigation.band.color }}>{irrigation.band.label}</div>
                {selected.realStress ? (
                  <>
                    <div className="text-xs mt-1" style={{ color: C.textMuted }}>NDVI (vegetation): {selected.ndvi?.toFixed(3)}</div>
                    <div className="text-xs" style={{ color: C.textMuted }}>SAR VV backscatter: {selected.sarVV?.toFixed(2)} dB</div>
                  </>
                ) : (
                  <div className="text-xs mt-1" style={{ color: C.textMuted }}>Soil moisture (SAR): {selected.soilMoisture}%</div>
                )}
                <div className="text-xs flex items-center gap-1" style={{ color: C.textMuted }}><CloudRain size={11} /> {selected.rainForecast} mm forecast, 5d</div>
              </div>
            </div>
            {selected.realStress && (
              <p className="text-[9px] font-mono -mt-2" style={{ color: C.textFaint }}>
                Real satellite measurements combined via a simplified heuristic — not a validated stress model.
              </p>
            )}

            <div className="rounded-md p-3" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
              <div className="text-[10px] font-mono uppercase tracking-wider mb-1.5" style={{ color: C.textFaint }}>Irrigation recommendation</div>
              <p className="text-xs mb-3 leading-relaxed" style={{ color: C.text }}>{irrigation.action}</p>
              <div className="grid grid-cols-3 gap-2">
                <div><div className="text-[9px] font-mono uppercase" style={{ color: C.textFaint }}>Depth</div><div className="text-sm font-mono" style={{ color: C.water }}>{irrigation.depth} mm</div></div>
                <div><div className="text-[9px] font-mono uppercase" style={{ color: C.textFaint }}>Volume</div><div className="text-sm font-mono" style={{ color: C.water }}>{irrigation.volume} m³</div></div>
                <div><div className="text-[9px] font-mono uppercase" style={{ color: C.textFaint }}>Duration</div><div className="text-sm font-mono" style={{ color: C.water }}>{irrigation.duration} hrs</div></div>
              </div>
              <div className="flex items-center gap-1 mt-3 text-[11px]" style={{ color: C.amber }}><ChevronRight size={12} /> Window: {irrigation.window}</div>
            </div>

            {/* 8-week stress trend */}
            <div className="rounded-md p-3" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
              <div className="flex items-center justify-between mb-2">
                <div className="text-[10px] font-mono uppercase tracking-wider" style={{ color: C.textFaint }}>8-week stress trend</div>
                <TrendingUp size={12} style={{ color: C.textFaint }} />
              </div>
              <TrendSparkline points={generateStressHistory(selected)} color={irrigation.band.color} />
              <p className="text-[9px] font-mono mt-1" style={{ color: C.textFaint }}>
                Simulated trend shape ending at today's reading — real week-over-week history needs a scheduled satellite pass archive, not yet wired up.
              </p>
            </div>

            <div className="text-[11px] flex items-center justify-between" style={{ color: C.textFaint }}>
              <span>Parcel area</span>
              <span className="font-mono" style={{ color: C.textMuted }}>{selected.area} ha</span>
            </div>

            <div className="rounded-md p-3" style={{ background: C.panelAlt, border: `1px solid ${C.border}` }}>
              <div className="text-[10px] font-mono uppercase tracking-wider mb-1.5 flex items-center gap-1.5" style={{ color: C.textFaint }}>
                <Satellite size={10} style={{ color: C.amber }} /> ISRO/NRSC Bhuvan — real land use, this parcel
              </div>
              {(() => {
                const raw = effectiveParcels?.parcels?.[selected.id];
                const row = Array.isArray(raw) ? raw[0] : raw;
                if (!row) {
                  return (
                    <p className="text-xs" style={{ color: C.textMuted }}>
                      Not fetched yet. Run <code className="font-mono" style={{ color: C.amber }}>node scripts/fetch-lulc-parcels.mjs</code> to
                      pull real per-parcel data from Bhuvan.
                    </p>
                  );
                }
                const classes = Object.entries(row)
                  .filter(([key]) => key !== "State")
                  .map(([key, value]) => [key.replace(/'/g, "").toUpperCase(), Number(value)])
                  .sort((a, b) => b[1] - a[1]);
                const dominant = classes[0];
                return (
                  <>
                    <p className="text-xs mb-2" style={{ color: C.text }}>
                      Dominant class: <span style={{ color: C.veg }}>{dominant ? dominant[0] : "—"}</span>
                      {dominant ? ` (${dominant[1]} km²)` : ""}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {classes.map(([code, val]) => (
                        <span key={code} className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ background: C.panel, color: C.textMuted, border: `1px solid ${C.border}` }}>
                          {code}: {val}
                        </span>
                      ))}
                    </div>
                    <p className="text-[9px] font-mono mt-2" style={{ color: C.textFaint }}>
                      Land-use category from ISRO, not crop species — crop type above is the simulated classifier output.
                    </p>
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        {/* Pipeline strip */}
        <div id="pipeline" className="mt-5 rounded-lg px-4 py-3 flex flex-wrap items-center gap-2 text-[10px] font-mono scroll-mt-6" style={{ background: C.panel, border: `1px solid ${C.border}`, color: C.textFaint }}>
          <span style={{ color: C.textMuted }}>OPTICAL + SAR</span><ChevronRight size={11} />
          <span style={{ color: C.textMuted }}>BHUVAN / LULC FUSION</span><ChevronRight size={11} />
          <span style={{ color: C.textMuted }}>CLASSIFY &amp; STAGE</span><ChevronRight size={11} />
          <span style={{ color: C.textMuted }}>STRESS INDEX</span><ChevronRight size={11} />
          <span style={{ color: C.veg }}>IRRIGATION ADVISORY</span>
          <span className="ml-auto" style={{ color: C.textFaint }}>Field data simulated. Map imagery: Esri / ISRO-NRSC Bhuvan.</span>
        </div>
      </div>
      </div>
    </div>
  );
}

export default AppRoot;
