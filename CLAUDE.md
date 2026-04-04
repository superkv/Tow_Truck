# Tow Truck Dispatch System — RoadReady

AI-powered tow dispatch: customer calls → Retell AI collects info → nearest driver found → driver accepts via link/PWA → live Uber-like tracking for both sides.

**Full documentation:** See `document.md` for everything — architecture, workflows, credentials, APIs, schemas, gotchas, deploy, and test procedures.

---

## Quick Reference

| Layer | Tool |
|-------|------|
| Voice AI | Retell AI (`agent_129d55baae04906784e9891750`) |
| SMS | Twilio (`+19166808192`) |
| Automation | n8n (local, exposed via ngrok) |
| Tracking App | Vercel (`https://tracking-app-jade-nine.vercel.app`) |
| Primary DB | Neon PostgreSQL (GPS state, job state, driver locations) |
| Cache | Upstash Redis (real-time driver positions, OTP, rate limiting, refresh tokens) |
| Real-time WS | Pusher (`ap2` cluster, app ID `2134325`) |
| Legacy Data | Google Sheets (`1HjaDLu-cTK-I1npLv4kyAvzdnRbG-ggYIKJWCZ5WGCE`) |
| Maps | Leaflet + OpenStreetMap + OSRM |

---

## Admin Access

- **Admin dashboard:** `https://tracking-app-jade-nine.vercel.app/admin`
- **Admin phone (OTP login):** `+923359519916`
- **Env var:** `ADMIN_PHONES=+923359519916` — comma-separated list; phones here get `role:'admin'` in JWT
- **JWT expiry:** 2h access token + 7d refresh token (auto-refreshed in driver pages)

### Driver Credentials (PIN login)

| Driver | Phone | PIN |
|--------|-------|-----|
| Shahis Anwar Khan | `+12097620044` | `786` |
| Saleem Akhtar | `+923110278856` | `8866` |

To view/add drivers: Admin dashboard → Drivers tab, or `SELECT phone_number, driver_name, pin FROM drivers;`

---

## Project Structure (All 6 Phases Complete)

```
tow_truck/
├── document.md                 # Single source of truth — full system documentation
├── CLAUDE.md                   # This file (quick reference for Claude Code)
└── tracking-app/               # Vercel app (deployed)
    ├── locate.html             # Customer GPS capture + peak mode banner
    ├── accept.html             # Driver job acceptance (SMS flow)
    ├── rate.html               # Customer driver rating (1–5 stars, public)
    ├── index.html              # Live tracking — dual marker (driver + customer), SSE + Pusher
    ├── vercel.json             # Routes + headers + cron (daily re-dispatch)
    ├── package.json            # @neondatabase/serverless, web-push, jsonwebtoken, googleapis, pusher
    ├── manifest.json           # PWA manifest
    ├── sw.js                   # Service worker v3 — network-first, push notifications
    ├── api/
    │   ├── gps.js              # GPS hub: locate, get_locate, job_init, activate, update, read, status
    │   │                       #   Pusher: type=update fires job-{token}/gps-update; type=status fires admin-drivers/driver-update
    │   ├── admin.js            # Unified admin API
    │   │                       #   GET:  stats|drivers|jobs|failed|live-map|health|analytics|pusher-config|peak-status
    │   │                       #   POST: drivers|onboard|cancel-job|rate-job|peak-toggle (PUT)
    │   ├── auth.js             # OTP login — 402 if subscription expired; role='admin' for admin phones
    │   ├── stream.js           # SSE — ?type=jobs (driver) or ?type=track (customer), 8s window, 1s poll
    │   ├── dispatch.js         # PostGIS top-10 → composite score (proximity × acceptance_rate) → offer top 3
    │   │                       #   Filters by vehicle_required; company_id scoped
    │   ├── driver-accept.js    # Atomic row-lock accept/decline — EMA acceptance_rate update
    │   ├── driver-response.js  # Proxy → /api/driver-accept (ngrok fallback kept)
    │   ├── job-complete.js     # Complete job via state machine; sends rating SMS to customer
    │   │                       #   Fires Pusher admin-jobs/job-completed event for instant dashboard update
    │   ├── driver-login.js     # Phone + PIN → 2h JWT + 7d refresh token (rate-limited: 5/15min)
    │   ├── driver-job.js       # PWA job polling + ?type=history
    │   ├── driver-subscribe.js # GET: VAPID public key | POST: save push subscription
    │   ├── driver-push.js      # Web Push — retry once after 3s, auto-cleanup 410 Gone
    │   └── cron/
    │       └── re-dispatch.js  # Daily cron: re-offer stale jobs + health alerts + subscription reminders
    ├── lib/
    │   ├── db.js               # Neon PostgreSQL (pooled serverless)
    │   ├── redis.js            # Upstash Redis (GPS cache, OTP, rate limiting, refresh tokens)
    │   ├── pusher.js           # Pusher server singleton (PUSHER_ENABLED flag, no-op if env missing)
    │   ├── sheets.js           # Google Sheets API
    │   ├── sheets-sync.js      # Async write-behind to Sheets (non-blocking, fire-and-forget)
    │   ├── osrm.js             # OSRM road-based ETA with Haversine fallback
    │   ├── state-machine.js    # Job state transitions (pending→offered→accepted→…→completed/cancelled)
    │   ├── rate-limit.js       # Redis-backed rate limiting (INCR + EXPIRE pattern)
    │   ├── logger.js           # Structured JSON logging (console.log → Vercel captures)
    │   └── sentry.js           # Sentry error tracking (no-op if SENTRY_DSN not set)
    ├── admin/
    │   ├── index.html          # Admin OTP login — handles 402 subscription_expired screen
    │   ├── dashboard.html      # Real-time SSE + Pusher live map; peak mode toggle banner
    │   │                       #   Driver markers: name label + glowing ring when moving; movement detected by lat/lng delta
    │   │                       #   Pusher admin-jobs channel: instant job-completed event → reloads jobs table + stats
    │   ├── drivers.html        # Driver CRUD (add, edit, delete) — includes vehicle_type dropdown
    │   ├── jobs.html           # Job list with filter + detail drawer + event timeline + cancel button
    │   ├── failed.html         # Failed dispatches — re-dispatch, resolve, manual cron trigger
    │   ├── analytics.html      # 30d summary, driver leaderboard (with ⭐ rating), jobs-per-day
    │   └── onboard.html        # Self-serve company signup (starter plan, 30-day trial)
    ├── driver/
    │   ├── index.html          # Login: PIN or OTP — saves rr_token + rr_refresh_token
    │   ├── home.html           # Status toggle, GPS, SSE job stream, authedFetch (auto token refresh)
    │   ├── job.html            # Incoming job alert — offline banner + localStorage cache of params
    │   ├── active.html         # Active job tracking — DRIVER PERSPECTIVE (opposite of customer view)
    │   │                       #   YOU = blue truck icon (heading-aware, camera follows driver)
    │   │                       #   PICKUP = red teardrop pin labeled "PICKUP" (destination)
    │   │                       #   Blue dashed route line; card shows "En Route to Pickup" + distance/ETA to customer
    │   └── history.html        # Past jobs (calls /api/driver-job?type=history)
    └── icons/
        ├── icon-192.png
        └── icon-512.png
```

**Deleted/merged files (no longer exist):**
- `api/driver-status.js` → merged into `api/gps.js` as `case 'status':`
- `api/vapid-public-key.js` → merged into `api/driver-subscribe.js` GET handler
- `api/driver-history.js` → merged into `api/driver-job.js` as `?type=history`

Vercel Hobby plan: **12-function limit** — all merges above were done to stay within limit.

---

## Vercel Project Info

- **Team slug:** `hamza-saleems-projects-8b77d2a1`
- **Project:** `tracking-app` (ID: `prj_HLZoJXjT9K82bPXdww9NcsTtSOxK`)
- **Pull env vars (when needed for local testing):**
  ```bash
  vercel link --token="vcp_..." --scope hamza-saleems-projects-8b77d2a1 --project tracking-app --yes
  vercel env pull .env.local --token="vcp_..." --yes
  # Delete .env.local immediately after use — contains DB password + INTERNAL_API_KEY
  rm tracking-app/.env.local
  ```
- **JWT_SECRET is production-only** — not in dev env vars; only available inside deployed Vercel functions

## Deploy

```bash
cd tracking-app
vercel deploy --prod --token="YOUR_VERCEL_TOKEN_HERE" --yes
```

---

## Key Architecture

### Auth flow
- **Drivers (PIN):** `POST /api/driver-login` → 2h access JWT + 7d refresh token → `localStorage.rr_token` + `localStorage.rr_refresh_token`
- **Drivers/Admin (OTP):** `POST /api/auth` with `type:'request_otp'` → SMS → `type:'verify_otp'` → 2h JWT + 7d refresh token; `role:'admin'` if phone in `ADMIN_PHONES`
- **Token refresh:** `POST /api/auth` with `type:'refresh'` + refresh_token → new 2h access token (stored in Redis)
- **authedFetch()** in `driver/home.html`, `driver/job.html`, `driver/active.html`, `driver/history.html` — auto-calls refresh on 401, retries, logs out if refresh fails
- **Subscription check:** `auth.js` returns 402 + `code:'subscription_expired'` if `companies.subscription_expires_at` is in the past; `admin/index.html` shows upgrade screen
- All protected endpoints verify JWT via `Authorization: Bearer <token>`
- SSE endpoints accept token via `?auth=<token>` URL param (EventSource can't set headers)

### Dispatch flow
1. Retell AI call ends → n8n WF1 (thin forwarder) → `POST /api/dispatch`
2. `dispatch.js`: PostGIS finds top 3 closest available drivers matching `vehicle_required` → OSRM ETA + composite score (proximity × acceptance_rate) → SMS + push to all 3 simultaneously
3. First driver to accept wins (atomic `SELECT FOR UPDATE` row lock)
4. Losers released back to `available`; re-dispatch cron handles no-response after 2 min

### GPS flow (type='status' — driver PWA)
1. Driver taps "Go Available" → `postStatus('available', null, null)` fires immediately via `authedFetch`
2. `watchPosition` starts → each fix calls `postStatus('available', lat, lng)` (1s client debounce)
3. `POST /api/gps` → verifies JWT → updates `drivers.status` in Postgres + writes Redis + upserts `driver_locations` + fires Pusher `admin-drivers/driver-update`
4. Admin dashboard: SSE `EventSource /api/admin?type=live-map&auth=<token>` pushes updates every 1s; Pusher fires per-driver instant updates

### Admin dashboard (real-time SSE + Pusher)
- `startLiveStream()` opens EventSource to `?type=live-map` — server polls every 1s, closes at 8s, EventSource auto-reconnects
- `startPusher()` subscribes to `admin-drivers` channel — instant per-driver marker updates without 8s reconnect gap
- Also subscribes to `admin-jobs` channel — `job-completed` event triggers instant `loadJobs()` + `loadStats()` (no polling lag)
- **Driver map markers:** name label floats above dot; glowing ring pulse when lat/lng changes by >0.00005° (~5m); popup shows lat/lng coords
- Movement detection: `driverLastPos` map tracks previous position per driver — compares on every SSE + Pusher update
- Single SSE message updates both map markers AND drivers table
- Green pulsing `● Live` indicator in topbar shows connection state
- Stats refresh every 15s via polling
- **Peak mode toggle:** company admins see a red banner + toggle button on dashboard; customers see warning on `/locate`
- Analytics page: `/admin/analytics` — jobs/day, driver leaderboard with ⭐ avg rating, avg accept time

### Dual tracking perspectives (customer vs driver)
- **Customer view (`index.html`):** Driver = green animated truck moving toward them; Customer = red teardrop "I'm here" pin; SSE + Pusher; route line indigo dashed
- **Driver view (`driver/active.html`):** YOU = blue truck labeled "YOU" (heading-aware, rotates as driver moves; camera pans following driver); PICKUP = red teardrop pin labeled "PICKUP" (destination); route line blue dashed; card shows "En Route to Pickup" with distance + ETA to customer
- The two views are intentionally opposite in color, label, and camera behavior so each party instantly understands their own role

### Rating system
- On job complete: `job-complete.js` sends SMS to customer with `/rate?token=<job_token>` link
- Customer submits 1–5 stars → `POST /api/admin?type=rate-job` → updates `jobs.driver_rating` + recalculates `drivers.avg_rating` (EMA-style with `rating_count`)
- Leaderboard in `/admin/analytics` shows ⭐ avg rating per driver

### Vehicle type filtering
- Drivers have `vehicle_type` (standard/flatbed/heavy/motorcycle) — set via admin Drivers page
- Dispatch requests include `vehicle_required` — PostGIS query filters `COALESCE(d.vehicle_type,'standard') = vehicle_required`
- Existing drivers default to 'standard'

### Offline resilience (driver PWA)
- `driver/active.html`: caches job data to `localStorage` on each poll; restores on network failure; red "Offline" banner via `navigator.onLine` + window events
- `driver/job.html`: caches job params to `localStorage.rr_pending_job` on load; offline banner
- Service worker v3 (`roadready-v3`) — old v2 caches auto-deleted on activate

### Re-dispatch cron
- Runs **daily** at midnight (Vercel Hobby limit — can't do every minute)
- For every-minute re-dispatch: set up external cron at [cron-job.org](https://cron-job.org) → `GET https://tracking-app-jade-nine.vercel.app/api/cron/re-dispatch` with `Authorization: Bearer <CRON_SECRET>`
- Manual trigger available: Admin → Failed Dispatches → "Run Re-dispatch" button
- Every 5th run: checks Postgres + Redis health → SMS admin if down (deduped 30-min TTL)
- **Subscription reminders:** checks companies where `subscription_expires_at` within 7 days → sends SMS; deduped per 24h via `reminder_sent_at`

### Rate limiting (all endpoints)
| Endpoint | Limit | Window |
|----------|-------|--------|
| `POST /api/driver-login` | 5 | 15 min per phone |
| `POST /api/auth` request_otp | 3 | 15 min per phone |
| `POST /api/auth` verify_otp | 5 | 15 min per phone |
| `POST /api/gps` type=update | 2 | 1 sec per driver |
| `POST /api/gps` type=status | 5 | 1 sec per driver |
| `GET /api/driver-accept` accept | 3 | 1 min per job+driver |
| `POST /api/job-complete` | 2 | 1 min per token |

### Service worker (v3 — network-first)
- Cache name: `roadready-v3`
- Strategy: network-first for pages, skip for `/api/*`
- Old caches (v1, v2) auto-deleted on activate
- **If drivers see stale behavior:** hard-refresh (Ctrl+Shift+R / hold reload on mobile)

---

## Remaining items

1. **Structured logging (`logger`) in all API files** — currently only in `admin.js`, `cron/re-dispatch.js`, `driver-push.js`; missing in `gps.js`, `dispatch.js`, `driver-accept.js`, `job-complete.js`, `stream.js`, `driver-login.js`
2. **Cron every-minute** — requires Vercel Pro or external cron service (documented above)
3. **`AUTH_MODE=pin|otp` toggle** — env var to hide PIN or OTP option on login page (minor; both are shown currently)
4. **Pusher env var trailing newline** — `PUSHER_KEY` and `PUSHER_CLUSTER` in Vercel dashboard may have trailing `\n`; edit env vars to trim whitespace

---

## Key Gotchas

- **`GPS_BACKEND=postgres`** must be set in Vercel env — if not set, all GPS calls silently proxy to ngrok (n8n legacy mode)
- **ngrok URL changes** on restart — update `api/driver-response.js` and `N8N_GPS_WEBHOOK_URL` env var
- **Google Sheets coords are strings** — always `parseFloat()` before Haversine
- **WF1 calls Vercel** (not localhost:5678) for customer GPS and driver positions
- **`/api/job-complete`** has no ngrok dependency — works independently
- **Redis** stores driver GPS with 120s TTL — customer tracking reads Redis first, Postgres fallback
- **Admin JWT must have `role:'admin'`** — old tokens without this field get 401; re-login at `/admin`
- **`ADMIN_PHONES` env var** must be set in Vercel production — otherwise OTP login issues driver-only tokens
- **Driver location not showing on map** — check `driver_locations` table has rows; `SELECT * FROM driver_locations;` — if empty, driver's GPS permission was never granted or GPS never got a fix; the green blinking dot must be showing on their home screen
- **Driver status "Available=0" in dashboard:**
  1. Check `GPS_BACKEND=postgres` is set
  2. Check `JWT_SECRET` is set (same across all functions)
  3. Driver may be running cached old `home.html` — ask them to hard-refresh (service worker is now v3)
  4. Verify: `SELECT status, last_gps_at FROM drivers;` — should show 'available'
- **Admin SSE disconnects every ~8s** — this is normal (Vercel function timeout); EventSource auto-reconnects; Pusher fills the gap with instant updates
- **Refresh token stored in Redis** — key: `refresh:<token_id>`, TTL 7 days; if Redis is cleared, all drivers are logged out
- **Rate limiting:** Redis key `login:<phone>`, `gps_rate:<id>`, `accept_rate:<token>:<phone>` etc. — all expire per their window
- **Health alerts:** every 5th cron run (~5 min if using external cron, daily if Hobby); SMS deduped with 30-min Redis TTL
- **Sentry:** no-op unless `SENTRY_DSN` env var is set — add free DSN from sentry.io to enable
- **PostGIS required** — `CREATE EXTENSION IF NOT EXISTS postgis;` must have been run on Neon DB; `driver_locations.geom` column + trigger must exist for nearest-driver dispatch to work
- **`/api/dispatch` requires `job_token` in POST body** — caller (n8n WF1) must generate and pass the UUID; the endpoint does not auto-generate it
- **Dispatch `no_drivers_available`** — fails if `driver_locations.updated_at > 10 min`; fix with: `UPDATE driver_locations SET updated_at = NOW(), geom = ST_SetSRID(ST_MakePoint(lng, lat), 4326) WHERE driver_id = ?`
- **Seeding test jobs** — use `node -e` + `@neondatabase/serverless` (already in node_modules) to INSERT directly into `jobs`, `job_gps_state`, `driver_locations` for testing without going through dispatch
- **Peak mode toggle** — only visible to company admins (JWT has `company_id`); super-admin (no company_id) does not see the toggle
- **Subscription expiry blocks login** — `auth.js` returns 402 for expired companies; admin login shows upgrade screen; run cron manually to test reminder SMS flow
- **Vehicle type filter** — existing drivers have `vehicle_type='standard'` by default; dispatch won't find flatbed/heavy/motorcycle drivers unless explicitly set via admin Drivers page

---

## Phase 5 — Implemented (2026-03-30)

### 5.1 Instant job completion in admin dashboard
- **`api/job-complete.js`** — after state machine completes the job, fires Pusher event `admin-jobs` channel → `job-completed` (payload: `job_token`, `status`)
- **`admin/dashboard.html`** — `startPusher()` now also subscribes to `admin-jobs` channel; on `job-completed` event: calls `loadJobs()` + `loadStats()` immediately — no 15s polling wait

### 5.2 Driver map markers — name labels + movement detection
- **`admin/dashboard.html`** — `makeDriverIcon(color, name, moving)` helper builds a Leaflet `divIcon` with:
  - Driver name label floating above the colored dot
  - Glowing ring (matching status color) when `moving=true` (lat/lng delta > 0.00005°)
- `driverLastPos` map tracks previous lat/lng per driver across both SSE and Pusher updates
- Popup shows name, status, and live lat/lng coordinates
- Works identically for SSE (bulk render) and Pusher (per-driver instant update)

### 5.3 Driver view — opposite perspective from customer
- **`driver/active.html`** — completely redesigned map markers and UX to show driver's own perspective:
  - **YOU marker:** blue circle with tow truck SVG + "YOU" label + heading arrow + live pulse ring; truck SVG rotates to match movement bearing
  - **PICKUP marker:** red teardrop pin with "PICKUP" label (same style as customer's own pin in customer view)
  - **Route line:** blue dashed (vs indigo in customer view) — signals "my path to pickup"
  - **Camera:** follows driver on every GPS update (`map.panTo`) — driver stays centered, customer pin visible ahead
  - **Bottom card:** headline = issue type ("En Route to Pickup"); secondary = driver name; labels say "Distance to customer" + "ETA at pickup"; CTA = "Arrived at Customer"
  - `calcBearing()` added for heading calculation; `youHeading` updated only when movement > 5m to avoid jitter

---

## Phase 4 — Implemented (2026-03-30)

### 4.1 Driver rating system
- **`api/job-complete.js`** — sends SMS to `customer_phone` with `/rate?token=<job_token>` link after job completes
- **`api/admin.js`** — `POST ?type=rate-job` (public, token-secured): updates `jobs.driver_rating`, recalculates `drivers.avg_rating` and `rating_count`
- **`rate.html`** — NEW: public 5-star rating page; submits to `rate-job` endpoint; shows done screen on success
- **`admin/analytics.html`** — ⭐ Rating column added to driver leaderboard

### 4.2 Vehicle type filtering
- **`api/dispatch.js`** — `vehicle_required` param added to job INSERT + PostGIS driver SELECT filter
- **`api/admin.js`** — `addDriver` and `updateDriver` accept and persist `vehicle_type`; validated against allowed values
- **`admin/drivers.html`** — Vehicle Type dropdown in add/edit modal; Vehicle column in drivers table

### 4.3 Offline resilience
- **`driver/active.html`** — red offline banner (`navigator.onLine`), localStorage job cache (`rr_active_job_<token>`), `restoreFromCache()` on network failure, cache cleared on job complete
- **`driver/job.html`** — offline banner, caches job params to `localStorage.rr_pending_job` on load, clears on accept/decline
- **`sw.js`** — bumped cache version `roadready-v2` → `roadready-v3`; old caches auto-deleted on activate

### 4.4 Peak hour toggle
- **`api/admin.js`** — `PUT ?type=peak-toggle`: flips `companies.peak_mode`, returns new state + message
- **`api/admin.js`** — `GET ?type=stats`: includes `peak_mode` + `peak_message` for company admins
- **`api/admin.js`** — `GET ?type=peak-status` (public): returns current peak status for customer pages
- **`admin/dashboard.html`** — red banner + "Turn On/Off" toggle button (company admins only)
- **`locate.html`** — fetches `/api/admin?type=peak-status` on load; shows amber warning banner if peak mode active

### 4.5 Subscription reminders
- **`migrations/phase4.sql`** — `companies.subscription_expires_at` (default 30 days from signup) + `reminder_sent_at`
- **`api/admin.js`** — `onboardCompany` sets `subscription_expires_at = NOW() + 30 days`
- **`api/auth.js`** — `verifyOtp` joins `companies` table; returns 402 + `code:'subscription_expired'` if expired
- **`api/cron/re-dispatch.js`** — `maybeSubscriptionReminders()`: finds companies expiring within 7 days, sends SMS reminder, updates `reminder_sent_at` (deduped per 24h)
- **`admin/index.html`** — handles 402 response in `verifyCode()` → shows subscription expired card with support contact link

### DB migrations applied (2026-03-30)
```sql
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS driver_rating INT CHECK (driver_rating BETWEEN 1 AND 5);
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS avg_rating    FLOAT DEFAULT 5.0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS rating_count  INT   DEFAULT 0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_type     TEXT DEFAULT 'standard';
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS vehicle_required TEXT DEFAULT 'standard';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS peak_mode    BOOLEAN DEFAULT FALSE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS peak_message TEXT    DEFAULT 'High demand — estimated wait +10 min';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS reminder_sent_at        TIMESTAMPTZ;
```

### Env vars added to Vercel (production)
- `PUSHER_APP_ID=2134325`
- `PUSHER_KEY=e7a1a4525ed11ce7965c`
- `PUSHER_SECRET=a6ebee0bd3eba1209111`
- `PUSHER_CLUSTER=ap2`

---

## Phase 3 — Implemented (2026-03-30)

### 3.1 Pusher WebSocket real-time tracking
- **`lib/pusher.js`** — NEW: Pusher server singleton (`getPusher()`); guarded by `PUSHER_ENABLED` flag (no-op if env vars missing)
- **`package.json`** — added `pusher: ^5.2.0`
- **`api/gps.js`** — `type=update`: triggers `job-{token}` channel → `gps-update` event; `type=status`: triggers `admin-drivers` channel → `driver-update` event; both fire-and-forget
- **`index.html`** — Pusher CDN + `startPusher()`: subscribes to `job-{token}`, calls `updateDriverMarker()` on GPS push; SSE remains as fallback
- **`admin/dashboard.html`** — Pusher CDN + `startPusher()`: subscribes to `admin-drivers`, instant marker updates alongside SSE

### 3.2 Self-serve company onboarding
- **`api/admin.js`** — `POST ?type=onboard` (public): validates phone, inserts `companies` + `drivers` (is_company_admin=true), sends welcome SMS
- **`admin/onboard.html`** — NEW: self-serve signup form (company name + phone, starter plan, 30-day trial)

---

## Phase 2 — Implemented (2026-03-30)

### 2.1 Job cancellation
- **`lib/state-machine.js`** — added `cancelled` to `en_route` transitions
- **`api/admin.js`** — `POST ?type=cancel-job` with company ownership guard + driver push notification
- **`admin/jobs.html`** — "Cancel Job" button in job drawer; `cancelled` badge + status filter

### 2.2 Driver acceptance_rate
- **`api/driver-accept.js`** — EMA update on accept (`rate * 0.9 + 0.1`) and decline (`rate * 0.9`)
- **`api/dispatch.js`** — composite score `(1/distance_km) × acceptance_rate`, offers top 3

### 2.3 Multi-tenancy (company_id)
- **`api/auth.js` + `api/driver-login.js`** — `company_id` and `company_admin` role embedded in every JWT
- **`api/admin.js`** — all queries scoped by `company_id`; super-admin bypasses
- **`api/dispatch.js`** — driver SELECT and job INSERT scoped by `company_id`
- **`api/stream.js` + `api/driver-job.js`** — job queries use JWT `driver_id` + `company_id` filter

### 2.4 Subscription tier limit
- **`api/admin.js` addDriver** — checks `companies.max_drivers` before inserting; returns 403 with upgrade message

---

## Phase 1 — Implemented (2026-03-29)

- **`api/driver-accept.js`** — sends Twilio SMS to `customer_phone` after accept with ETA + tracking link
- **`driver/job.html`, `driver/active.html`, `driver/history.html`** — added `authedFetch` + `signOut`; all bare `fetch` calls replaced
- **`api/stream.js` `type=track`** — already returned `driver_name`, `driver_phone`, `eta_minutes`

---

## Phase 6 — Implemented (2026-04-03)

All 8 features complete. Full spec in `plan.md`.

### F1: Sequential dispatch
- **`api/dispatch.js`** — expanding radius 200m→5000m (100m steps); offers ONE driver at a time; stores `offered_drivers[]`, `current_offer_index=0`, `offered_at=NOW()`
- **`api/cron/re-dispatch.js`** — advances `current_offer_index` on 2-min timeout; `maybeWeeklyReports()` sends driver SMS every Monday

### F2+F3: Live ETA + smooth GPS
- **`driver/active.html`** — includes `eta_minutes` in every GPS POST body → `api/gps.js` writes back to `job_gps_state`
- GPS debounce 1s→2s; `ANIM_MS=1800` in `index.html` and `driver/active.html`; rate limit 1/2s per driver

### F4: Customer cancel
- **`index.html`** — cancel button shown for `offered/accepted/en_route_to_customer`; calls `POST /api/admin?type=cancel-job` with `{ token }` (no admin JWT)
- **`api/admin.js` `cancelJob`** — accepts `job_token` as proof of ownership; state machine handles notification

### F5: Two-sided rating
- **`rate.html`** — `?side=driver` shows "Rate Your Customer"; routes to `POST /api/admin?type=rate-customer`
- **`api/job-complete.js`** — sends rating SMS to both customer and driver on final completion
- **`api/admin.js`** — `rateCustomer()` updates `jobs.customer_rating` + EMA on `drivers.avg_customer_rating`

### F6: Weekly driver SMS report
- **`api/cron/re-dispatch.js`** `maybeWeeklyReports()` — runs only on Mondays (`getDay()===1`); Redis dedup key `weekly_report:<driverId>:<weekStart>` TTL 7d

### F7: Uber-style driver map
- **`driver/active.html`** — `leaflet-rotate` CDN plugin; `map.setBearing(youHeading)`; 30m camera lead-ahead; speed HUD badge (`#speed-hud`); zoom 17 moving / 15 stopped >30s

### F8: Two-leg journey (pickup → shop)
- **State machine** (`lib/state-machine.js`): `arrived_at_customer → loading → en_route_to_shop → arrived_at_shop → completed`
- **`api/gps.js`** `type='set_shop'` — public, token-secured; updates `jobs` + `job_gps_state` destination fields
- **`locate.html`** — reads `?service_type=` from URL; Overpass API finds nearest shop; POSTs `set_shop` non-blocking
- **`driver/active.html`** — 4 leg buttons with modal confirmation; shop pin (blue) replaces pickup pin (red) on leg 2; route redrawn to shop
- **`index.html`** — shop marker (blue); leg status bar under header; done overlay with shop name
- **`api/job-complete.js`** — handles intermediate transitions; `arrived_at_shop` triggers final completion + GPS audit (`completed_at_lat/lng`)
- **`api/stream.js` `trackStream`** — JOINs `jobs` table for authoritative status + returns `destination_lat/lng/name` + `leg`; hash includes `leg` so leg changes trigger SSE push
- **`api/stream.js` `jobsStream`** — active-job query includes all Phase 6 statuses

### DB migrations applied (2026-04-03)
```sql
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS current_offer_index INT DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS offered_at TIMESTAMPTZ;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_rating INT CHECK (customer_rating BETWEEN 1 AND 5);
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS avg_customer_rating FLOAT DEFAULT 5.0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS customer_rating_count INT DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS service_type TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_name TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_lng DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_address TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS driver_start_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS driver_start_lng DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_start_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_start_lng DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_confirmed_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_confirmed_lng DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS completed_at_lat DOUBLE PRECISION;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS completed_at_lng DOUBLE PRECISION;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS destination_lat DOUBLE PRECISION;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS destination_lng DOUBLE PRECISION;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS destination_name TEXT;
ALTER TABLE job_gps_state ADD COLUMN IF NOT EXISTS leg TEXT DEFAULT 'pickup';
```

---

## Key Gotchas (Phase 6)

- **`stream.js` 8s SSE is intentional** — Vercel Hobby 10s function limit; EventSource auto-reconnects. The `posttooluse-validate` hook flags it as "long-running" — false positive, do NOT refactor to Workflow
- **`job_gps_state.status` lags behind `jobs.status`** for Phase 6 states — always JOIN `jobs` table when Phase 6 states matter (`arrived_at_customer`, `loading`, `en_route_to_shop`, `arrived_at_shop`)
- **`offered_drivers` column** — must be `TEXT[]` (Postgres array) in `jobs` table; `dispatch.js` stores phone array, `re-dispatch.js` reads it to advance offer index
- **Overpass API** — can be slow or down; `locate.html` uses `AbortSignal.timeout(8000)` and silently fails; always non-blocking
- **`service_type` values** — must match `OSM_TAG_MAP` keys in `locate.html`: `mechanic`, `tire shop`, `gas station`, `auto parts`, `car wash`

---

## Post-Phase 6 Fixes (2026-04-03)

### GPS animation + road-following
- **`driver/active.html`** — added RAF cubic-ease `animateMarkerTo()` (was missing — marker teleported); `drawRoute()` changed from `overview=simplified` → `overview=full` for dense polyline points; added `routeCoords[]`, `nearestRouteIdx()`, `lerpAlongPolyline()` — marker now follows road segments not straight line; bearing updates every RAF frame from road direction (not just GPS fix) for smooth curve rotation
- **`index.html`** — same `nearestRouteIdx()` + `lerpAlongPolyline()` added; `animateTo()` upgraded to road-following; truck heading updates per-frame; distance refresh every 5s from `renderedLat/renderedLng`; OSRM ETA re-fetch every 60s
- **Key rule**: always use `overview=full` for OSRM when storing polyline for animation — `overview=simplified` gives ~8 pts for 5km route, `overview=full` gives 200+ pts

### Dispatch sort fix (nearest driver first)
- **`api/dispatch.js`** — changed sort from composite score `(1/distKm) × acceptance_rate` to **distance-first**; `acceptance_rate` only breaks ties within 200m band
- **Why**: composite score let a 1km driver with rate=1.0 score higher than 0.5km driver with rate=0.3 — wrong for sequential dispatch where proximity is primary

### Test simulation pattern
- Use `type=update` (not `type=status`) to simulate driver GPS for customer tracking — `type=status` only updates admin map; `type=update` updates `job_gps_state.driver_lat/lng` + fires Pusher `job-{token}/gps-update`
- DB migrations must be applied before dispatch will work — run the SQL block from "DB migrations applied (2026-04-03)" section above
- `driver-login` endpoint requires field `driver_id` (not `phone`) in request body

---

## Map & GPS Gotchas (2026-04-04)

- **Double-rotation bug** — when `map.setBearing(heading)` (leaflet-rotate) is active, do NOT also rotate the driver SVG icon by heading — they compound. Let map rotation handle heading-up; icon always points "up" in its own HTML space.
- **Map shake from `panTo`** — `panTo({animate:true, duration:1.8})` called every GPS update (1s) creates competing Leaflet animations → visible shake. Fix: drive camera follow inside the RAF loop using `map.setView([lat,lng], zoom, {animate:false, noMoveStart:true})` — no competing animations possible.
- **Device compass heading** — `pos.coords.heading` from `watchPosition` gives bearing even when driver is stationary/rotating in place. Always prefer it over `calcBearing()` (which requires position movement). Pattern: `if (deviceHeading != null && !isNaN(deviceHeading)) youHeading = deviceHeading`
- **GPS rate limit location** — `api/gps.js` type=`update`: `rateLimit('gps_rate:${driver_id}', 1, N)` where N = window in seconds. Currently 1s. DB debounce currently 900ms. Don't tighten below 500ms or Postgres upserts will queue.
- **leaflet-rotate on index.html** — must add CDN `<script src="https://cdn.jsdelivr.net/npm/leaflet-rotate@0.2.8/dist/leaflet-rotate-src.js">` before using `{rotate:true, touchRotate:true}` map options — omitting the script causes silent failures.
- **Touch rotate** — `touchRotate: true` in map options enables two-finger rotation on mobile for both driver (`active.html`) and customer (`index.html`). Driver map auto-rotates to heading; customer map is free-rotate only.
- **n8n WF1 not running** — almost always means ngrok URL changed on restart. Check current URL: `curl -s http://localhost:4040/api/tunnels` then update Retell AI agent's post-call webhook URL in the Retell dashboard to the new ngrok URL.

---

## Phase 7 — Implemented (2026-04-04)

All Uber-parity tracking improvements from `plan.md` — confined to `driver/active.html` and `index.html` only, no backend changes.

### 7.1 Animation rubber-band fix
- **Both files** — `ANIM_MS` 1800→900; animation always completes before next GPS fix (~1s interval); eliminates marker snap-backward effect

### 7.2 Uber-style camera follow (driver view)
- **`driver/active.html`** — camera follow moved inside RAF `step()` loop with `animate:false, noMoveStart:true`; eliminates screen shake from competing Leaflet animations
- Speed-proportional lead: `leadM = clamp(speed_kmh * 0.75, 10, 60)` — 10m stopped → 60m at 80 km/h; zoom 17 moving / 15 stopped >30s
- `currentSpeedKmh` global updated in `updateSpeedHud()`, consumed by camera lead formula in RAF loop

### 7.3 Deviation-triggered auto-reroute (driver view)
- **`driver/active.html`** — `isOffRoute(lat, lng)` computes distance to nearest polyline point via `nearestRouteIdx()`; triggers `drawRoute()` immediately when >50m off-route (bypasses 5s throttle)

### 7.4 Turn-by-turn navigation bar (driver view)
- **`driver/active.html`** — blue fixed bar below ETA badge (`#turn-bar`); `steps=true` added to OSRM URL; `navSteps[]` global stores parsed steps (lat/lng/type/modifier/name/distanceM); `updateTurnBar()` finds nearest unpasssed step (>5m), shows icon + street name + distance countdown; called on every GPS fix + after each reroute

### 7.5 Customer ETA recalc frequency
- **`index.html`** — ETA timer 60s→10s; `routeFetchedLat/Lng` reset each tick to force OSRM re-fetch
