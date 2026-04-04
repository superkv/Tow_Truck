// /api/dispatch — Full dispatch logic (Phase 6)
// F1: Expanding-radius search (200m → 5000m, 100m steps), offer ONE driver at a time
// F8: service_type + GPS audit (driver_start_lat/lng, customer_start_lat/lng)
import { getDb } from '../lib/db.js';
import { getRouteETA } from '../lib/osrm.js';
import { transitionJob } from '../lib/state-machine.js';

const TWILIO_SID    = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_TOKEN  = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_FROM   = process.env.TWILIO_FROM_NUMBER || '+19166808192';
const APP_URL       = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : 'https://tracking-app-jade-nine.vercel.app';

export async function POST(request) {
  try {
  const auth = request.headers.get('authorization') || '';
  if (auth !== `Bearer ${process.env.INTERNAL_API_KEY}`) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  let body;
  try { body = await request.json(); } catch {
    return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const {
    job_token, call_id,
    customer_name, customer_phone,
    issue_type, urgency = 3,
    customer_lat, customer_lng,
    company_id = null,
    vehicle_required = 'standard',
    service_type = null,  // F8: mechanic, tire shop, etc.
  } = body;

  if (!job_token || customer_lat == null || customer_lng == null) {
    return Response.json({ ok: false, error: 'job_token, customer_lat, customer_lng required' }, { status: 400 });
  }

  const sql = getDb();

  // ── 1. Insert job into jobs table ──────────────────────────────────────────
  await sql`
    INSERT INTO jobs (
      job_token, call_id, customer_name, customer_phone,
      issue_type, urgency, customer_lat, customer_lng, status, company_id,
      vehicle_required, service_type,
      customer_start_lat, customer_start_lng
    ) VALUES (
      ${job_token}, ${call_id ?? null}, ${customer_name ?? null}, ${customer_phone ?? null},
      ${issue_type ?? null}, ${urgency}, ${customer_lat}, ${customer_lng}, 'pending', ${company_id},
      ${vehicle_required}, ${service_type ?? null},
      ${customer_lat}, ${customer_lng}
    )
    ON CONFLICT (job_token) DO UPDATE SET
      customer_lat       = ${customer_lat}, customer_lng = ${customer_lng},
      issue_type         = ${issue_type ?? null},
      vehicle_required   = ${vehicle_required},
      service_type       = ${service_type ?? null},
      customer_start_lat = ${customer_lat},
      customer_start_lng = ${customer_lng},
      updated_at         = NOW()
  `;

  // Also seed job_gps_state for GPS tracking compatibility
  await sql`
    INSERT INTO job_gps_state (
      job_token, customer_lat, customer_lng, issue_type, status
    ) VALUES (
      ${job_token}, ${customer_lat}, ${customer_lng}, ${issue_type ?? null}, 'offered'
    )
    ON CONFLICT (job_token) DO UPDATE SET
      customer_lat = ${customer_lat}, customer_lng = ${customer_lng}, updated_at = NOW()
  `.catch(() => {});

  // ── 2. F1: Expanding-radius search — find up to 3 drivers ─────────────────
  // Start at 200m, expand by 100m each step up to 5000m
  let nearestDrivers = [];
  for (let radius = 200; radius <= 5000 && nearestDrivers.length < 3; radius += 100) {
    const candidates = await sql`
      SELECT
        dl.driver_id,
        dl.driver_name,
        dl.lat,
        dl.lng,
        COALESCE(d.acceptance_rate, 1.0) AS acceptance_rate,
        ST_Distance(
          dl.geom::geography,
          ST_SetSRID(ST_MakePoint(${customer_lng}, ${customer_lat}), 4326)::geography
        ) AS distance_meters
      FROM driver_locations dl
      JOIN drivers d ON d.phone_number = dl.driver_id
      WHERE d.status = 'available'
        AND dl.updated_at > NOW() - INTERVAL '10 minutes'
        AND dl.geom IS NOT NULL
        AND COALESCE(d.vehicle_type, 'standard') = ${vehicle_required}
        AND (${company_id}::int IS NULL OR d.company_id = ${company_id}::int)
        AND ST_DWithin(
          dl.geom::geography,
          ST_SetSRID(ST_MakePoint(${customer_lng}, ${customer_lat}), 4326)::geography,
          ${radius}
        )
      ORDER BY dl.geom <-> ST_SetSRID(ST_MakePoint(${customer_lng}, ${customer_lat}), 4326)
      LIMIT 3
    `.catch(() => []);

    if (candidates.length >= 3 || (radius >= 5000 && candidates.length > 0)) {
      nearestDrivers = candidates;
      break;
    }
    if (candidates.length > nearestDrivers.length) {
      nearestDrivers = candidates;
    }
  }

  // Fallback: if expanding radius finds nothing, try flat query (last resort)
  if (nearestDrivers.length === 0) {
    nearestDrivers = await sql`
      SELECT
        dl.driver_id, dl.driver_name, dl.lat, dl.lng,
        COALESCE(d.acceptance_rate, 1.0) AS acceptance_rate,
        ST_Distance(
          dl.geom::geography,
          ST_SetSRID(ST_MakePoint(${customer_lng}, ${customer_lat}), 4326)::geography
        ) AS distance_meters
      FROM driver_locations dl
      JOIN drivers d ON d.phone_number = dl.driver_id
      WHERE d.status = 'available'
        AND dl.updated_at > NOW() - INTERVAL '10 minutes'
        AND dl.geom IS NOT NULL
        AND COALESCE(d.vehicle_type, 'standard') = ${vehicle_required}
        AND (${company_id}::int IS NULL OR d.company_id = ${company_id}::int)
      ORDER BY dl.geom <-> ST_SetSRID(ST_MakePoint(${customer_lng}, ${customer_lat}), 4326)
      LIMIT 3
    `.catch(() => []);
  }

  if (nearestDrivers.length === 0) {
    await sql`
      INSERT INTO failed_dispatches (call_id, customer_name, customer_phone, issue_type, reason)
      VALUES (${call_id ?? null}, ${customer_name ?? null}, ${customer_phone ?? null}, ${issue_type ?? null}, 'no_drivers_available')
    `.catch(() => {});
    return Response.json({ ok: false, error: 'no_drivers_available' }, { status: 503 });
  }

  // ── 3. Calculate OSRM ETA for each driver ──────────────────────────────────
  const driversWithETA = await Promise.all(
    nearestDrivers.map(async (d) => {
      const eta = await getRouteETA(
        parseFloat(d.lat), parseFloat(d.lng),
        parseFloat(customer_lat), parseFloat(customer_lng)
      );
      return { ...d, ...eta };
    })
  );

  // Sort nearest first — acceptance_rate only breaks ties within 200m
  driversWithETA.sort((a, b) => {
    const distA = parseFloat(a.distance_meters);
    const distB = parseFloat(b.distance_meters);
    if (Math.abs(distA - distB) < 200) {
      // Same distance band — prefer higher acceptance rate
      return (parseFloat(b.acceptance_rate) || 1.0) - (parseFloat(a.acceptance_rate) || 1.0);
    }
    return distA - distB; // nearest first
  });

  const bestDriver     = driversWithETA[0];
  const offeredPhones  = driversWithETA.map(d => d.driver_id);

  // ── 4. F1: Update jobs — set current_offer_index=0, offered_at=NOW() ────────
  await sql`
    UPDATE jobs SET
      driver_phone         = ${bestDriver.driver_id},
      driver_name          = ${bestDriver.driver_name},
      eta_minutes          = ${bestDriver.eta_minutes},
      status               = 'offered',
      offered_drivers      = ${offeredPhones},
      current_offer_index  = 0,
      offered_at           = NOW(),
      dispatch_attempts    = 1,
      driver_start_lat     = ${parseFloat(bestDriver.lat)},
      driver_start_lng     = ${parseFloat(bestDriver.lng)},
      updated_at           = NOW()
    WHERE job_token = ${job_token}
  `;

  // Also update job_gps_state
  await sql`
    UPDATE job_gps_state SET
      driver_id    = ${bestDriver.driver_id},
      driver_name  = ${bestDriver.driver_name},
      driver_phone = ${bestDriver.driver_id},
      eta_minutes  = ${bestDriver.eta_minutes},
      status       = 'offered',
      updated_at   = NOW()
    WHERE job_token = ${job_token}
  `.catch(() => {});

  // ── 5. F1: Mark ONLY the first driver as 'dispatched' ─────────────────────
  await sql`UPDATE drivers SET status = 'dispatched' WHERE phone_number = ${bestDriver.driver_id}`.catch(() => {});

  // ── 6. F1: Send SMS + push to FIRST driver only ────────────────────────────
  const acceptUrl  = `${APP_URL}/accept?token=${job_token}&action=accept`;
  const declineUrl = `${APP_URL}/api/driver-accept?token=${job_token}&action=decline`;
  const smsBody    = `RoadReady Job: ${issue_type || 'Tow'} for ${customer_name || 'Customer'} (~${bestDriver.eta_minutes} min away)\nAccept: ${acceptUrl}\nDecline: ${declineUrl}&driver=${bestDriver.driver_id}`;

  await sendSMS(bestDriver.driver_id, smsBody);
  await sendPush(sql, bestDriver.driver_id, job_token, customer_name, issue_type, bestDriver.eta_minutes);

  // ── 7. Log to job_events ───────────────────────────────────────────────────
  try {
    await sql`
      INSERT INTO job_events (job_token, event_type, actor, metadata)
      VALUES (${job_token}, 'offered', 'system', ${JSON.stringify({
        drivers_found: offeredPhones.length,
        offered_to: bestDriver.driver_id,
        current_offer_index: 0,
        primary_driver: bestDriver.driver_id,
        eta: bestDriver.eta_minutes,
      })})
    `;
  } catch {}

  return Response.json({
    ok: true,
    job_token,
    primary_driver: bestDriver.driver_id,
    drivers_queued: offeredPhones.length,
    eta_minutes: bestDriver.eta_minutes,
  });
  } catch (err) {
    console.error('[dispatch] UNCAUGHT ERROR:', err.message, err.stack);
    return Response.json({ ok: false, error: err.message, stack: err.stack }, { status: 500 });
  }
}

async function sendSMS(toPhone, body) {
  if (!TWILIO_SID || !TWILIO_TOKEN) {
    console.warn('[dispatch] Twilio not configured — skipping SMS to', toPhone);
    return;
  }
  try {
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`,
      {
        method: 'POST',
        headers: {
          'Authorization': 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ From: TWILIO_FROM, To: toPhone, Body: body }),
      }
    );
    if (!res.ok) console.warn('[dispatch] SMS failed:', toPhone, await res.text());
  } catch (err) {
    console.warn('[dispatch] SMS error:', err.message);
  }
}

async function sendPush(sql, driverId, jobToken, customerName, issueType, etaMinutes) {
  try {
    await fetch(`${APP_URL}/api/driver-push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.INTERNAL_API_KEY}`,
      },
      body: JSON.stringify({ driver_id: driverId, job_token: jobToken, customer_name: customerName, issue_type: issueType, eta_minutes: etaMinutes }),
    });
  } catch {}
}
