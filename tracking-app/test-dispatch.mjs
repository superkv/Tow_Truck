// Test script — positions drivers and fires a dispatch
// Customer: Umair Ashraf | Issue: Dead Fuel
// Saleem: 3km away | Shahis: 4km away

const APP = 'https://tracking-app-jade-nine.vercel.app';
const INTERNAL_API_KEY = '324554f460f02c57f303356f1c564479b0889d10594a199e89eb36056b96e44c';
const JOB_TOKEN = 'fc72fb24-4634-48d1-b912-3967c74493ca';

// Customer location — Sacramento downtown (adjust if needed)
const CUSTOMER_LAT = 38.5816;
const CUSTOMER_LNG = -121.4944;

// 1 degree lat ≈ 111.32 km
// Saleem 3km north, Shahis 4km north (slightly east to be realistic)
const SALEEM_LAT  = CUSTOMER_LAT + (3 / 111.32);   // ~3km north
const SALEEM_LNG  = CUSTOMER_LNG + (0.5 / 111.32); // slight east offset
const SHAHIS_LAT  = CUSTOMER_LAT + (4 / 111.32);   // ~4km north
const SHAHIS_LNG  = CUSTOMER_LNG - (0.5 / 111.32); // slight west offset

async function driverLogin(phone, pin) {
  const r = await fetch(`${APP}/api/driver-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone_number: phone, pin }),
  });
  const d = await r.json();
  if (!d.token) throw new Error(`Login failed for ${phone}: ${JSON.stringify(d)}`);
  console.log(`✅ Logged in: ${phone}`);
  return d.token;
}

async function setDriverGPS(token, lat, lng, name) {
  const r = await fetch(`${APP}/api/gps`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({ type: 'status', status: 'available', lat, lng }),
  });
  const d = await r.json();
  console.log(`📍 ${name} GPS set (${lat.toFixed(4)}, ${lng.toFixed(4)}):`, d.ok ? '✅' : `❌ ${JSON.stringify(d)}`);
  return d;
}

async function fireDispatch(customerPhone) {
  const r = await fetch(`${APP}/api/dispatch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${INTERNAL_API_KEY}`,
    },
    body: JSON.stringify({
      job_token: JOB_TOKEN,
      call_id: `test-${Date.now()}`,
      customer_name: 'Umair Ashraf',
      customer_phone: customerPhone,
      issue_type: 'Dead Fuel',
      urgency: 4,
      customer_lat: CUSTOMER_LAT,
      customer_lng: CUSTOMER_LNG,
      vehicle_required: 'standard',
    }),
  });
  const d = await r.json();
  console.log('\n🚀 Dispatch result:', JSON.stringify(d, null, 2));
  return d;
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
const customerPhone = process.argv[2];
if (!customerPhone) {
  console.error('Usage: node test-dispatch.mjs <customer_phone>');
  console.error('Example: node test-dispatch.mjs +923001234567');
  process.exit(1);
}

console.log('🔧 Setting up test dispatch...');
console.log(`   Customer: Umair Ashraf (${customerPhone})`);
console.log(`   Customer location: ${CUSTOMER_LAT}, ${CUSTOMER_LNG}`);
console.log(`   Saleem: ${SALEEM_LAT.toFixed(4)}, ${SALEEM_LNG.toFixed(4)} (~3km away)`);
console.log(`   Shahis: ${SHAHIS_LAT.toFixed(4)}, ${SHAHIS_LNG.toFixed(4)} (~4km away)\n`);

try {
  // 1. Login both drivers
  const saleemToken = await driverLogin('+923110278856', '8866');
  const shahisToken = await driverLogin('+12097620044', '786');

  // 2. Set GPS positions (marks them 'available' too)
  await setDriverGPS(saleemToken, SALEEM_LAT, SALEEM_LNG, 'Saleem');
  await setDriverGPS(shahisToken, SHAHIS_LAT, SHAHIS_LNG, 'Shahis');

  // 3. Small wait for DB writes to settle
  await new Promise(r => setTimeout(r, 1000));

  // 4. Fire dispatch
  const result = await fireDispatch(customerPhone);

  if (result.ok) {
    console.log('\n✅ SUCCESS!');
    console.log(`   Driver offered: ${result.primary_driver}`);
    console.log(`   ETA: ${result.eta_minutes} min`);
    console.log(`\n📱 Customer locate link:\n   ${APP}/locate?token=${JOB_TOKEN}`);
    console.log(`\n🗺  Customer tracking link:\n   ${APP}?token=${JOB_TOKEN}`);
  } else {
    console.error('\n❌ Dispatch failed:', result.error);
  }
} catch (err) {
  console.error('Error:', err.message);
}
