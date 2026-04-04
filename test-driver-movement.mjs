#!/usr/bin/env node
// Test script: simulates a driver moving in real-time
// Usage: node test-driver-movement.mjs
//
// Driver: Shahis Anwar Khan  |  Phone: +12097620044  |  PIN: 786
// Starting point: Rawalpindi area (33.60, 73.05)
// Movement: ~100m north + ~80m east per second (realistic city speed ~8 m/s = ~30 km/h)

const BASE_URL = 'https://tracking-app-jade-nine.vercel.app';
const DRIVER_PHONE = '+12097620044';
const DRIVER_PIN   = '786';

const START_LAT = 33.6000;
const START_LNG = 73.0500;
const STEP_LAT  = 0.00090;  // ~100m per step
const STEP_LNG  = 0.00072;  // ~80m per step
const INTERVAL_MS = 1000;   // 1 second
const TOTAL_STEPS = 30;     // 30 seconds of movement

async function login() {
  console.log(`\n[1] Logging in as ${DRIVER_PHONE}...`);
  const res = await fetch(`${BASE_URL}/api/driver-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: DRIVER_PHONE, pin: DRIVER_PIN }),
  });
  const data = await res.json();
  if (!data.ok || !data.token) {
    console.error('Login failed:', data);
    process.exit(1);
  }
  console.log(`   ✓ Logged in — driver: ${data.driver_name}`);
  return data.token;
}

async function sendGPS(token, lat, lng, step) {
  const res = await fetch(`${BASE_URL}/api/gps`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({
      type:   'status',
      status: 'available',
      lat,
      lng,
    }),
  });
  const data = await res.json().catch(() => ({}));
  const skipped = data.skipped ? ' (rate-limited/debounced)' : '';
  console.log(`   step ${String(step).padStart(2,'0')}  lat=${lat.toFixed(6)}  lng=${lng.toFixed(6)}  → ${data.ok ? 'ok' : 'FAIL'}${skipped}`);
  if (!data.ok && !data.skipped) console.error('        error:', data);
}

async function run() {
  const token = await login();

  console.log(`\n[2] Starting movement simulation (${TOTAL_STEPS} steps, 1s interval)…`);
  console.log(`    Open admin dashboard → watch driver dot move on the map\n`);
  console.log(`    URL: ${BASE_URL}/admin/dashboard\n`);

  let step = 0;
  const timer = setInterval(async () => {
    step++;
    const lat = START_LAT + STEP_LAT * step;
    const lng = START_LNG + STEP_LNG * step;
    await sendGPS(token, lat, lng, step);
    if (step >= TOTAL_STEPS) {
      clearInterval(timer);
      console.log(`\n[3] Done — driver moved ${TOTAL_STEPS} steps.`);
      console.log(`    Final position: ${lat.toFixed(6)}, ${lng.toFixed(6)}`);
      console.log(`    You should have seen the glowing ring on the marker while moving.\n`);
    }
  }, INTERVAL_MS);
}

run().catch(err => { console.error(err); process.exit(1); });
