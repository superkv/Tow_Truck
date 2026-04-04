# RoadReady — System Documentation

> AI-powered tow truck dispatch: customer calls in → Retell AI collects info → nearest driver found → driver accepts → live Uber-like tracking for both sides.
>
> **Last updated:** 2026-04-04 (driver map UX + GPS smoothness overhaul)

---

## Table of Contents

1. [How It Works](#1-how-it-works)
2. [Technology Stack](#2-technology-stack)
3. [Architecture](#3-architecture)
4. [Full Dispatch Flow](#4-full-dispatch-flow)
5. [Database Schema](#5-database-schema)
6. [API Reference](#6-api-reference)
7. [Driver PWA](#7-driver-pwa)
8. [Admin Portal](#8-admin-portal)
9. [Environment Variables](#9-environment-variables)
10. [Credentials](#10-credentials)
11. [Deploy](#11-deploy)
12. [Gotchas & Troubleshooting](#12-gotchas--troubleshooting)

---

## 1. How It Works

```
Customer calls
      │
      ▼
Retell AI (voice) — collects name, phone, issue type, urgency
      │
      ├─ SMS → customer: locate link (/locate?token=call_id)
      │         Customer opens link → shares GPS → saved to DB
      │
      └─ Post-call webhook → n8n WF1 → POST /api/dispatch (Vercel)
                                              │
                              PostGIS finds top 3 nearest available drivers
                              (filtered by vehicle type, last GPS < 10 min)
                                              │
                              OSRM calculates real road ETA for each
                                              │
                              Composite score: (1/distance_km) × acceptance_rate
                                              │
                              Top 3 offered simultaneously via SMS + push
                                              │
                              First to accept wins (atomic row lock)
                              Others released back to available
                                              │
                              Customer gets SMS with tracking link (/track?token=...)
                                              │
                              Both sides see live map — driver moves, customer pin fixed
                                              │
                              Driver taps "I've Arrived" → job complete
                              Customer gets SMS with /rate link → submits 1–5 star rating
```

---

## 2. Technology Stack

| Layer | Tool | Purpose |
|-------|------|---------|
| Voice AI | Retell AI | Inbound call handling, info collection, post-call webhook |
| SMS | Twilio (`+19166808192`) | Driver offers, customer tracking link, rating link, alerts |
| Automation | n8n (self-hosted, ngrok tunnel) | Thin forwarder: Retell webhook → `/api/dispatch` |
| Hosting | Vercel (Hobby) | All API functions + static HTML pages |
| Primary DB | Neon PostgreSQL + PostGIS | Jobs, drivers, GPS state, locations, events |
| Cache | Upstash Redis | Real-time GPS (120s TTL), OTP codes, rate limiting, refresh tokens |
| Real-time | Pusher Channels (`ap2`) | WebSocket GPS push — driver marker moves instantly on both screens |
| Maps | Leaflet + OpenStreetMap | Free tile maps, no API key |
| Routing | OSRM (public API) | Road-based ETA + route polyline; Haversine fallback |
| Push notifications | Web Push (VAPID) | Job offer alert to driver PWA |
| Auth | JWT (jsonwebtoken) | 2h access token + 7d refresh token; stored in localStorage |
| Legacy sync | Google Sheets | Write-behind job/driver log (non-blocking, fire-and-forget) |

---

## 3. Architecture

### System Layers

```
┌─────────────────────────────────────────────────────────────┐
│  CUSTOMER                    DRIVER PWA                      │
│  locate.html                 /driver/home                    │
│  track?token=X               /driver/job, active, history    │
│  rate?token=X                                                │
└──────────────┬───────────────────────┬──────────────────────┘
               │                       │
               ▼                       ▼
┌─────────────────────────────────────────────────────────────┐
│  VERCEL FUNCTIONS (12 total — Hobby plan limit)              │
│                                                              │
│  /api/dispatch      → finds drivers, sends offers           │
│  /api/gps           → GPS hub (locate/update/read/status)   │
│  /api/auth          → OTP login + JWT refresh               │
│  /api/driver-login  → PIN login                             │
│  /api/driver-accept → atomic accept/decline                 │
│  /api/job-complete  → marks job done, sends rating SMS      │
│  /api/stream        → SSE (driver job stream + customer)    │
│  /api/driver-job    → job polling + history                 │
│  /api/driver-push   → Web Push sender                       │
│  /api/driver-subscribe → VAPID key + save subscription      │
│  /api/admin         → all admin operations                  │
│  /api/cron/re-dispatch → stale job re-offer + reminders     │
└───────────────┬─────────────────────────┬───────────────────┘
                │                         │
      ┌─────────▼──────┐       ┌──────────▼─────────┐
      │  Neon PostgreSQL│       │  Upstash Redis      │
      │  (persistent)   │       │  (ephemeral cache)  │
      │  jobs           │       │  driver GPS (120s)  │
      │  drivers        │       │  OTP codes (5min)   │
      │  driver_locations│      │  refresh tokens (7d)│
      │  job_gps_state  │       │  rate limit keys    │
      │  job_events     │       │  health check ticks │
      │  companies      │       └────────────────────┘
      │  failed_dispatches│
      └─────────────────┘
                │
      ┌─────────▼──────────┐
      │  Pusher Channels   │
      │  admin-drivers     │  ← driver GPS status updates
      │  job-{token}       │  ← per-job GPS updates (customer tracking)
      └────────────────────┘
```

### Real-time GPS Data Flow

```
Driver moves → watchPosition fires
      │
      ▼
POST /api/gps { type: 'update', token, lat, lng }
      ├── Redis SET driver:{phone} {lat,lng} EX 120   (instant reads)
      ├── UPSERT driver_locations (PostGIS geom updated)
      ├── UPDATE job_gps_state.driver_lat/lng
      └── Pusher trigger: job-{token}/gps-update      (instant WS push)

Customer tracking page receives Pusher event → marker moves instantly
(SSE EventSource also polls every 1s as fallback)
```

### Multi-tenancy

Every company has an isolated data scope. JWT embeds `company_id` for company admins; all DB queries filter by it. Super-admin (phone in `ADMIN_PHONES`) bypasses all filters and sees everything.

```
companies table
    │
    ├── drivers (company_id FK)
    ├── jobs (company_id FK)
    └── max_drivers limit enforced on addDriver
```

---

## 4. Full Dispatch Flow

### Step 1 — Customer GPS capture
- Retell AI sends SMS: `https://tracking-app-jade-nine.vercel.app/locate?token=CALL_ID`
- Customer taps → browser requests GPS → `POST /api/gps { type:'locate', token, lat, lng }`
- Saved to `locate_sessions` (PostgreSQL)

### Step 2 — Call ends → dispatch
- Retell fires post-call webhook → n8n WF1 → `POST /api/dispatch` (Bearer `INTERNAL_API_KEY`)
- Body: `{ job_token, call_id, customer_name, customer_phone, issue_type, urgency, customer_lat, customer_lng, vehicle_required }`

### Step 3 — Driver selection (dispatch.js)
```sql
SELECT driver_id, driver_name, lat, lng, acceptance_rate,
       ST_Distance(geom, customer_point) AS distance_meters
FROM driver_locations dl
JOIN drivers d ON d.phone_number = dl.driver_id
WHERE d.status = 'available'
  AND dl.updated_at > NOW() - INTERVAL '10 minutes'
  AND COALESCE(d.vehicle_type, 'standard') = :vehicle_required
  AND d.company_id = :company_id
ORDER BY geom <-> customer_point
LIMIT 10
```
- OSRM ETA calculated for each
- Sorted by composite score: `(1 / distance_km) × acceptance_rate`
- Top 3 offered simultaneously

### Step 4 — Offer sent
- All 3 drivers: status → `dispatched`
- SMS sent to each with accept/decline links
- Web Push sent to each
- `jobs.status` → `offered`, `jobs.offered_drivers` = array of 3 phones

### Step 5 — Driver accepts (driver-accept.js)
```sql
SELECT * FROM jobs WHERE job_token = :token FOR UPDATE  -- atomic lock
```
- First accept wins → `jobs.status = 'accepted'`, `jobs.driver_phone` set
- Other drivers: status → `available` (released)
- EMA acceptance_rate update: accept → `rate * 0.9 + 0.1`, decline → `rate * 0.9`
- SMS to customer: "Driver on the way! Track: /track?token=..."

### Step 6 — Live tracking
- Driver: `watchPosition` → `POST /api/gps { type:'update' }` → Redis + PostGIS + Pusher
- Customer: `index.html` subscribes to Pusher `job-{token}` channel + SSE fallback
- Map: Leaflet markers, OSRM route polyline, ETA countdown

### Step 7 — Job complete
- Driver taps "I've Arrived" → `POST /api/job-complete`
- State machine: `en_route → completed` (or `accepted → completed`)
- SMS to customer with `/rate?token=<job_token>` rating link
- Driver status → `available`

### Step 8 — Rating
- Customer opens `/rate?token=...` → taps stars → `POST /api/admin?type=rate-job`
- `jobs.driver_rating` updated
- `drivers.avg_rating = (avg * count + rating) / (count + 1)`, `rating_count++`

### Re-dispatch (cron)
- If no driver accepts within 2 min → cron re-offers next 3 drivers (excludes already-offered)
- Max 3 attempts → `status = 'failed'` → logged to `failed_dispatches`
- Cron also: health check every 5th run, subscription renewal reminders for expiring companies

---

## 5. Database Schema

### `drivers`
| Column | Type | Notes |
|--------|------|-------|
| phone_number | TEXT PK | Used as driver_id throughout |
| driver_name | TEXT | |
| pin | TEXT | 4-digit PIN for login |
| status | TEXT | available / dispatched / on_job / offline |
| vehicle_type | TEXT | standard / flatbed / heavy / motorcycle |
| acceptance_rate | FLOAT | EMA, default 1.0 |
| avg_rating | FLOAT | EMA star rating, default 5.0 |
| rating_count | INT | number of ratings received |
| last_gps_at | TIMESTAMPTZ | last GPS update time |
| company_id | INT FK | references companies.id |
| is_company_admin | BOOLEAN | can access admin portal |

### `jobs`
| Column | Type | Notes |
|--------|------|-------|
| job_token | TEXT PK | UUID generated by caller |
| call_id | TEXT | Retell call ID |
| customer_name/phone | TEXT | from Retell |
| customer_lat/lng | FLOAT | from locate.html |
| issue_type | TEXT | flat tire, tow, etc. |
| urgency | INT | 1–5 |
| vehicle_required | TEXT | matches driver.vehicle_type |
| status | TEXT | pending→offered→accepted→en_route→completed/failed/cancelled |
| driver_phone/name | TEXT | assigned primary driver |
| eta_minutes | INT | OSRM ETA at dispatch time |
| offered_drivers | TEXT[] | all phones offered this job |
| dispatch_attempts | INT | re-dispatch counter |
| driver_rating | INT | 1–5 star rating from customer |
| company_id | INT FK | |
| created_at / updated_at | TIMESTAMPTZ | |

### `driver_locations`
| Column | Type | Notes |
|--------|------|-------|
| driver_id | TEXT PK | phone number |
| lat / lng | FLOAT | |
| geom | GEOMETRY | PostGIS point (SRID 4326) — used for `<->` nearest-neighbor queries |
| updated_at | TIMESTAMPTZ | stale if > 10 min old |

### `companies`
| Column | Type | Notes |
|--------|------|-------|
| id | SERIAL PK | |
| company_name | TEXT | |
| phone | TEXT UNIQUE | admin phone, used for onboard + login |
| plan | TEXT | starter / pro |
| max_drivers | INT | enforced on addDriver |
| peak_mode | BOOLEAN | shows wait-time warning to customers |
| peak_message | TEXT | custom warning message |
| subscription_expires_at | TIMESTAMPTZ | 402 returned on login if past |
| reminder_sent_at | TIMESTAMPTZ | dedup for 7-day reminder SMS |

### `job_gps_state`
Real-time job state used by tracking pages. Mirrors key fields from `jobs` + live driver GPS.

### `job_events`
Append-only audit log: `{ job_token, event_type, actor, metadata, created_at }`. Used in admin job drawer timeline.

### `failed_dispatches`
Logged when no driver accepts after all attempts: `{ call_id, customer_name, customer_phone, issue_type, reason, resolved }`.

---

## 6. API Reference

All endpoints are Vercel serverless functions under `/api/`.

### Auth
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/auth` | None | `type:request_otp` → send SMS code; `type:verify_otp` → issue JWT; `type:refresh` → new access token. Returns 402 if company subscription expired. |
| POST | `/api/driver-login` | None | Phone + PIN → JWT + refresh token |

### GPS
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/gps` | JWT (update/status) or None (locate) | `type:locate` — save customer GPS; `type:update` — driver pushes GPS; `type:read` — customer polls job state; `type:status` — driver sets available/offline |

### Dispatch
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/dispatch` | `INTERNAL_API_KEY` | Full dispatch: PostGIS find → OSRM ETA → offer top 3 → SMS + push |
| GET | `/api/driver-accept` | None (token-secured) | `action=accept\|decline` — atomic accept with row lock |
| POST | `/api/job-complete` | JWT | Mark job complete via state machine; sends rating SMS |

### Driver PWA
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET/POST | `/api/driver-job` | JWT | GET: poll active job; `?type=history`: past jobs |
| GET/POST | `/api/driver-subscribe` | JWT | GET: VAPID public key; POST: save push subscription |
| POST | `/api/driver-push` | `INTERNAL_API_KEY` | Send Web Push to driver |
| GET | `/api/stream` | JWT (via `?auth=`) | SSE: `type=jobs` (driver home) or `type=track` (customer tracking) |

### Admin
All require admin JWT except public endpoints noted.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `?type=stats` | Dashboard counters + `peak_mode` for company admins |
| GET | `?type=drivers` | List drivers |
| GET | `?type=jobs` | List jobs with filters |
| GET | `?type=failed` | Failed dispatches |
| GET | `?type=live-map` | SSE driver positions (1s poll, 8s TTL) |
| GET | `?type=analytics` | 30d summary, leaderboard, jobs/day |
| GET | `?type=pusher-config` | **Public** — returns Pusher key + cluster |
| GET | `?type=peak-status` | **Public** — returns peak_mode for customer pages |
| POST | `?type=drivers` | Add driver |
| PUT | `?type=drivers&phone=X` | Update driver (name/pin/vehicle_type) |
| DELETE | `?type=drivers&phone=X` | Delete driver |
| POST | `?type=cancel-job` | Cancel job (admin/company admin) |
| POST | `?type=rate-job` | **Public** (token-secured) — submit star rating |
| PUT | `?type=peak-toggle` | Toggle peak mode for company |
| POST | `?type=onboard` | **Public** — self-serve company signup |

### Cron
| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/cron/re-dispatch` | `CRON_SECRET` | Re-offer stale jobs; health check every 5th run; subscription reminders |

---

## 7. Driver PWA

### Login (`/driver`)
- Two methods: PIN (phone + 4-digit PIN) or OTP (SMS code)
- Returns: `rr_token` (2h JWT) + `rr_refresh_token` (7d) → stored in localStorage

### Home (`/driver/home`)
- Toggle "Go Available" → starts `watchPosition`, pushes GPS every ~1s
- SSE stream (`/api/stream?type=jobs`) — new job triggers auto-redirect to `/driver/job`
- `authedFetch()` wrapper: auto-refreshes expired tokens, logs out if refresh fails

### Job offer (`/driver/job`)
- 30-second countdown timer
- Shows: customer name, service type, ETA, urgency badge, customer location on map
- Accept → `GET /api/driver-response?token=X&action=accept` → redirects to `/driver/active`
- Decline → released, redirects to home
- Offline: caches params to localStorage; shows red offline banner

### Active job (`/driver/active`)
- Live map: driver truck marker (from `watchPosition`) + customer pin
- OSRM route polyline + ETA badge, throttled to every 5s
- GPS pushes to `/api/gps?type=update` → Redis + PostGIS + Pusher
- Offline: restores from `localStorage.rr_active_job_{token}`; red banner; clears cache on complete
- "I've Arrived" → confirm modal → `POST /api/job-complete`

### History (`/driver/history`)
- Lists past completed jobs with date + issue type

### Service Worker (v3)
- Cache: `roadready-v3` — old versions auto-deleted on activate
- Network-first for all pages; API calls always bypass cache
- Handles push events → shows notification → tap opens correct page

---

## 8. Admin Portal

### Login (`/admin`)
- OTP only — phone must be in `ADMIN_PHONES` env var
- 402 response → shows "Subscription Expired" card with support link

### Dashboard (`/admin/dashboard`)
- Live stats: active jobs, available drivers, avg ETA, failed today
- Live map: driver dots colored by status (green=available, blue=on_job, grey=offline)
- SSE + Pusher: SSE refreshes full list every 1s; Pusher updates individual markers instantly
- **Peak mode banner**: company admins see toggle button — turns on/off customer wait warning

### Drivers (`/admin/drivers`)
- Table: name, phone, status, vehicle type, push enabled, last GPS
- Add/edit: name, phone, PIN, vehicle type dropdown
- Delete with confirmation

### Jobs (`/admin/jobs`)
- Filterable list (status, search)
- Click row → side drawer: full job details + event timeline + Cancel button (for active jobs)

### Failed Dispatches (`/admin/failed`)
- List of jobs where no driver was found
- Re-dispatch button, Resolve button, manual cron trigger

### Analytics (`/admin/analytics`)
- 30-day summary cards: total jobs, completed, failed, avg ETA
- Driver leaderboard: jobs, completion rate, avg job time, ⭐ avg rating
- Jobs-per-day bar chart table

### Onboarding (`/admin/onboard`)
- Public self-serve signup: company name + phone
- Creates company (30-day trial, 3 driver limit) + admin driver record
- Sends welcome SMS via Twilio

---

## 9. Environment Variables

Set in Vercel → Project Settings → Environment Variables (Production).

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | Neon PostgreSQL connection string |
| `KV_REST_API_URL` | Yes | Upstash Redis REST URL |
| `KV_REST_API_TOKEN` | Yes | Upstash Redis token |
| `JWT_SECRET` | Yes | Signs all JWTs — must be same across all functions |
| `INTERNAL_API_KEY` | Yes | Bearer key for dispatch, cron, driver-push |
| `CRON_SECRET` | Yes | Bearer key for cron endpoint |
| `TWILIO_ACCOUNT_SID` | Yes | Twilio SID |
| `TWILIO_AUTH_TOKEN` | Yes | Twilio auth token |
| `TWILIO_FROM_NUMBER` | Yes | `+19166808192` |
| `ADMIN_PHONES` | Yes | Comma-separated — these phones get `role:'admin'` in JWT |
| `ADMIN_PHONE` | Yes | Single phone for health alert SMS |
| `GPS_BACKEND` | Yes | Set to `postgres` — if missing, GPS proxies to ngrok (legacy) |
| `VAPID_PUBLIC_KEY` | Yes | Web Push VAPID public key |
| `VAPID_PRIVATE_KEY` | Yes | Web Push VAPID private key |
| `PUSHER_APP_ID` | Yes | `2134325` |
| `PUSHER_KEY` | Yes | `e7a1a4525ed11ce7965c` |
| `PUSHER_SECRET` | Yes | Pusher secret |
| `PUSHER_CLUSTER` | Yes | `ap2` |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Optional | Base64 encoded — enables Sheets write-behind |
| `N8N_GPS_WEBHOOK_URL` | Optional | ngrok URL — only needed if GPS_BACKEND is not `postgres` |
| `SENTRY_DSN` | Optional | Add to enable Sentry error tracking |

---

## 10. Credentials

### Vercel
- **Team:** `hamza-saleems-projects-8b77d2a1`
- **Project ID:** `prj_HLZoJXjT9K82bPXdww9NcsTtSOxK`
- **Deploy token:** `YOUR_VERCEL_TOKEN_HERE`

### Admin access
- **URL:** `https://tracking-app-jade-nine.vercel.app/admin`
- **Phone:** `+923359519916` (OTP login)

### Driver accounts
| Name | Phone | PIN |
|------|-------|-----|
| Shahis Anwar Khan | `+12097620044` | `786` |
| Saleem Akhtar | `+923110278856` | `8866` |

### External services
| Service | Detail |
|---------|--------|
| Retell AI agent | `agent_129d55baae04906784e9891750` |
| Twilio number | `+19166808192` |
| Pusher app | ID `2134325`, cluster `ap2` |
| Google Sheets | `1HjaDLu-cTK-I1npLv4kyAvzdnRbG-ggYIKJWCZ5WGCE` |

---

## 11. Deploy

### Production deploy
```bash
cd tracking-app
vercel deploy --prod --token="YOUR_VERCEL_TOKEN_HERE" --yes
```

### Pull env vars (local testing only)
```bash
vercel link --token="vcp_..." --scope hamza-saleems-projects-8b77d2a1 --project tracking-app --yes
vercel env pull .env.local --token="vcp_..." --yes
# DELETE immediately after use — contains DB password
rm .env.local
```

### Cron setup (every-minute re-dispatch)
Vercel Hobby only allows daily cron. For real-time re-dispatch:
1. Go to [cron-job.org](https://cron-job.org) (free)
2. Create job: `GET https://tracking-app-jade-nine.vercel.app/api/cron/re-dispatch`
3. Header: `Authorization: Bearer <CRON_SECRET>`
4. Schedule: every 1 minute

### Database migrations
Run once in Neon SQL editor (or via Node.js with DATABASE_URL):
```sql
-- Phase 4 (run if not already applied)
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS driver_rating INT CHECK (driver_rating BETWEEN 1 AND 5);
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS avg_rating    FLOAT DEFAULT 5.0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS rating_count  INT   DEFAULT 0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_type  TEXT DEFAULT 'standard';
ALTER TABLE jobs    ADD COLUMN IF NOT EXISTS vehicle_required TEXT DEFAULT 'standard';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS peak_mode    BOOLEAN DEFAULT FALSE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS peak_message TEXT DEFAULT 'High demand — estimated wait +10 min';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days');
ALTER TABLE companies ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
```

---

## 12. Gotchas & Troubleshooting

| Problem | Cause | Fix |
|---------|-------|-----|
| All GPS calls proxy to ngrok | `GPS_BACKEND` env var missing | Set `GPS_BACKEND=postgres` in Vercel |
| Drivers show offline / GPS not updating | Old cached service worker | Ask driver to hard-refresh (hold reload on mobile). SW is now v3. |
| `no_drivers_available` on dispatch | `driver_locations.updated_at > 10 min` | Driver needs to go Available on PWA. Force-update for testing: `UPDATE driver_locations SET updated_at = NOW() WHERE driver_id = '...'` |
| Admin dashboard shows 0 available drivers | `GPS_BACKEND` not set OR `JWT_SECRET` mismatch | Check env vars. Verify: `SELECT status FROM drivers;` |
| Admin JWT 401 after deploy | Old token missing `role:'admin'` field | Re-login at `/admin` |
| Admin SSE disconnects every ~8s | Normal — Vercel function 8s timeout | EventSource auto-reconnects. Pusher fills the gap instantly. |
| All drivers logged out | Redis cleared | Refresh tokens stored as `refresh:<token_id>` in Redis — cleared on flush |
| Dispatch finds wrong vehicle | Driver `vehicle_type` is NULL | Set via Admin → Drivers → Edit → Vehicle Type |
| Peak toggle missing on dashboard | JWT has no `company_id` | Only company admins see toggle; super-admin has no company |
| 402 on admin login | `subscription_expires_at` is past | Upgrade company plan in DB: `UPDATE companies SET subscription_expires_at = NOW() + INTERVAL '30 days' WHERE id = X` |
| Pusher key has trailing `\n` | Env var copied with newline | Edit `PUSHER_KEY` and `PUSHER_CLUSTER` in Vercel dashboard to remove whitespace |
| PostGIS nearest-driver query fails | Extension not enabled | Run: `CREATE EXTENSION IF NOT EXISTS postgis;` in Neon |
| `/api/dispatch` returns `job_token required` | n8n WF1 not passing job_token | WF1 must generate UUID and include `job_token` in POST body |
| ngrok URL changed | ngrok restarted | Update `N8N_GPS_WEBHOOK_URL` env var + `api/driver-response.js` proxy URL |
| n8n WF1 not running at all after call | Retell webhook pointing to old ngrok URL | Check current URL: `curl -s http://localhost:4040/api/tunnels` → update Retell agent's post-call webhook URL in Retell dashboard |
| Driver map shakes/jumps on GPS update | `panTo({animate:true})` called every 1s — competing Leaflet pan animations collide | Fixed: camera follow moved into RAF loop using `setView({animate:false, noMoveStart:true})` — no competing animations |
| Driver heading doesn't update when rotating in place | `calcBearing()` needs two different GPS points — useless when stationary | Fixed: `pos.coords.heading` (device compass) now read from `watchPosition` and used directly as `youHeading` |
| Driver icon rotates wrong / doubles | Both map `setBearing()` AND SVG `transform:rotate()` applied — they compound | Fixed: icon always points "up" in its own HTML space; map rotation alone handles heading-up display |
| Customer can't rotate map with finger | `touchRotate: true` missing from map init | Fixed: added to both `driver/active.html` and `index.html` map init options |
| leaflet-rotate not working on customer page | CDN script tag missing in `index.html` | Must add `<script src="https://cdn.jsdelivr.net/npm/leaflet-rotate@0.2.8/dist/leaflet-rotate-src.js">` before map init |
| GPS updates only every 2 seconds | Rate limit was `rateLimit('gps_rate:...', 1, 2)` in `api/gps.js` | Changed to `(1, 1)` — 1 per second. DB debounce also reduced: 1800ms → 900ms |


● Now I have everything I need. Here's the full easy explanation:                                                   
                                                                                                                    
  ---                                                                                                               
  How RoadReady Works — With a Real Example                                                                         
                                                                                                                    
  Scenario: Ahmed's car breaks down in Rawalpindi. He needs a tow truck.                                            
                                                                                                                    
  ---                                                                                                               
  Step 1 — Ahmed Calls                                                                                              
                                                                                                                    
  Ahmed dials your number. Retell AI (the voice robot) answers and asks:                                            
  - "What's your name?" → Ahmed                                                                                     
  - "What's the problem?" → Flat tire                                                                               
  - "How urgent?" → Very urgent                                                                                     
  - "Your phone number?" → +92XXXXXXX                                                                               
                                                                                                                    
  Retell also sends Ahmed an SMS:                                                                                   
  ▎ "Share your location: https://tracking-app-jade-nine.vercel.app/locate?token=abc123"                            
                                                                                                                    
  Ahmed taps it, browser asks for GPS permission → his location is saved to the database.
                                                                                                                    
  ---
  Step 2 — Call Ends → n8n WF1 Kicks In                                                                             
                                                                                                                    
  When Ahmed hangs up, Retell fires a post-call webhook to your n8n (WF1).
                                                                                                                    
  WF1's only job: take Retell's data and forward it to your Vercel API.                                             
                                                                                                                    
  Retell webhook → n8n WF1 → POST /api/dispatch                                                                     
                               {
                                 job_token: "uuid-generated-by-WF1",                                                
                                 customer_name: "Ahmed",                                                            
                                 customer_phone: "+92XXX",                                                          
                                 issue_type: "flat_tire",                                                           
                                 customer_lat: 33.60,
                                 customer_lng: 73.05,                                                               
                                 vehicle_required: "standard"
                               }                                                                                    
                  
  WF1 is just a thin forwarder — it does almost nothing except generate a UUID (job_token) and add the              
  INTERNAL_API_KEY header. That's it.
                                                                                                                    
  ---             
  Step 3 — System Finds the Nearest Driver
                                          
  /api/dispatch runs a PostGIS query to find the 3 closest available drivers:
                                                                                                                    
  Shahis — 1.2 km away, acceptance rate 95% → Score: HIGH ✅                                                        
  Saleem — 3.8 km away, acceptance rate 80% → Score: MED  ✅                                                        
  Ali    — 5.1 km away, acceptance rate 60% → Score: LOW  ✅                                                        
                                                                                                                    
  All 3 get an SMS + phone notification simultaneously:                                                             
  ▎ "New job: Flat tire — Ahmed. Accept: /accept?token=abc123&driver=shahis"                                        
                                                                                                                    
  ---             
  Step 4 — Shahis Accepts First                                                                                     
                               
  Shahis taps Accept. The system does an atomic lock (only one can win):
                                                                                                                    
  - Shahis → status: on_job                                                                                         
  - Saleem + Ali → released back to available                                                                       
  - Ahmed gets SMS: "Shahis is on the way! Track him: /track?token=abc123"                                          
                                                                                                                    
  ---                                                                                                               
  Step 5 — Live Tracking (Both Sides)                                                                               
                                                                                                                    
  Ahmed's phone opens index.html:
  - Red pin = his location (PICKUP)                                                                                 
  - Green truck = Shahis moving toward him                                                                          
  - ETA countdown: "8 min away"                                                                                     
                                                                                                                    
  Shahis's phone (driver PWA) opens driver/active.html:                                                             
  - Blue truck labeled "YOU" = his own position (camera follows him)                                                
  - Red pin labeled "PICKUP" = Ahmed's location ahead                                                               
  - Route line: blue dashed path to Ahmed                                                                           
  - Card shows: "En Route to Pickup — Distance: 1.2km — ETA: 8 min"                                                 
                                                                                                                    
  Every ~1 second, Shahis's phone sends GPS → Pusher → both maps update instantly.                                  
                                                                                                                    
  ---                                                                                                               
  Step 6 — Shahis Arrives                                                                                           
                                                                                                                    
  Shahis taps "Arrived at Customer" → POST /api/job-complete
                                                                                                                    
  - Job marked completed in DB                                                                                      
  - Admin dashboard instantly updates (Pusher job-completed event — no waiting)                                     
  - Ahmed gets SMS: "Rate your driver: /rate?token=abc123"                                                          
  - Ahmed taps 5 stars ⭐⭐⭐⭐⭐                                                                                   
                                                                                                                    
  ---                                                                                                               
  Your 3 n8n Workflows — Used or Not?                                                                               
                                                                                                                    
  ┌──────────┬───────────────────────────────────┬──────────────────────────────────────────────────────────────┐
  │ Workflow │       What it was built for       │                       Currently used?                        │   
  ├──────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────┤
  │ WF1      │ Receive Retell post-call webhook  │ ✅ YES — actively used. Critical.                            │   
  │          │ → forward to /api/dispatch        │                                                              │
  ├──────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────┤   
  │ WF2      │ Originally handled driver GPS /   │ ⚠️  REPLACED — driver-accept.js + gps.js on Vercel now do     │   
  │          │ acceptance via n8n                │ this directly                                                │   
  ├──────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────┤   
  │ WF3      │ Originally received driver GPS    │ ⚠️  REPLACED — GPS_BACKEND=postgres env var bypasses n8n      │
  │          │ and wrote to DB                   │ entirely; gps.js writes directly to Postgres + Redis         │   
  └──────────┴───────────────────────────────────┴──────────────────────────────────────────────────────────────┘
                                                                                                                    
  ---             
  Visual: Which Path Runs Today
                                                                                                                    
  CALL ENDS
      │                                                                                                             
      ▼                                                                                                             
  Retell webhook
      │                                                                                                             
      ▼           
  n8n WF1  ← ONLY THIS ONE IS NEEDED
      │                                                                                                             
      ▼
  POST /api/dispatch (Vercel)                                                                                       
      │           
      ▼
  Everything else runs DIRECTLY on Vercel
  (no WF2, no WF3 involved anymore)
                                                                                                                    
  ---
  In Plain English                                                                                                  
                  
  - WF1 = the doorbell. Retell rings it, WF1 opens the door to Vercel. Keep it.
  - WF2 = used to manually handle driver responses in n8n. Now Vercel handles it atomically and faster. Not needed. 
  - WF3 = used to receive GPS from drivers and store it. Now the driver PWA sends GPS directly to Vercel (/api/gps  
  with GPS_BACKEND=postgres). Not needed.                                                                           
                                                                                                                    
  ▎ The key env var is GPS_BACKEND=postgres in Vercel. If you ever remove that var, Vercel will try to forward GPS  
  calls to your ngrok (WF3) again — which is the old fallback mode.

---

## Driver Map UX Overhaul (2026-04-04)

### Changes made

#### 1. Uber-style navigation arrow icon (`driver/active.html`)
- Replaced the blue truck-in-circle marker with a **white circle + dark blue navigation arrow** (like Uber's driver dot)
- Icon always points "up" in its own HTML space — map rotation handles heading-up, not the icon
- CSS class: `.nav-arrow-circle` + `.nav-arrow-svg`
- Icon is created once on first GPS fix (`makeYouIcon()`) and never recreated — avoids flicker

#### 2. Heading-up map — fixed double-rotation bug
- Map rotates via `map.setBearing(youHeading)` from the `leaflet-rotate` plugin
- **Bug removed:** previously both `map.setBearing()` AND `svg.style.transform = rotate(Xdeg)` were applied — they compounded and the icon appeared to point in the wrong direction
- Now: only `map.setBearing()` is called; SVG has no rotation
- Route-based bearing (from OSRM polyline road direction) updates `youHeading` in the RAF loop; GPS-based bearing updates it from `calcBearing()` on position change

#### 3. Device compass heading
- `pos.coords.heading` from `watchPosition` now read on every GPS fix
- Pattern: `if (deviceHeading != null && !isNaN(deviceHeading)) youHeading = deviceHeading`
- This means the map rotates correctly even when the driver is **stationary but turning** (e.g., waiting at a light and rotating the phone)
- `calcBearing()` is still used as fallback when device heading is null (e.g., desktop browsers)

#### 4. Map shake fix — camera follow moved into RAF loop
- **Root cause of shake:** `map.panTo([camLat, camLng], {animate:true, duration:1.8})` was called on every GPS update (every 1s). This starts a 1.8s Leaflet pan animation. When the next GPS update fires 1s later, a second panTo starts while the first is mid-flight — Leaflet snaps back to the interrupted position then starts over → visible shake.
- **Fix:** Removed all `panTo` calls from `updateDriverMarker()`. Camera follow is now driven inside the `animateMarkerTo()` RAF loop at 60fps:
  ```javascript
  map.setView([followLat, followLng], map.getZoom(), { animate: false, noMoveStart: true });
  ```
  Instant `setView` at 60fps = smooth (GPU-accelerated CSS transform); no competing animations possible.
- Lead-ahead offset: camera centers 22m ahead of driver in heading direction (`0.00022 * cos/sin(bearing)`)

#### 5. Touch-to-rotate map (both sides)
- Added `touchRotate: true` to both `driver/active.html` and `index.html` map init
- Enables **two-finger pinch-rotate gesture** on mobile — exactly like Google Maps
- Driver map: auto-rotates to heading when moving; user can override with touch
- Customer map: free-rotate only (no auto-bearing on customer side)
- `leaflet-rotate` CDN script added to `index.html` (was already in `driver/active.html`)

#### 6. GPS rate — 1 update per second
- **`api/gps.js` type=`update`:**
  - Rate limit: `(1, 2)` → `(1, 1)` — 1 request allowed per 1-second window (was 2s)
  - DB debounce: 1800ms → 900ms
- Driver PWA (`watchPosition`) already fires ~1/s; now the server accepts all of them instead of dropping every other one

### Files changed
| File | What changed |
|------|-------------|
| `driver/active.html` | Nav arrow icon; `touchRotate:true`; device heading; camera follow in RAF; removed panTo; bearing from RAF not updateDriverMarker |
| `index.html` | leaflet-rotate CDN added; `rotate:true, touchRotate:true` in map init |
| `api/gps.js` | Rate limit 1/1s; DB debounce 900ms |
