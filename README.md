# AgriSense

A crop-monitoring and irrigation-advisory app with two views — a plain-
language **Farmer Mode** and a technical **Officer/Detailed dashboard** —
built around ISRO/NRSC's Bhuvan satellite data and Google Earth Engine
(Sentinel-1/2), plus a real NASA regional crop-dominance reading.

## What's real, and what's simulated

Being upfront about this matters, so here it is plainly (see
`PROJECT-SUMMARY.md` for the full breakdown with exact formulas):

**Real (genuine satellite/government data):**
- Land-use classification (crop/built-up/forest/etc.) — from ISRO/NRSC's
  Bhuvan LULC 50K API
- Vegetation health (NDVI) and soil-moisture proxy (SAR backscatter) — from
  Google Earth Engine, computed from actual Sentinel-2 and Sentinel-1
  imagery
- Regional crop dominance — NASA's GFSAD1000 dataset via Earth Engine; real,
  but only ONE reading for the whole monitored region (1km resolution), not
  per individual field
- The satellite basemap imagery itself (Esri World Imagery)

**Simulated (not real):**
- Specific crop type per field (Sugarcane/Cotton/Wheat/Vegetables) — no
  public API gives per-field crop species at useful resolution for free;
  this is seeded, deterministic, but simulated
- Growth stage (Sowing/Vegetative/Flowering/etc.) — same reason
- Rainfall forecast — no weather API wired in yet
- "Classification accuracy %" — meaningless without a trained model behind it

The moisture-stress score that combines real NDVI and SAR values uses a
**simplified heuristic formula** (see `scripts/fetch-ndvi-parcels.mjs`), not
a validated agricultural science model. Real inputs, simple math on top —
worth stating clearly rather than implying more rigor than it has.

## Quick start (no setup needed)

```bash
git clone https://github.com/vb-2007/Agrisense.git
cd Agrisense
npm install
npm run dev
```

Open `http://localhost:5173`. You land in **Farmer Mode** by default —
one field at a time, EN/Hindi toggle, plain-language advice, a "Listen"
button, and location controls (GPS or typed coordinates). Switch to
**Officer/Detailed view** via the grid icon for the full technical
dashboard. Both run entirely on real, pre-fetched ISRO/Earth Engine
snapshot data for the default pilot region (Nashik block, Maharashtra) —
**no API keys required for this.**

## Installing as an app

Both views have an **"Install App"** button in the header — tap it and the
browser (Android/desktop Chrome, Edge) adds AgriSense to your home screen
or app list as a standalone app, no terminal or build step needed. On
iOS Safari (which has no install prompt API), the same button shows
instructions for "Share → Add to Home Screen" instead.

## Optional: enabling live data for other locations

There is **no map-dragging** in this app — location changes only two
ways, both available in either view: tap **"Use my location"** (your
device's GPS) or type exact coordinates via **"Enter coordinates."**
Either one automatically fetches all four real datasets (region summary,
40 parcels, NDVI/SAR, crop dominance) for the new spot — no extra button
presses needed. This needs a small backend and two credentials, since
satellite APIs can't be called directly from a browser (CORS).

**1. Get a Bhuvan API token**
- Register at `https://bhuvan-app1.nrsc.gov.in/api`
- Generate an access token for "LULC AOI Wise" (expires every 24 hours —
  you'll need a fresh one each session)

**2. Get a Google Earth Engine service account key**
- Register your use case at `https://code.earthengine.google.com/register`
  (free for non-commercial/academic use)
- Create a Google Cloud project, enable the Earth Engine API for it
- Create a service account, generate a JSON key
- **Treat this key like a password** — never commit it or paste it
  anywhere outside your own machine. If it's ever exposed, delete/rotate
  it immediately in Google Cloud Console (IAM & Admin → Service Accounts).

**3. Create `.env` in the project root:**
```
BHUVAN_TOKEN=your_token_here
```

**4. Save your downloaded Earth Engine key as `service-account.json`**
in the project root (same folder as `package.json`).

**5. Run the backend, in a second terminal:**
```bash
node server.mjs
```

With both `npm run dev` and `node server.mjs` running, changing location
(GPS or coordinates) automatically fetches real parcel, NDVI/SAR, and
crop-dominance data for wherever you moved to. Manual "Fetch real..."
buttons are also available in Officer view, for re-fetching the same area
without moving (e.g. after refreshing an expired token).

## Refreshing the default region's data

The committed data in `src/data/` was fetched once for the Nashik pilot
region. To refresh it (needs the credentials above):

```bash
node scripts/fetch-lulc.mjs           # whole-region land-use stats
node scripts/fetch-lulc-parcels.mjs   # per-parcel land-use (40 calls, ~1 min)
node scripts/fetch-ndvi-parcels.mjs   # per-parcel NDVI/SAR (slower, several minutes)
```

All three are resumable — safe to re-run if interrupted.

## Database

The backend can persist to a real Postgres database — this is what turns
"today's satellite reading" into an actual growing history (the officer
dashboard's stress trend), and lets weather/mandi-price lookups survive a
server restart instead of re-fetching every time. It's optional: without
it, everything still works, just backed by an in-memory cache and a local
JSON file (`data/trend-log.json`) that resets whenever the server restarts.

**Setup** (either works — both have a free tier and give you a standard
Postgres connection string, so nothing else here needs to change):
- [Neon](https://neon.tech) — new project → copy the connection string
  from the dashboard (includes `?sslmode=require`, which is fine, `pg`
  ignores query params it doesn't recognize).
- [Supabase](https://supabase.com) — new project → Settings → Database →
  copy the "Connection string" (URI format, not the psql command).

Set it as `DATABASE_URL` — locally in `.env`, or as an environment
variable on your backend host (Render, etc.) alongside `BHUVAN_TOKEN`.
No separate migration step: the backend calls `CREATE TABLE IF NOT
EXISTS` for its five tables (`farmers`, `parcels`, `stress_readings`,
`weather_forecasts`, `mandi_prices`) once on startup, so the schema is
ready the moment `DATABASE_URL` is set — see `db.mjs` for the exact
columns.

**What's actually populated today**: `parcels` and `stress_readings` are
written automatically every time `/api/ndvi` succeeds (real Earth Engine
data required — see above). `weather_forecasts` and `mandi_prices` are
written on every real (non-snapshot) API call. `farmers` is written to by
registration/login — see "Accounts" below.

## Accounts

Farmers and officers are two separate, real login paths — this is what
makes "many farmers at once" actually work well: each farmer's location
only ever gets checked against real satellite data **once** (at
registration), not on every visit.

**How it works:**
- **Register** (name, password, location — "Use my location" or typed
  coordinates): the backend computes a region box around that point,
  picks a simulated crop type and a plausible sowing date the same
  honest way the rest of this app simulates things (clearly labeled,
  not derived from any real dataset), then queues a real Earth Engine
  job **and** a real Bhuvan job to check actual satellite data and
  actual ISRO land-use classification for that spot.
- **Login** (name, password): no Earth Engine call, and no Bhuvan call,
  at all — everything is already sitting in the database from
  registration. This is the entire point of persisting it.
- **Officer login** is a separate, single fixed account (`ADMIN_USERNAME`/
  `ADMIN_PASSWORD` env vars — see `.env.example`) that goes straight to
  the detailed dashboard. There's no self-serve officer signup, and no
  officer-account database table yet (see Known limitations).
- **The queues**: every Earth Engine job — a fresh registration, or the
  existing shared-demo `/api/ndvi` call — goes through one shared
  in-process queue (`enqueueEE` in `server.mjs`); every Bhuvan job goes
  through its own separate queue (`enqueueBhuvan`) — so concurrent
  farmers' registrations run one at a time per service instead of all
  hammering either one simultaneously, and a slow Bhuvan response
  doesn't make someone else's Earth Engine job wait, or vice versa. In
  practice this means the person after you waits a few seconds for
  their turn on each service, not that the whole site is blocked.
- **Harvest date**: a simple lookup table (`CROP_DURATION_DAYS` in
  `server.mjs`) of typical sowing-to-harvest days per crop, applied to
  the farmer's sowing date. This is a rough India-wide average, not a
  variety- or region-specific model — treated as a ballpark in the UI
  copy, not a guarantee.
- **Sessions** are signed tokens (HMAC, see `auth.mjs`), not cookies —
  the frontend stores one in `localStorage` and sends it as
  `Authorization: Bearer <token>`. Requires `SESSION_SECRET` set to a
  real random value in production (see `.env.example` for how to
  generate one) — anyone who knows this secret can forge a valid
  session for any account, including the officer role.
- **Guest access**: the login screen has a "Skip — view the regional
  demo" link, so the original shared pilot-region demo (what this
  README's other sections describe) stays reachable without an account.

## Community (farmer-to-farmer posts)

A farmer can post a short note — optionally with a photo — about a crop
issue; other farmers **nearby** see it in their own dashboard; an
officer can validate or highlight a post from the detailed dashboard.

- **"Nearby"** is a plain bounding-box radius (~0.5°, roughly 50km)
  around the farmer's own registered location — no PostGIS or
  `earthdistance` extension required, same plain-math approach as
  `boundsFromCenter` elsewhere in this app. An officer's view isn't
  distance-filtered at all — they see every post, since oversight spans
  many farmers, not one location.
- **Photos** are stored as base64 directly in Postgres (`community_posts.photo_data`,
  capped at 4MB per request) — not a real object-storage service
  (S3, Cloudinary, etc.). This is fine at pilot scale and requires zero
  extra infrastructure/API keys, but it is not how a production system
  at real scale should store images — a genuine known limitation, not
  an oversight.
- **Posts expire after 5 days automatically** — this is meant to be
  current, local chatter about an active issue, not a permanent
  archive. There's no timer/cron job for this: `db.mjs` deletes
  anything older than 5 days opportunistically, every time the feed is
  read, so it self-corrects even across a server restart.
- **Auth required for everything** — no anonymous posting, no
  anonymous reads. A farmer posts as themselves (their stored username
  and crop type are attached automatically); only an officer session
  can validate or highlight.

## Deploying

You can put this live on the web **without making your GitHub repo
public** and **without exposing `BHUVAN_TOKEN` or `service-account.json`**
— those never need to leave your own machine or your hosting platform's
secrets storage. A couple of things to understand first:

- **Private repo ≠ private site.** Vercel, Netlify, Render, and Railway
  all support deploying straight from a private GitHub repo (you connect
  via GitHub OAuth) — the *site* they publish is public at its URL, but
  your *source code* stays exactly as private as it is on GitHub.
- **The frontend bundle is always public.** Any JS shipped to the
  browser can be read by anyone who visits the site — that's true of
  every website, not specific to this app. That's exactly why the real
  secrets (`BHUVAN_TOKEN`, the Earth Engine key) must only ever live on
  the **backend** (`server.mjs`), which runs on your server and is never
  sent to the browser. The frontend only ever talks to your backend over
  HTTPS.
- This app is two separate deployables — a static frontend (Vite build)
  and a long-running Node backend (`server.mjs`, which needs a real
  server process, not a static host) — so they go to two different
  services.

**1. Deploy the backend first** (e.g. [Render](https://render.com) —
free tier works, supports private repos, and has a "Secret Files"
feature that's exactly what `service-account.json` needs):
- New → Web Service → connect your private repo → Start command
  `node server.mjs`.
- Under **Environment → Environment Variables**, add `BHUVAN_TOKEN`
  (paste the token value directly — Render encrypts it, and it's never
  written into your repo or sent to visitors). Same screen: optionally
  add `DATABASE_URL` (see "Database" above), `OPENWEATHER_API_KEY`, and
  `DATA_GOV_IN_API_KEY` — all optional, all fall back gracefully if left
  unset. **Not optional if you want accounts working**: `DATABASE_URL`,
  `SESSION_SECRET` (a real random value — see "Accounts" above for how
  to generate one), and `ADMIN_USERNAME`/`ADMIN_PASSWORD` for officer
  login.
- Under **Environment → Secret Files**, add a file with path
  `service-account.json` and paste the full contents of your Earth
  Engine key JSON. Render writes it to disk at container start, in a
  location your existing code already reads from — no code changes
  needed for this part.
- Once deployed, set `FRONTEND_ORIGIN` (same Environment Variables
  screen) to your frontend's URL from step 2 below — until then, leave
  it unset and come back to it.
- Note the backend's URL, e.g. `https://agrisense-backend.onrender.com`.

**2. Deploy the frontend** (e.g. [Vercel](https://vercel.com) or
[Netlify](https://netlify.com) — same story, private repos are fine):
- Import your private repo. Build command `npm run build`, output
  directory `dist`.
- Add an environment variable `VITE_BACKEND_URL` set to the backend URL
  from step 1. This isn't a secret — it's a public URL — so it's fine
  that it ends up in the frontend bundle.
- Deploy. Then go back to step 1 and set the backend's `FRONTEND_ORIGIN`
  to this frontend's URL, so the backend accepts requests from it
  (CORS defaults to local dev only, so this step is required).

**3. Verify**: open the frontend URL, move the map location, and check
the Officer dashboard actually pulls live data. If it silently falls
back to the static demo data, double-check `VITE_BACKEND_URL` (frontend)
and `FRONTEND_ORIGIN` (backend) match each other's real URLs exactly,
including `https://`.

Free tiers on Render spin down when idle, so the first request after a
quiet period can take 20–30 seconds — normal, not a bug.

## Disease detection

`ml/train_leaf_disease_model.py` is the Google Colab training script (free
GPU tier) used to train the shipped model: MobileNetV3-Small + CBAM
attention, trained on PlantVillage with PlantDoc's real field photos
mixed into training (not just held out for testing) — that mixing is what
actually addresses PlantVillage's well-documented lab-to-field accuracy
drop (~99% on its own test set, ~30-40% on real field photos, per Mohanty
et al. 2016 and later replications), rather than reporting the inflated
lab-only number.

**What's actually in this repo**: `ml/inference_service/` is a small,
separately-deployed Python service — `model.tflite` (6.7MB) and
`labels.txt` (66 classes) are the real trained weights from a completed
run, loaded once at startup and served over HTTP via `app.py` (Flask +
`ai-edge-litert`, Google's lightweight successor to `tflite-runtime` —
~58MB installed vs. ~1.9GB for full TensorFlow, which matters on a
free-tier host). `server.mjs`'s `/api/community/detect-disease` proxies
to it — kept as a separate service because Node has no good native
TFLite support, so this is server-to-server, not something server.mjs
does itself. Verified end-to-end in this repo's own testing: a real
photo through the full chain (frontend → Node → Python service → back)
returns real predictions.

**The actual achieved accuracy**: 62.30% on PlantDoc's real held-out
field-photo test set (252 images never seen during training) — the
honest number, not the ~99% training-set number, which the model
comfortably exceeds by overfitting past epoch 12 (visible in the
training log: training accuracy kept climbing to 99.4% while real-field
accuracy peaked at epoch 11-12 and then slipped back down). The
checkpointing only saves a new `best_model.pt` when real-field accuracy
improves, so what's shipped is the epoch-12 snapshot, not the
epoch-15 overfit one.

**Known crop-coverage gap, and it's enforced in code, not just
documented here**: PlantVillage/PlantDoc's 66 combined classes cover
~14-17 crop species — not cotton, sugarcane, or wheat, three of this
app's four crop categories. Only "Vegetables" (tomato/potato/pepper)
overlaps. `/api/community/detect-disease` checks the farmer's own
`cropType` against `DISEASE_MODEL_COVERED_CROPS` (currently just
`["Vegetables"]`) and refuses to even call the model for the other three
crops, returning an honest "not trained for this crop yet" message
instead of a confident wrong answer.

**Deploying the inference service**: it needs its own host (a second
Render Web Service works well, same pattern as the main backend) —
Start Command `gunicorn -w 1 -b 0.0.0.0:$PORT app:app` from the
`ml/inference_service/` directory, with `FRONTEND_ORIGIN` set the same
way as the main backend. Then set `DISEASE_MODEL_URL` on the **main**
backend (Render env vars, alongside `BHUVAN_TOKEN` etc.) to this
service's URL — without it, the detect-disease endpoint returns a clear
"not configured" response rather than failing.

**Not done yet**: no fine-tuning path for cotton/sugarcane/wheat (a
genuinely separate, harder-to-source dataset problem), and the model's
raw 66-class labels (e.g. `Tomato___Early_blight`) are shown to the
farmer as an unverified suggestion they can tap into their note — they
aren't reconciled with the app's own hand-written `IPM_GUIDANCE`
categories, which are a deliberately separate, coarser vocabulary.

## Known limitations

- The Bhuvan WMS map overlay (toggle on the live map) uses a placeholder
  layer URL — confirm the exact URL via Bhuvan's Thematic Services portal
  before relying on it.
- Land-use class codes (L01, L04, etc.) are shown as raw NRSC codes; exact
  human-readable names should be cross-checked against Bhuvan's published
  legend before citing them.
- The backend caches recent fetches in memory (last 6 regions, 15-minute
  expiry) — this resets whenever the server restarts.
- The GPS "Use my location" button requires a secure context — works on
  `localhost` or HTTPS, will fail silently on a plain-HTTP deployment.
- Hindi text-to-speech depends on a Hindi voice being installed on the
  device/browser (Windows: Settings → Time & Language → Language & Region
  → Add Hindi → download its Speech pack). Without one, the app shows an
  honest "no Hindi voice found" message rather than failing silently.
- Usernames are the only account identifier (no email/phone verification)
  — two different real farmers who both want "raj" will collide. Fine for
  a demo/pilot; add a phone-based identifier before real multi-user use.
- Officer login is one single fixed account (env vars), not a real
  multi-officer accounts table — everyone with the password shares one
  identity. `db.mjs` doesn't yet have an `admins` table; adding one and a
  matching `/api/auth/register-officer` (gated behind an existing
  officer's session) is the natural next step, not yet built.
- A registered farmer's own crop/sowing/harvest data (`MyFarmDashboard`)
  is intentionally separate from the shared 40-parcel demo grid the rest
  of this README describes — the officer dashboard still only shows that
  shared demo region, not a real per-farmer view across all registered
  accounts. That's a genuinely bigger feature (aggregating many farmers'
  real data into one dashboard) and is deliberately left for later.
- If `DATABASE_URL` isn't set, `/api/auth/*` returns a clear error rather
  than silently limping along — accounts have nowhere sensible to persist
  without a real database, unlike the rest of the app's fall-back-to-cache
  pattern.

## Tech stack

React + Vite, Tailwind, Leaflet/react-leaflet for the map, a small Node
backend (no framework) proxying Bhuvan and Earth Engine requests.

## Project docs

- `PRD.md` — problem, goals, user stories, feature scope
- `ARCHITECTURE.md` — how the frontend/backend/fallback pieces fit together
- `DESIGN.md` — the Officer-vs-Farmer design system and principles
- `PHASES.md` — what's built vs. what's left before submission
- `PROJECT-SUMMARY.md` — plain-language real-vs-simulated breakdown
- `.cursorrules` — rules for anyone (or any AI) editing this codebase

