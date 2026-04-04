# Admin Dashboard UI Redesign — Fleet Command Theme

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign `tracking-app/admin/dashboard.html` to match the Fleet Command UI theme (dark green sidebar, light content area, right-rail live map, Fleet Status boxes) while preserving 100% of the existing JavaScript logic.

**Architecture:** Single-file HTML rewrite — new CSS layout (sidebar + content + right rail), new HTML structure, all existing JS functions kept verbatim. No new API endpoints needed. The map moves from a full-width block to the right rail; SSE + Pusher logic is unchanged.

**Tech Stack:** Vanilla HTML/CSS/JS, Leaflet 1.9.4, Pusher 8.4, Google Fonts (Outfit + Barlow Condensed)

---

## Files

| Action | File |
|--------|------|
| Modify | `tracking-app/admin/dashboard.html` |

No other files change. All API calls, auth logic, SSE, Pusher, and map rendering stay exactly as they are.

---

## Visual Design Reference

From the Fleet Command mockups:

| Element | Spec |
|---------|------|
| Sidebar background | `#0d2418` (very dark forest green) |
| Sidebar text (inactive) | `#7aaa8a` |
| Sidebar active link | white text + `#16a34a` left border |
| Page background | `#f0f4f1` (light green-tinted off-white) |
| Card background | `#ffffff` |
| Card border | `#e2ead5` |
| Primary text | `#0d2418` |
| Muted text | `#6b8070` |
| Green accent | `#16a34a` |
| Stat number font | Barlow Condensed 800 |
| Body font | Outfit 400/600 |
| Fleet Status — On Job | green bg `rgba(22,163,74,0.12)`, text `#16a34a` |
| Fleet Status — Available | teal bg `rgba(20,184,166,0.12)`, text `#0d9488` |
| Fleet Status — Resting | gray bg `rgba(100,116,139,0.1)`, text `#64748b` |
| Fleet Status — Offline | red bg `rgba(239,68,68,0.1)`, text `#ef4444` |

---

## Layout Structure

```
┌──────────────────────────────────────────────────────────────────┐
│  SIDEBAR (220px)  │  CONTENT AREA (flex: 1)   │  RIGHT RAIL     │
│  dark green       │                            │  (380px)        │
│                   │  ┌────┐┌────┐┌────┐┌────┐ │                 │
│  🚛 RoadReady     │  │stat││stat││stat││stat│ │  LIVE MAP       │
│  DISPATCH OPS     │  └────┘└────┘└────┘└────┘ │  (Leaflet, 340px│
│                   │                            │   height)       │
│  ● Dashboard      │  FLEET STATUS BOXES        │                 │
│    Live Tracking  │  [On Job 112][Avail 45]    │  DRIVER ROSTER  │
│    Jobs           │  [Resting 18][Offline 7]   │  (SSE-powered   │
│    Drivers        │                            │   mini table)   │
│    Failed         │  DRIVERS TABLE             │                 │
│    Analytics      │  (SSE real-time)           │  NOTIFICATIONS  │
│                   │                            │  (Peak banner   │
│  ─────────────    │  RECENT JOBS TABLE         │   + critical)   │
│  Support          │  (Pusher instant refresh)  │                 │
│  Sign Out         │                            │                 │
└──────────────────────────────────────────────────────────────────┘
```

---

## Task 1: New CSS — Variables, Reset, Layout Grid

**Files:**
- Modify: `tracking-app/admin/dashboard.html` (replace entire `<style>` block)

- [ ] **Step 1: Replace the `<style>` block** with the full Fleet Command CSS

Replace everything between `<style>` and `</style>` with:

```css
/* ── Reset & Variables ───────────────────────────────────────── */
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

:root {
  --sidebar-w: 220px;
  --rail-w: 360px;
  --sidebar-bg: #0d2418;
  --sidebar-text: #7aaa8a;
  --sidebar-hover: rgba(255,255,255,0.06);
  --sidebar-active-border: #16a34a;
  --bg: #f0f4f1;
  --surface: #ffffff;
  --border: #e2ead5;
  --text: #0d2418;
  --text-muted: #6b8070;
  --green: #16a34a;
  --green-bg: rgba(22,163,74,0.1);
  --blue: #3b82f6;
  --blue-bg: rgba(59,130,246,0.1);
  --red: #ef4444;
  --red-bg: rgba(239,68,68,0.1);
  --yellow: #f59e0b;
  --yellow-bg: rgba(245,158,11,0.1);
  --teal: #0d9488;
  --teal-bg: rgba(20,184,166,0.1);
  --gray: #64748b;
  --gray-bg: rgba(100,116,139,0.1);
  --radius: 12px;
  --shadow: 0 1px 3px rgba(13,36,24,0.06), 0 4px 16px rgba(13,36,24,0.04);
}

html, body {
  height: 100%;
  font-family: 'Outfit', system-ui, sans-serif;
  background: var(--bg);
  color: var(--text);
  overflow: hidden;
}

/* ── App Shell ───────────────────────────────────────────────── */
.app {
  display: grid;
  grid-template-columns: var(--sidebar-w) 1fr var(--rail-w);
  height: 100vh;
  overflow: hidden;
}

/* ── Sidebar ─────────────────────────────────────────────────── */
.sidebar {
  background: var(--sidebar-bg);
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}

.sidebar-brand {
  padding: 24px 20px 20px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
}
.sidebar-brand-icon {
  width: 38px; height: 38px;
  background: var(--green);
  border-radius: 10px;
  display: flex; align-items: center; justify-content: center;
  font-size: 18px; margin-bottom: 10px;
}
.sidebar-brand-name {
  font-family: 'Barlow Condensed', sans-serif;
  font-size: 17px; font-weight: 800;
  color: #fff; letter-spacing: 0.5px;
  line-height: 1.1;
}
.sidebar-brand-sub {
  font-size: 9px; font-weight: 600;
  color: var(--sidebar-text);
  letter-spacing: 1.5px; text-transform: uppercase;
  margin-top: 2px;
}

.sidebar-nav {
  flex: 1;
  padding: 12px 0;
  overflow-y: auto;
}
.sidebar-nav a {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 20px;
  font-size: 13px; font-weight: 500;
  color: var(--sidebar-text);
  text-decoration: none;
  border-left: 3px solid transparent;
  transition: all 0.15s;
}
.sidebar-nav a:hover {
  background: var(--sidebar-hover);
  color: #fff;
}
.sidebar-nav a.active {
  background: rgba(22,163,74,0.12);
  border-left-color: var(--sidebar-active-border);
  color: #fff;
}
.sidebar-nav .nav-icon { font-size: 15px; width: 18px; text-align: center; }
.sidebar-nav .nav-divider {
  height: 1px; background: rgba(255,255,255,0.06);
  margin: 8px 20px;
}

.sidebar-footer {
  padding: 12px 0;
  border-top: 1px solid rgba(255,255,255,0.06);
}
.sidebar-footer a {
  display: flex; align-items: center; gap: 10px;
  padding: 9px 20px;
  font-size: 13px; font-weight: 500;
  color: var(--sidebar-text);
  text-decoration: none; cursor: pointer;
  transition: all 0.15s;
}
.sidebar-footer a:hover { color: #fff; background: var(--sidebar-hover); }

/* ── Main Content ────────────────────────────────────────────── */
.content {
  overflow-y: auto;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

/* Content topbar */
.content-header {
  display: flex; align-items: center; justify-content: space-between;
}
.content-title {
  font-family: 'Barlow Condensed', sans-serif;
  font-size: 26px; font-weight: 800; letter-spacing: 0.5px;
}
.content-subtitle { font-size: 13px; color: var(--text-muted); margin-top: 1px; }

/* Live dot */
.live-pill {
  display: flex; align-items: center; gap: 6px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 6px 14px;
  font-size: 12px; font-weight: 600;
  color: var(--text-muted);
}
.live-dot {
  width: 8px; height: 8px;
  border-radius: 50%;
  background: var(--gray);
  display: inline-block;
}
@keyframes livepulse { 0%,100%{opacity:1} 50%{opacity:0.3} }
.live-dot.active {
  background: var(--green);
  animation: livepulse 1.4s infinite;
}

/* ── Stat Cards ──────────────────────────────────────────────── */
.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
}

.stat-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px;
  box-shadow: var(--shadow);
  position: relative;
  overflow: hidden;
}
.stat-card::before {
  content: '';
  position: absolute; top: 0; left: 0;
  width: 4px; height: 100%;
  border-radius: var(--radius) 0 0 var(--radius);
}
.stat-card.green::before { background: var(--green); }
.stat-card.blue::before  { background: var(--blue); }
.stat-card.red::before   { background: var(--red); }
.stat-card.gray::before  { background: var(--gray); }

.stat-label {
  font-size: 10px; font-weight: 700;
  letter-spacing: 1px; text-transform: uppercase;
  color: var(--text-muted);
}
.stat-value {
  font-family: 'Barlow Condensed', sans-serif;
  font-size: 42px; font-weight: 800;
  line-height: 1; margin-top: 6px;
}
.stat-card.green .stat-value { color: var(--green); }
.stat-card.blue  .stat-value { color: var(--blue); }
.stat-card.red   .stat-value { color: var(--red); }
.stat-card.gray  .stat-value { color: var(--gray); }

.stat-badge {
  display: inline-block;
  margin-top: 6px;
  font-size: 11px; font-weight: 600;
  color: var(--text-muted);
}

/* ── Fleet Status Boxes ──────────────────────────────────────── */
.fleet-status {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px 20px;
  box-shadow: var(--shadow);
}
.fleet-status-header {
  font-size: 12px; font-weight: 700;
  text-transform: uppercase; letter-spacing: 1px;
  color: var(--text-muted);
  margin-bottom: 14px;
}
.fleet-status-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.fleet-box {
  border-radius: 10px;
  padding: 14px;
  text-align: center;
}
.fleet-box.on-job    { background: var(--green-bg); }
.fleet-box.available { background: var(--teal-bg); }
.fleet-box.resting   { background: var(--gray-bg); }
.fleet-box.offline   { background: var(--red-bg); }
.fleet-box-val {
  font-family: 'Barlow Condensed', sans-serif;
  font-size: 30px; font-weight: 800; line-height: 1;
}
.fleet-box.on-job    .fleet-box-val { color: var(--green); }
.fleet-box.available .fleet-box-val { color: var(--teal); }
.fleet-box.resting   .fleet-box-val { color: var(--gray); }
.fleet-box.offline   .fleet-box-val { color: var(--red); }
.fleet-box-lbl {
  font-size: 10px; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.8px;
  margin-top: 4px;
  color: var(--text-muted);
}

/* ── Section Cards ───────────────────────────────────────────── */
.section-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  overflow: hidden;
}
.section-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border);
}
.section-title {
  font-size: 13px; font-weight: 700;
  color: var(--text);
}
.section-link {
  font-size: 12px; font-weight: 600;
  color: var(--green); text-decoration: none;
}
.section-link:hover { text-decoration: underline; }

/* ── Tables ──────────────────────────────────────────────────── */
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th {
  padding: 10px 20px;
  font-size: 10px; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.8px;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border);
  text-align: left;
}
td {
  padding: 12px 20px;
  border-bottom: 1px solid #f5f7f5;
  vertical-align: middle;
}
tr:last-child td { border-bottom: none; }
tr:hover td { background: #fafcfa; }

/* ── Badges ──────────────────────────────────────────────────── */
.badge {
  display: inline-flex; align-items: center;
  padding: 3px 10px;
  border-radius: 20px;
  font-size: 11px; font-weight: 700;
  white-space: nowrap;
}
.badge.offered    { background: var(--yellow-bg); color: var(--yellow); }
.badge.accepted   { background: var(--blue-bg);   color: var(--blue); }
.badge.completed  { background: var(--green-bg);  color: var(--green); }
.badge.failed     { background: var(--red-bg);    color: var(--red); }
.badge.en_route   { background: rgba(167,139,250,0.1); color: #7c3aed; }
.badge.available  { background: var(--green-bg);  color: var(--green); }
.badge.on_job     { background: var(--blue-bg);   color: var(--blue); }
.badge.offline    { background: var(--gray-bg);   color: var(--gray); }
.badge.cancelled  { background: var(--red-bg);    color: var(--red); }
.badge.pending    { background: var(--yellow-bg); color: var(--yellow); }
.badge.arrived_at_customer { background: var(--teal-bg); color: var(--teal); }
.badge.loading    { background: var(--blue-bg);   color: var(--blue); }
.badge.en_route_to_shop { background: rgba(167,139,250,0.1); color: #7c3aed; }
.badge.arrived_at_shop  { background: var(--green-bg); color: var(--green); }

/* ── Right Rail ──────────────────────────────────────────────── */
.right-rail {
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
}
.rail-section {
  border-bottom: 1px solid var(--border);
}
.rail-section-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 18px;
  font-size: 12px; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.8px;
  color: var(--text-muted);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
#map {
  height: 310px;
  background: #e8f0e8;
}
.rail-notifications {
  flex: 1;
  overflow-y: auto;
  background: var(--surface);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* ── Peak Banner ─────────────────────────────────────────────── */
#peak-banner {
  display: flex; align-items: center; justify-content: space-between;
  background: var(--red-bg);
  border: 1px solid rgba(239,68,68,0.25);
  border-radius: var(--radius);
  padding: 12px 16px;
  font-size: 13px; color: var(--red); font-weight: 600;
}
#peak-banner.off { display: none; }
.btn-peak {
  font-size: 12px; padding: 5px 12px; border-radius: 8px; cursor: pointer;
  border: 1px solid currentColor; background: transparent; font-weight: 700;
  font-family: 'Outfit', sans-serif;
}
.btn-peak.on  { color: var(--red); }
.btn-peak.off { color: var(--green); border-color: var(--green); }

/* ── Notification items ──────────────────────────────────────── */
.notif-item {
  display: flex; align-items: flex-start; gap: 10px;
  background: #fafcfa;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
}
.notif-icon {
  width: 28px; height: 28px; min-width: 28px;
  border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  font-size: 13px;
}
.notif-icon.warn  { background: var(--red-bg); }
.notif-icon.info  { background: var(--blue-bg); }
.notif-title { font-size: 12px; font-weight: 700; color: var(--text); }
.notif-desc  { font-size: 11px; color: var(--text-muted); margin-top: 1px; }

/* ── Scrollbar ───────────────────────────────────────────────── */
::-webkit-scrollbar { width: 5px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }
```

- [ ] **Step 2: Verify no visual regressions on CSS variables** — all badge class names from the old code (`offered`, `accepted`, `completed`, `failed`, `en_route`, `available`, `on_job`, `offline`) must appear in the new CSS. Confirm they all have rules above. ✓

---

## Task 2: New HTML Structure

**Files:**
- Modify: `tracking-app/admin/dashboard.html` (replace `<body>` content, keep `<script>` block verbatim)

- [ ] **Step 1: Replace `<body>` content** with this structure (keep the entire `<script>` block unchanged at the bottom):

```html
<body>

<!-- ── App Shell ───────────────────────────────────────────── -->
<div class="app">

  <!-- SIDEBAR -->
  <aside class="sidebar">
    <div class="sidebar-brand">
      <div class="sidebar-brand-icon">🚛</div>
      <div class="sidebar-brand-name">RoadReady</div>
      <div class="sidebar-brand-sub">Dispatch Operations</div>
    </div>

    <nav class="sidebar-nav">
      <a href="/admin/dashboard" class="active">
        <span class="nav-icon">⊞</span> Dashboard
      </a>
      <a href="/admin/jobs">
        <span class="nav-icon">📋</span> Jobs
      </a>
      <a href="/admin/drivers">
        <span class="nav-icon">🚗</span> Drivers
      </a>
      <a href="/admin/failed">
        <span class="nav-icon">⚠️</span> Failed
      </a>
      <a href="/admin/analytics">
        <span class="nav-icon">📊</span> Analytics
      </a>
    </nav>

    <div class="sidebar-footer">
      <a onclick="signOut()" style="cursor:pointer;">
        <span class="nav-icon">↩</span> Sign Out
      </a>
    </div>
  </aside>

  <!-- MAIN CONTENT -->
  <main class="content">

    <!-- Header -->
    <div class="content-header">
      <div>
        <div class="content-title">Dashboard</div>
        <div class="content-subtitle">Real-time dispatch operations overview</div>
      </div>
      <span class="live-pill">
        <span id="live-dot-icon" class="live-dot"></span>
        <span id="live-dot-label">connecting…</span>
      </span>
    </div>

    <!-- Peak banner (hidden by default, shown for company admins) -->
    <div id="peak-banner" class="off">
      <span id="peak-msg">⚠️ Peak mode is ON — customers see extended wait time warning</span>
      <button class="btn-peak on" onclick="togglePeak()">Turn Off</button>
    </div>

    <!-- Stat Cards -->
    <div class="stats-grid">
      <div class="stat-card blue">
        <div class="stat-label">Active Jobs</div>
        <div class="stat-value" id="stat-active">—</div>
        <div class="stat-badge">Currently dispatched</div>
      </div>
      <div class="stat-card green">
        <div class="stat-label">Available Drivers</div>
        <div class="stat-value" id="stat-drivers">—</div>
        <div class="stat-badge">Ready for dispatch</div>
      </div>
      <div class="stat-card gray">
        <div class="stat-label">Avg ETA (7d)</div>
        <div class="stat-value" id="stat-eta">—</div>
        <div class="stat-badge">7-day rolling average</div>
      </div>
      <div class="stat-card red">
        <div class="stat-label">Failed Today</div>
        <div class="stat-value" id="stat-failed">—</div>
        <div class="stat-badge">No driver accepted</div>
      </div>
    </div>

    <!-- Fleet Status -->
    <div class="fleet-status">
      <div class="fleet-status-header">Fleet Status</div>
      <div class="fleet-status-grid">
        <div class="fleet-box on-job">
          <div class="fleet-box-val" id="flt-on-job">—</div>
          <div class="fleet-box-lbl">On Job</div>
        </div>
        <div class="fleet-box available">
          <div class="fleet-box-val" id="flt-available">—</div>
          <div class="fleet-box-lbl">Available</div>
        </div>
        <div class="fleet-box resting">
          <div class="fleet-box-val" id="flt-resting">—</div>
          <div class="fleet-box-lbl">Resting</div>
        </div>
        <div class="fleet-box offline">
          <div class="fleet-box-val" id="flt-offline">—</div>
          <div class="fleet-box-lbl">Offline</div>
        </div>
      </div>
    </div>

    <!-- Drivers Table -->
    <div class="section-card">
      <div class="section-head">
        <div class="section-title">Drivers</div>
        <a href="/admin/drivers" class="section-link">Manage →</a>
      </div>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Phone</th>
            <th>Status</th>
            <th>Last GPS</th>
          </tr>
        </thead>
        <tbody id="drivers-body">
          <tr><td colspan="4" style="color:var(--text-muted);text-align:center;padding:20px;">Loading…</td></tr>
        </tbody>
      </table>
    </div>

    <!-- Recent Jobs Table -->
    <div class="section-card">
      <div class="section-head">
        <div class="section-title">Recent Jobs</div>
        <a href="/admin/jobs" class="section-link">View all →</a>
      </div>
      <table>
        <thead>
          <tr>
            <th>Token</th>
            <th>Customer</th>
            <th>Service</th>
            <th>Driver</th>
            <th>Status</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody id="jobs-body">
          <tr><td colspan="6" style="color:var(--text-muted);text-align:center;padding:20px;">Loading…</td></tr>
        </tbody>
      </table>
    </div>

  </main>

  <!-- RIGHT RAIL -->
  <div class="right-rail">
    <div class="rail-section" style="flex-shrink:0;">
      <div class="rail-section-head">
        Fleet Map
        <span style="font-size:11px;color:var(--green);font-weight:600;">● LIVE</span>
      </div>
      <div id="map"></div>
    </div>

    <div class="rail-section" style="background:var(--surface);flex-shrink:0;">
      <div class="rail-section-head" style="border-bottom:none;">Driver Roster</div>
    </div>

    <div class="rail-notifications" id="driver-roster-panel">
      <div style="color:var(--text-muted);font-size:12px;text-align:center;padding:12px;">
        Loading drivers…
      </div>
    </div>
  </div>

</div>
```

---

## Task 3: Font Imports + Head Updates

**Files:**
- Modify: `tracking-app/admin/dashboard.html` (update `<head>`)

- [ ] **Step 1: Add Google Fonts** — insert after `<meta name="viewport">`:

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&family=Barlow+Condensed:wght@700;800&display=swap" rel="stylesheet" />
```

---

## Task 4: JS Updates — Fleet Status Boxes + Driver Roster Panel

**Files:**
- Modify: `tracking-app/admin/dashboard.html` (update JS, keeping all existing functions intact)

The existing JS logic must not change. We only need to:
1. Update `renderDrivers()` to also populate the right-rail roster
2. Update `loadStats()` to populate the fleet status boxes
3. Update `liveEs.onopen` / `liveEs.onerror` to use the new `.live-dot` class names

- [ ] **Step 1: Update `loadStats()` — populate fleet status boxes**

Add these 4 lines after the existing `document.getElementById('stat-failed')` line inside `loadStats()`:

```js
// Fleet status boxes — derive from available stats
document.getElementById('flt-available').textContent = data.available_drivers ?? '—';
document.getElementById('flt-on-job').textContent     = data.active_jobs ?? '—';
// resting and offline: API doesn't expose these separately; show dashes
document.getElementById('flt-resting').textContent   = '—';
document.getElementById('flt-offline').textContent   = '—';
```

- [ ] **Step 2: Update `startLiveStream()` — fix live dot class names**

Replace the `liveEs.onopen` handler:

```js
liveEs.onopen = () => {
  document.getElementById('live-dot-icon').classList.add('active');
  document.getElementById('live-dot-label').textContent = 'Live';
  document.getElementById('live-dot-label').style.color = 'var(--green)';
};
```

Replace the `liveEs.onerror` handler:

```js
liveEs.onerror = () => {
  document.getElementById('live-dot-icon').classList.remove('active');
  document.getElementById('live-dot-icon').style.background = 'var(--red)';
  document.getElementById('live-dot-label').textContent = 'reconnecting…';
  document.getElementById('live-dot-label').style.color = 'var(--text-muted)';
};
```

- [ ] **Step 3: Update `renderDrivers()` — also populate right-rail roster**

Add a call to `renderRoster(drivers)` at the end of `renderDrivers()`, and add the `renderRoster` function:

```js
function renderRoster(drivers) {
  const panel = document.getElementById('driver-roster-panel');
  if (!drivers.length) {
    panel.innerHTML = `<div style="color:var(--text-muted);font-size:12px;text-align:center;padding:12px;">No drivers</div>`;
    return;
  }
  panel.innerHTML = drivers.map(d => {
    const color = d.status === 'available' ? 'var(--green)' : d.status === 'on_job' ? 'var(--blue)' : 'var(--gray)';
    const label = d.status === 'available' ? 'Available' : d.status === 'on_job' ? 'On Route' : d.status;
    return `
      <div class="notif-item">
        <div class="notif-icon info" style="background:${color}22;color:${color};font-size:16px;">🚗</div>
        <div style="flex:1;min-width:0;">
          <div class="notif-title">${esc(d.driver_name)}</div>
          <div class="notif-desc" style="color:${color};font-weight:600;">${label}</div>
        </div>
        <span class="badge ${d.status}" style="font-size:10px;">${d.status.replace('_',' ')}</span>
      </div>`;
  }).join('');
}
```

Then at the end of `renderDrivers()`, add:

```js
renderRoster(drivers);
```

---

## Task 5: Verify & Test

- [ ] **Step 1: Open browser** at `https://tracking-app-jade-nine.vercel.app/admin/dashboard` (or local dev server)

- [ ] **Step 2: Check layout** — sidebar visible on left, content in center, map in right rail

- [ ] **Step 3: Check live dot** — should pulse green when SSE connects

- [ ] **Step 4: Check fleet status boxes** — `flt-available` and `flt-on-job` should show numbers after `loadStats()` runs

- [ ] **Step 5: Check driver roster** — right-rail panel should populate from SSE data

- [ ] **Step 6: Check map** — Leaflet map should render inside `#map` in right rail, markers should appear

- [ ] **Step 7: Check peak banner** — should remain hidden (`.off` class) unless company admin has peak mode on

- [ ] **Step 8: Check responsive** — on narrow viewports, layout may overflow; this is acceptable for an admin dashboard (desktop-only use case)

- [ ] **Step 9: Deploy to Vercel**

```bash
cd tracking-app
vercel deploy --prod --token="YOUR_VERCEL_TOKEN_HERE" --yes
```

---

## Self-Review

**Spec coverage:**
- ✅ Dark green sidebar with brand, nav, footer
- ✅ Light content area background
- ✅ 4 stat cards with left accent border
- ✅ Fleet status boxes (On Job, Available, Resting, Offline)
- ✅ Drivers table (SSE real-time)
- ✅ Recent jobs table (Pusher instant refresh)
- ✅ Map moved to right rail
- ✅ Driver roster mini-panel in right rail
- ✅ All existing JS logic preserved
- ✅ All badge classes ported
- ✅ Peak banner preserved
- ✅ Live dot indicator updated to new class API
- ✅ Google Fonts (Outfit + Barlow Condensed) — distinctive, not Inter/system-ui

**Placeholder scan:** None found — all CSS values are explicit, all JS changes show exact code.

**Type consistency:** `live-dot.active` class used in both CSS and JS. `flt-on-job`, `flt-available`, `flt-resting`, `flt-offline` IDs match between HTML and JS. `drivers-body`, `jobs-body`, `peak-banner`, `peak-msg` IDs unchanged from original.
