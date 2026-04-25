# Tow Truck Dispatch Helper

**Your AI Dispatcher. Always On. Never Tired.**

An end-to-end AI-powered tow truck dispatch and real-time tracking platform. Customers call in, an AI answers 24/7, a driver is dispatched within seconds, and the customer tracks their driver live — just like Uber.

![Banner](https://raw.githubusercontent.com/hamzasaleem22/Tow_Truck/main/docs/images/banner.jpg)

---

## How It Works

![Flow Diagram](https://raw.githubusercontent.com/hamzasaleem22/Tow_Truck/main/docs/images/flow-diagram.jpg)

### Step-by-Step Flow

**1. Customer Is Stranded**
A driver breaks down anywhere — highway, rain, night. They call the tow company's number.

**2. AI Answers the Call (24/7)**
An AI voice agent (powered by n8n + Twilio) picks up instantly. It collects:
- Customer name
- Phone number
- Vehicle situation and issue (flat tire, engine failure, etc.)
- Urgency level

No hold music. No missed calls. No lost jobs.

**3. AI Dispatches the Nearest Driver**
The platform automatically finds the closest available driver using GPS-based proximity search with an expanding radius. Up to 3 drivers are offered the job simultaneously. The first to accept gets it. If no one accepts within the offer TTL, the job is automatically re-dispatched.

**4. Customer Shares Location**
The customer receives an SMS with a link to share their live GPS location — one tap, no app install needed.

**5. Real-Time Tracking**
Both the customer and admin can watch the driver move on a live map — just like Uber's customer pin. ETA is calculated using OSRM routing.

**6. Driver Arrives — Job Done**
The driver completes the job through their mobile web app. The customer is prompted to rate the driver. Earnings and job logs are synced automatically to Google Sheets.

---

## Architecture

```
Customer Call
    │
    ▼
n8n Workflow (AI Voice Agent via Twilio)
    │  Collects: name, phone, issue, location
    ▼
POST /api/dispatch
    │  Finds nearest available drivers by GPS radius
    │  Sends push notifications + SMS offers to drivers
    ▼
Driver Mobile App (PWA)
    │  Driver accepts/declines job
    │  GPS updates sent to /api/gps every 5s
    ▼
Customer Tracking Page
    │  Live map via Pusher real-time channel
    │  ETA from OSRM routing engine
    ▼
Job Completion
    │  Driver marks job complete
    │  Customer rates driver
    │  Data synced to Google Sheets
    ▼
Admin Dashboard
    │  Live map of all active drivers
    │  Job history, analytics, driver management
    └─ Company onboarding + subscription management
```

---

## Features

### For Customers
- No app install needed — pure web, SMS-based
- Real-time driver location tracking
- ETA countdown
- Job cancellation (while pending)
- Driver rating after completion

### For Drivers
- Progressive Web App (PWA) — installs on phone like a native app
- Push notifications for new job offers
- Accept/decline with one tap
- Turn-by-turn job status updates
- Job history and earnings view

### For Admins
- Live map of all drivers and active jobs
- Full job history with filters
- Driver onboarding and management
- Analytics dashboard
- Failed dispatch review queue
- Google Sheets sync for reporting

### Platform
- AI voice agent answers calls 24/7 (n8n + Twilio)
- Automatic re-dispatch if no driver responds
- Multi-company / multi-tenant support
- Subscription management per company
- Rate limiting and fraud protection

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla HTML/CSS/JS, PWA (Service Worker) |
| Backend | Vercel Serverless Functions (Node.js) |
| Database | Neon Postgres (serverless) |
| Real-time | Pusher Channels |
| Cache | Upstash Redis |
| Routing | OSRM (Open Source Routing Machine) |
| SMS | Twilio |
| Automation | n8n (self-hosted) |
| Reporting | Google Sheets API |
| Monitoring | Sentry |
| Deployment | Vercel |

---

## n8n Workflows

Three automated workflows handle the voice-to-dispatch pipeline:

| Workflow | Purpose |
|---|---|
| `WF1_Tow_Dispatch_Call_End` | Handles inbound call end, extracts job details, triggers dispatch |
| `WF2_Driver_Response_Handler` | Processes driver accept/decline responses via SMS |
| `WF3_GPS_Live_Tracker` | Manages live GPS state and customer tracking updates |

---

## API Endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/dispatch` | POST | Create and dispatch a new job |
| `/api/driver-accept` | POST | Driver accepts or declines a job offer |
| `/api/driver-login` | POST | Driver authentication (PIN-based) |
| `/api/driver-job` | GET | Get current active job for a driver |
| `/api/gps` | POST | Update driver GPS location |
| `/api/job-complete` | POST | Mark a job as complete |
| `/api/stream` | GET | SSE stream for customer tracking page |
| `/api/auth` | POST | Customer OTP auth |
| `/api/admin` | GET/POST | Admin dashboard operations |
| `/api/driver-push` | POST | Register driver push notification subscription |
| `/api/driver-subscribe` | POST | Update driver push subscription |
| `/api/cron/re-dispatch` | GET | Cron — re-dispatch expired offers, send weekly reports |

---

## Deployment

The app is deployed on **Vercel**. Environment variables required:

```
DATABASE_URL          # Neon Postgres connection string
REDIS_URL             # Upstash Redis URL
PUSHER_APP_ID         # Pusher credentials
PUSHER_KEY
PUSHER_SECRET
PUSHER_CLUSTER
TWILIO_ACCOUNT_SID    # Twilio credentials
TWILIO_AUTH_TOKEN
TWILIO_PHONE_NUMBER
OSRM_URL              # OSRM routing server
JWT_SECRET            # JWT signing secret
INTERNAL_API_KEY      # Internal API auth key (n8n → API)
GOOGLE_SERVICE_ACCOUNT_JSON  # Google Sheets service account
SENTRY_DSN            # Sentry error tracking
```

---

## Trusted Across USA | UK | Dubai | Europe

> "Your AI Dispatcher. Always On. Never Tired."
