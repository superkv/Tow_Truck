# Uber-Parity Tracking Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring RoadReady's driver and customer tracking views to Uber/Google Maps parity by fixing animation timing, camera follow, speed-proportional lead, deviation-triggered rerouting, and turn-by-turn navigation.

**Architecture:** All changes are confined to two HTML files (`driver/active.html` and `index.html`) plus their embedded JavaScript. No new API endpoints or backend changes are needed — OSRM already returns step data via `steps=true`, and all improvements are pure frontend. No new dependencies.

**Tech Stack:** Leaflet 1.9.4, leaflet-rotate 0.2.8, OSRM public API, Pusher 8.4, vanilla JS (ES2020), Vercel serverless (no changes needed).

---

## Files Touched

| File | What Changes |
|------|-------------|
| `tracking-app/driver/active.html` | Tasks 1, 2, 3, 4, 5 — ANIM_MS, camera follow, speed lead, deviation reroute, turn-by-turn |
| `tracking-app/index.html` | Task 6 — ANIM_MS fix + ETA recalc frequency |

No other files need modification.

---

## Task 1: Fix Animation Timing Mismatch — ANIM_MS 1800 → 900

**Root cause:** GPS fires every ~1s but animation runs for 1.8s. Animation #2 starts before #1 finishes → `cancelAnimationFrame` cuts #1 at ~55% → marker jumps backward → rubber-band effect. Uber keeps ANIM_MS at 90% of GPS interval.

**Files:**
- Modify: `tracking-app/driver/active.html` line 284
- Modify: `tracking-app/index.html` line 288

- [ ] **Step 1.1: Fix active.html ANIM_MS**

In `tracking-app/driver/active.html`, find line 284 and change:
```js
// OLD — line 284
const ANIM_MS = 1800;
```
To:
```js
// NEW — matches ~1s GPS interval, animation always completes before next GPS fix
const ANIM_MS = 900;
```

- [ ] **Step 1.2: Fix index.html ANIM_MS**

In `tracking-app/index.html`, find line 288 and change:
```js
// OLD — line 288
const ANIM_MS    = 1800; // F3: match 2s GPS interval for smooth animation
```
To:
```js
// NEW
const ANIM_MS    = 900; // match ~1s GPS interval — animation finishes before next fix
```

- [ ] **Step 1.3: Manual verification**

Open the deployed app as a driver. Simulate movement by refreshing GPS. The driver marker should glide smoothly between positions. If marker still jumps/rubber-bands, the ANIM_MS change did not deploy — re-run `vercel deploy --prod`.

- [ ] **Step 1.4: Commit**

```bash
cd tracking-app
git add driver/active.html index.html
git commit -m "fix: reduce ANIM_MS 1800→900 to eliminate animation rubber-band"
```

---

## Task 2: Fix Camera Follow — Add Uber-Style RAF Camera in Driver View

**Root cause:** In `active.html`, `map.setView([lat,lng], 17)` is called only when the first marker is created (line 576). After that, the camera freezes — the driver drives off-screen. `animateMarkerTo`'s RAF loop moves the marker but never moves the camera. Uber drives the camera inside the RAF loop with `animate:false` so there are zero competing Leaflet animations.

**Files:**
- Modify: `tracking-app/driver/active.html`

- [ ] **Step 2.1: Add `currentSpeedKmh` global variable**

In `active.html`, find the variables block near the top of the `<script>` section (around line 275–284, after the `let stoppedSince` declaration):

```js
// ADD this line after: let stoppedSince = null;
let currentSpeedKmh = 0; // updated by updateSpeedHud, used for speed-proportional camera lead
```

- [ ] **Step 2.2: Store speed in updateSpeedHud**

Find `function updateSpeedHud(lat, lng)` (around line 583). Inside it, find where `speed` is calculated and the `if (speed > 2)` block. Add one line to store speed globally:

```js
// FIND this block inside updateSpeedHud (around line 590):
      if (speed > 2) { // only show if actually moving
        hudEl.textContent    = `${Math.round(speed)} km/h`;
        hudEl.style.display  = 'block';
      } else {
        hudEl.style.display  = 'none';
      }

// REPLACE with:
      currentSpeedKmh = speed; // store for camera lead calculation
      if (speed > 2) {
        hudEl.textContent    = `${Math.round(speed)} km/h`;
        hudEl.style.display  = 'block';
      } else {
        hudEl.style.display  = 'none';
      }
```

- [ ] **Step 2.3: Add camera follow inside animateMarkerTo RAF loop**

Find `function animateMarkerTo(newLat, newLng)` (around line 324). Inside the `step()` inner function, find the line that updates the marker position:

```js
// FIND (around line 357):
        if (driverMarker) driverMarker.setLatLng([renderedLat, renderedLng]);
```

Replace that single line with:

```js
        if (driverMarker) driverMarker.setLatLng([renderedLat, renderedLng]);

        // ── Uber-style camera follow — runs inside RAF, animate:false = no competing animations ──
        if (youHeading != null) {
          // Speed-proportional lead: 10m stopped → 60m at 80km/h
          const leadM   = Math.max(10, Math.min(currentSpeedKmh * 0.75, 60));
          const leadKm  = leadM / 1000;
          const bearRad = youHeading * Math.PI / 180;
          const cosLat  = Math.cos(renderedLat * Math.PI / 180) || 1;
          const leadLat = renderedLat + Math.cos(bearRad) * (leadKm / 111.32);
          const leadLng = renderedLng + Math.sin(bearRad) * (leadKm / (111.32 * cosLat));
          const zoom    = isMoving ? 17 : 15;
          map.setView([leadLat, leadLng], zoom, { animate: false, noMoveStart: true });
        } else {
          map.setView([renderedLat, renderedLng], isMoving ? 17 : 15, { animate: false, noMoveStart: true });
        }
```

- [ ] **Step 2.4: Remove old static setView on first marker creation**

Find `map.setView([lat, lng], 17)` inside `updateDriverMarker` (around line 576). The camera follow in Step 2.3 handles all camera movement — the initial setView on first marker creation should only set zoom, not position:

```js
// FIND (inside updateDriverMarker, around line 572–577):
      if (!driverMarker) {
        // Create icon once — it always points "up" in screen space; map rotates for heading
        driverMarker = L.marker([lat, lng], { icon: makeYouIcon(), zIndexOffset: 1000 }).addTo(map);
        renderedLat = lat; renderedLng = lng;
        map.setView([lat, lng], 17);
      } else {

// REPLACE with:
      if (!driverMarker) {
        driverMarker = L.marker([lat, lng], { icon: makeYouIcon(), zIndexOffset: 1000 }).addTo(map);
        renderedLat = lat; renderedLng = lng;
        map.setView([lat, lng], 17, { animate: false, noMoveStart: true }); // initial only
      } else {
```

- [ ] **Step 2.5: Manual verification**

Open `driver/active.html` with a real job token. Enable GPS on the device. As the driver moves, the map camera should:
- Follow the driver marker continuously (no freezing)
- Stay slightly ahead of the driver in the direction of travel
- Not shake or jump (because `animate:false` prevents competing animations)

- [ ] **Step 2.6: Commit**

```bash
cd tracking-app
git add driver/active.html
git commit -m "feat: Uber-style camera follow in RAF loop with speed-proportional lead"
```

---

## Task 3: Speed-Proportional Camera Lead (Dynamic)

**Root cause:** Current code uses fixed 30m lead (from the old F7 implementation). Uber adjusts lead distance proportionally to speed: slow city driving shows ~15m ahead, highway shows ~80m ahead, stopped shows current position. This is already partially done in Task 2's lead formula — this task adds the stopped>30s zoom-out behavior.

**Files:**
- Modify: `tracking-app/driver/active.html`

- [ ] **Step 3.1: Verify lead formula covers all speed scenarios**

In the camera follow code added in Task 2 Step 2.3, confirm the lead formula:
```js
const leadM = Math.max(10, Math.min(currentSpeedKmh * 0.75, 60));
```
This produces:
- 0 km/h (stopped) → 10m lead
- 30 km/h (city) → 22.5m lead
- 60 km/h (highway) → 45m lead
- 80+ km/h → capped at 60m lead

This is correct. No code change needed — Task 2 already embeds this formula.

- [ ] **Step 3.2: Zoom-out when driver stops >30s (already exists — verify)**

Find `stoppedSince` logic in `updateDriverMarker` (around line 566):
```js
          if (!stoppedSince) stoppedSince = Date.now();
          if (Date.now() - stoppedSince > 30000) isMoving = false;
```

The camera follow in Task 2 already uses `isMoving ? 17 : 15` for zoom, which provides the stop→zoom-out behavior. No further change needed.

- [ ] **Step 3.3: Manual smoke test**

Drive (or simulate) at varying speeds. Confirm:
- When stopped: map shows ~15m radius around driver at zoom 15
- When moving at city speed (~40 km/h): lead is ~30m, zoom 17
- After stopped >30s: zooms out to 15 smoothly

---

## Task 4: Deviation-Triggered Auto-Reroute (Driver View)

**Root cause:** `updateEtaAndRoute` in `active.html` throttles OSRM to every 5s but has no awareness of whether the driver is still ON the current route. If a driver takes a wrong turn, they wait up to 5s for a new route — and the route line stays on the old path. Uber reroutes within 2–3s of a 50m deviation.

**Files:**
- Modify: `tracking-app/driver/active.html`

- [ ] **Step 4.1: Add isOffRoute helper function**

Find `function calcBearing` in `active.html` (around line 600). Add the following function immediately after it:

```js
    // Returns true when driver is >50m from the nearest point on the cached route polyline.
    // Used to trigger instant OSRM reroute instead of waiting for the 5s throttle.
    function isOffRoute(lat, lng) {
      if (routeCoords.length < 2) return false;
      const idx       = nearestRouteIdx(lat, lng);
      const nearPt    = routeCoords[idx];
      const distM     = haversine(lat, lng, nearPt[0], nearPt[1]) * 1000;
      return distM > 50;
    }
```

- [ ] **Step 4.2: Trigger instant reroute on deviation in updateEtaAndRoute**

Find `function updateEtaAndRoute()` (around line 609). Find the throttle check:

```js
// FIND (around line 619):
      // Throttle OSRM to every 5s
      if (!updateEtaAndRoute._lastRoute || Date.now() - updateEtaAndRoute._lastRoute > 5000) {
        updateEtaAndRoute._lastRoute = Date.now();
        drawRoute(myLat, myLng, destLat, destLng);
      }
```

Replace with:

```js
      // Reroute immediately if driver is >50m off-route (deviation), otherwise throttle to 5s
      const offRoute = isOffRoute(myLat, myLng);
      if (offRoute || !updateEtaAndRoute._lastRoute || Date.now() - updateEtaAndRoute._lastRoute > 5000) {
        updateEtaAndRoute._lastRoute = Date.now();
        drawRoute(myLat, myLng, destLat, destLng);
      }
```

- [ ] **Step 4.3: Manual verification**

With an active job on the driver view, observe the route line. Navigate off the shown route by >50m (or simulate by editing GPS coordinates in browser devtools). The route line should redraw to the new path within 1–2 GPS cycles (~1–2 seconds). Without this fix, it waited up to 5s.

- [ ] **Step 4.4: Commit**

```bash
cd tracking-app
git add driver/active.html
git commit -m "feat: instant reroute when driver deviates >50m from route (Uber-style)"
```

---

## Task 5: Turn-by-Turn Navigation Bar (Driver View)

**Root cause:** Uber always shows the next maneuver (e.g., "Turn right on Main St — 200m"). RoadReady shows no navigation guidance at all, forcing drivers to open Google Maps separately. OSRM already returns step data via `steps=true` — we just need to request it and display the next step.

**Files:**
- Modify: `tracking-app/driver/active.html`

- [ ] **Step 5.1: Add turn-bar HTML element**

In `active.html`, find `<div id="eta-badge">` (around line 193). Add the turn bar immediately after it:

```html
  <!-- Turn-by-turn navigation bar — Uber-style next maneuver -->
  <div id="turn-bar" style="
    position:fixed; top:64px; left:16px; right:16px; z-index:1002;
    background:rgba(30,58,138,0.95); color:#fff; border-radius:12px;
    padding:8px 14px; font-size:13px; font-weight:700;
    display:none; align-items:center; gap:10px;
    box-shadow:0 2px 12px rgba(0,0,0,0.4);
  ">
    <span id="turn-icon" style="font-size:20px">↑</span>
    <div>
      <div id="turn-instruction" style="font-size:13px;font-weight:700">Continue straight</div>
      <div id="turn-distance"    style="font-size:11px;font-weight:400;opacity:0.8">—</div>
    </div>
  </div>
```

- [ ] **Step 5.2: Add steps=true to OSRM request in drawRoute**

Find `function drawRoute(fromLat, fromLng, toLat, toLng)` (around line 625). Find the OSRM URL line:

```js
// FIND (around line 628–629):
        const url  = `https://router.project-osrm.org/route/v1/driving/` +
          `${fromLng},${fromLat};${toLng},${toLat}?geometries=geojson&overview=full`;
```

Replace with:

```js
        const url  = `https://router.project-osrm.org/route/v1/driving/` +
          `${fromLng},${fromLat};${toLng},${toLat}?geometries=geojson&overview=full&steps=true`;
```

- [ ] **Step 5.3: Store steps globally and parse on route fetch**

At the top of the `<script>` section in `active.html`, add a global near the other state variables (after `let routeCoords = []`):

```js
let navSteps = []; // OSRM turn-by-turn steps for current route
```

Inside `drawRoute`, find the `if (data.routes?.[0])` block (around line 631). After storing `routeCoords`, add step parsing:

```js
// FIND (around line 631–633):
        if (data.routes?.[0]) {
          // Store coords for road-following animation
          routeCoords = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);

// REPLACE with:
        if (data.routes?.[0]) {
          routeCoords = data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);

          // Store steps for turn-by-turn navigation bar
          navSteps = (data.routes[0].legs?.[0]?.steps || []).map(s => ({
            lat:         s.maneuver.location[1],
            lng:         s.maneuver.location[0],
            type:        s.maneuver.type,        // 'turn', 'continue', 'arrive', etc.
            modifier:    s.maneuver.modifier,    // 'left', 'right', 'straight', etc.
            name:        s.name || '',           // street name
            distanceM:   s.distance,             // meters to this step
          }));
          updateTurnBar(myLat, myLng); // refresh turn display immediately after reroute
```

- [ ] **Step 5.4: Add updateTurnBar function**

Add the following function after `function drawRoute(...)` closes (after line ~659):

```js
    // ── Turn-by-turn bar — finds next maneuver and displays it ───────────────
    const TURN_ICONS = {
      'turn left':           '↰',
      'turn right':          '↱',
      'turn sharp left':     '↰',
      'turn sharp right':    '↱',
      'turn slight left':    '↖',
      'turn slight right':   '↗',
      'continue straight':   '↑',
      'continue':            '↑',
      'merge':               '↑',
      'roundabout':          '⟳',
      'rotary':              '⟳',
      'fork left':           '↖',
      'fork right':          '↗',
      'arrive':              '📍',
      'depart':              '↑',
    };

    function updateTurnBar(lat, lng) {
      const bar = document.getElementById('turn-bar');
      if (!bar || navSteps.length === 0) return;

      // Find the step we haven't reached yet (nearest maneuver ahead)
      let nextStep = null;
      let minDist  = Infinity;
      for (const step of navSteps) {
        const distM = haversine(lat, lng, step.lat, step.lng) * 1000;
        if (distM < minDist && distM > 5) { // >5m so we don't show already-passed turns
          minDist  = distM;
          nextStep = step;
        }
      }

      if (!nextStep) { bar.style.display = 'none'; return; }

      const key  = nextStep.modifier
        ? `${nextStep.type} ${nextStep.modifier}`
        : nextStep.type;
      const icon = TURN_ICONS[key] || TURN_ICONS[nextStep.type] || '↑';

      document.getElementById('turn-icon').textContent        = icon;
      document.getElementById('turn-instruction').textContent =
        nextStep.name ? `${key.replace('turn ', '')} on ${nextStep.name}` : key;
      document.getElementById('turn-distance').textContent    =
        minDist < 1000 ? `${Math.round(minDist)} m` : `${(minDist / 1000).toFixed(1)} km`;

      bar.style.display = 'flex';
    }
```

- [ ] **Step 5.5: Call updateTurnBar on each GPS fix**

Find the `watchPosition` callback (around line 411). After `updateEtaAndRoute()`, add:

```js
// FIND (around line 423):
        updateEtaAndRoute();
        resetStaleTimer();

// REPLACE with:
        updateEtaAndRoute();
        updateTurnBar(myLat, myLng); // refresh next-turn display on every GPS fix
        resetStaleTimer();
```

- [ ] **Step 5.6: Manual verification**

Open driver view with an active job. Start moving. The blue bar just below the ETA badge should show:
- An arrow icon matching the next maneuver direction
- The street name (e.g., "right on Main St")
- Distance to the turn (e.g., "320 m")
- Updates every GPS fix as distance decreases
- Disappears when arriving at destination

- [ ] **Step 5.7: Commit**

```bash
cd tracking-app
git add driver/active.html
git commit -m "feat: turn-by-turn navigation bar using OSRM steps (Uber-style)"
```

---

## Task 6: Customer Side — Fix ANIM_MS + ETA Recalc Frequency

**Root cause:** `index.html` has the same ANIM_MS=1800 rubber-band issue. ETA timer fires every 60s which is too slow — Uber recalculates every ~10s. Route re-fetch already uses `ROUTE_DIST=0.06km` threshold (good, keep it).

**Files:**
- Modify: `tracking-app/index.html`

- [ ] **Step 6.1: ANIM_MS already fixed in Task 1 — verify**

Confirm that `index.html` line 288 now reads `const ANIM_MS = 900;` from Task 1 Step 1.2. If not, apply that change now.

- [ ] **Step 6.2: Change ETA recalc timer from 60s to 10s**

In `index.html`, find the ETA timer (around line 472):

```js
// FIND (around line 472–482):
    // ── ETA re-fetch from OSRM every 60s ─────────────────────────────────────
    setInterval(() => {
      if (renderedLat == null || renderedLng == null) return;
      const dest = currentLeg === 'shop' && shopLat
        ? { lat: shopLat, lng: shopLng }
        : customerMarker?.getLatLng();
      if (!dest) return;
      // Force re-fetch by resetting the cached fetch position
      routeFetchedLat = null; routeFetchedLng = null;
      maybeDrawRoute(renderedLat, renderedLng, dest.lat, dest.lng);
    }, 60000);
```

Replace with:

```js
    // ── ETA re-fetch from OSRM every 10s (Uber recalculates ~10s) ────────────
    setInterval(() => {
      if (renderedLat == null || renderedLng == null) return;
      const dest = currentLeg === 'shop' && shopLat
        ? { lat: shopLat, lng: shopLng }
        : customerMarker?.getLatLng();
      if (!dest) return;
      routeFetchedLat = null; routeFetchedLng = null;
      maybeDrawRoute(renderedLat, renderedLng, dest.lat, dest.lng);
    }, 10000);
```

- [ ] **Step 6.3: Manual verification**

Open customer tracking page. Observe the ETA badge. It should update approximately every 10s as the driver moves. Previously it could be stale for up to 60s.

- [ ] **Step 6.4: Commit**

```bash
cd tracking-app
git add index.html
git commit -m "fix: ETA recalc every 10s on customer side (was 60s)"
```

---

## Task 7: Deploy to Production

- [ ] **Step 7.1: Final build check — no syntax errors**

```bash
cd tracking-app
node -e "
  const fs = require('fs');
  ['driver/active.html', 'index.html'].forEach(f => {
    const src = fs.readFileSync(f, 'utf8');
    const js  = src.match(/<script>([\s\S]*?)<\/script>/g)?.join('\n') || '';
    try { new Function(js.replace(/<\/?script>/g, '')); console.log(f + ': OK'); }
    catch(e) { console.error(f + ': SYNTAX ERROR', e.message); }
  });
"
```

Expected output:
```
driver/active.html: OK
index.html: OK
```

- [ ] **Step 7.2: Deploy**

```bash
cd tracking-app
vercel deploy --prod --token="YOUR_VERCEL_TOKEN_HERE" --yes
```

Expected: Deployment URL printed, then available at `https://tracking-app-jade-nine.vercel.app`

- [ ] **Step 7.3: End-to-end smoke test on deployed URL**

| Test | Expected Result |
|------|-----------------|
| Driver opens `/driver/active.html?token=<valid>` and moves | Camera follows driver continuously, no screen shake |
| Driver takes a wrong turn >50m off route | Route redraws within 1–2s |
| Blue turn bar | Shows next maneuver with distance countdown |
| Driver stops >30s | Map zooms out to zoom 15 |
| Customer opens `/index.html?token=<valid>` | ETA badge updates every 10s |
| Customer: driver moves | No rubber-band — marker glides, not jumps |

---

## Self-Review

### Spec coverage check

| Gap from analysis | Covered by Task |
|-------------------|----------------|
| ANIM_MS 1800→900 rubber-band fix | Task 1 ✓ |
| Camera follow frozen after first fix | Task 2 ✓ |
| Camera shake from panTo | Task 2 (animate:false in RAF) ✓ |
| Speed-proportional camera lead | Task 2 + Task 3 ✓ |
| Deviation-triggered auto-reroute | Task 4 ✓ |
| Turn-by-turn navigation | Task 5 ✓ |
| ETA recalc frequency (customer) | Task 6 ✓ |
| No traffic layer | Not implemented — requires paid Mapbox (documented as low-priority) |
| Phone masking | Not implemented — requires Twilio proxy numbers (separate project) |

### Placeholder scan — none found.

### Type consistency
- `navSteps` declared in Task 5.3, used in Task 5.4 and 5.5 ✓
- `currentSpeedKmh` declared in Task 2.1, written in Task 2.2, read in Task 2.3 ✓
- `isOffRoute(lat, lng)` declared in Task 4.1, called in Task 4.2 ✓
- `updateTurnBar(lat, lng)` declared in Task 5.4, called in Task 5.3 and 5.5 ✓
- `TURN_ICONS` object declared and used inside Task 5.4 function ✓
