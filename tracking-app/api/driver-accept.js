// /api/driver-accept — Atomic job accept/decline (Phase 2)
// Replaces n8n WF2 + driver-response.js proxy
// Handles both GET (SMS link click) and POST (PWA app)
// Row-level lock prevents two drivers accepting the same job simultaneously
import { getDb } from '../lib/db.js';
import { transitionJob } from '../lib/state-machine.js';
import { rateLimit } from '../lib/rate-limit.js';

const TWILIO_SID   = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_FROM  = process.env.TWILIO_FROM_NUMBER || '+19166808192';
const APP_URL      = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : 'https://tracking-app-jade-nine.vercel.app';

async function sendSMS(toPhone, body) {
  if (!TWILIO_SID || !TWILIO_TOKEN) return;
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
    if (!res.ok) console.warn('[driver-accept] SMS failed:', toPhone, await res.text());
  } catch (err) {
    console.warn('[driver-accept] SMS error:', err.message);
  }
}

export async function GET(request) {
  const url    = new URL(request.url);
  const token  = url.searchParams.get('token');
  const action = url.searchParams.get('action');   // 'accept' | 'decline'
  const driver = url.searchParams.get('driver');   // phone number

  return handleAction(token, action, driver);
}

export async function POST(request) {
  const body   = await request.json().catch(() => ({}));
  const token  = body.token;
  const action = body.action;
  const driver = body.driver_id;

  return handleAction(token, action, driver);
}

async function handleAction(token, action, driverPhone) {
  if (!token || !action) {
    return Response.json({ ok: false, error: 'token and action required' }, { status: 400 });
  }

  const sql = getDb();

  if (action === 'decline') {
    return handleDecline(sql, token, driverPhone);
  }

  if (action === 'accept') {
    return handleAccept(sql, token, driverPhone);
  }

  return Response.json({ ok: false, error: 'action must be accept or decline' }, { status: 400 });
}

async function handleAccept(sql, token, driverPhone) {
  // Rate limit: 3 accept attempts per 60s per job+driver (prevents double-tap spam)
  if (driverPhone) {
    const lim = await rateLimit(`accept_rate:${token}:${driverPhone}`, 3, 60);
    if (!lim.allowed) return htmlResponse('Too Many Requests', 'Please wait before trying again.', false);
  }

  // Atomic accept: lock the row so only one driver wins the race
  const result = await sql`
    SELECT job_token, status, offered_drivers, driver_phone,
           customer_lat, customer_lng, issue_type, eta_minutes, customer_name, customer_phone
    FROM jobs
    WHERE job_token = ${token}
    FOR UPDATE
  `.catch(() => []);

  const job = result[0];
  if (!job) {
    return htmlResponse('Job Not Found', 'This job no longer exists.', false);
  }

  // Job already accepted by someone else
  if (job.status !== 'offered') {
    if (job.driver_phone === driverPhone) {
      // Same driver accepting again — redirect to tracking
      return Response.redirect(
        `https://tracking-app-jade-nine.vercel.app/driver/active?token=${token}`, 302
      );
    }
    return htmlResponse('Job Already Taken', 'Another driver accepted this job first.', false);
  }

  // This driver wins — transition to accepted
  await transitionJob(sql, token, 'accepted', driverPhone, { accepted_by: driverPhone });

  // Fetch driver name (needed for SMS and job update)
  const [driverRow] = await sql`SELECT driver_name FROM drivers WHERE phone_number = ${driverPhone}`.catch(() => []);
  const driverName = driverRow?.driver_name ?? driverPhone;

  // Set driver phone/name if not already set
  if (!job.driver_phone) {
    await sql`
      UPDATE jobs SET driver_phone = ${driverPhone}, driver_name = ${driverName}
      WHERE job_token = ${token}
    `.catch(() => {});
  }

  // Notify customer with tracking link (PWA accept path — WF2 covers the SMS-link path)
  if (job.customer_phone) {
    const eta = job.eta_minutes ? `~${job.eta_minutes} min` : 'on the way';
    await sendSMS(
      job.customer_phone,
      `Driver ${driverName} is on the way! ETA ${eta}. Track live: ${APP_URL}/track?token=${token}`
    );
  }

  // Update job_gps_state for tracking compatibility
  await sql`
    UPDATE job_gps_state SET status = 'active', driver_id = ${driverPhone},
      driver_phone = ${driverPhone}, updated_at = NOW()
    WHERE job_token = ${token}
  `.catch(() => {});

  // Mark accepting driver as on_job + update acceptance_rate EMA
  await sql`UPDATE drivers SET status = 'on_job' WHERE phone_number = ${driverPhone}`.catch(() => {});
  await sql`
    UPDATE drivers SET acceptance_rate = LEAST(1.0, acceptance_rate * 0.9 + 0.1)
    WHERE phone_number = ${driverPhone}
  `.catch(() => {});

  // Release all other offered drivers back to available
  const offered = job.offered_drivers || [];
  const others  = offered.filter(p => p !== driverPhone);
  await Promise.all(others.map(phone =>
    sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${phone} AND status = 'dispatched'`.catch(() => {})
  ));

  // Redirect driver to active job page
  return Response.redirect(
    `https://tracking-app-jade-nine.vercel.app/driver/active?token=${token}`, 302
  );
}

async function handleDecline(sql, token, driverPhone) {
  // Mark this driver as declined — cron will re-dispatch if all decline
  if (driverPhone) {
    await sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${driverPhone}`.catch(() => {});
    // Update acceptance_rate EMA downward on decline
    await sql`
      UPDATE drivers SET acceptance_rate = GREATEST(0.1, acceptance_rate * 0.9)
      WHERE phone_number = ${driverPhone}
    `.catch(() => {});
  }

  try {
    await sql`
      INSERT INTO job_events (job_token, event_type, actor, metadata)
      VALUES (${token}, 'declined', ${driverPhone ?? 'unknown'}, ${JSON.stringify({ declined_by: driverPhone })})
    `;
  } catch {}

  return htmlResponse('Job Declined', 'You have declined this job. Another driver will be notified.', true);
}

function htmlResponse(title, message, success) {
  const color = success ? '#16a34a' : '#dc2626';
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title>
    <style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f1f5f9;
    display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
    .card{background:#1e293b;border-radius:16px;padding:32px;max-width:340px;
    text-align:center;margin:20px}.icon{font-size:56px;margin-bottom:16px}
    h1{font-size:22px;font-weight:800;color:${color};margin-bottom:8px}
    p{color:#94a3b8;font-size:15px;line-height:1.5}
    a{display:block;margin-top:24px;background:${color};color:#fff;padding:14px;
    border-radius:12px;text-decoration:none;font-weight:700}</style></head>
    <body><div class="card">
    <div class="icon">${success ? '✅' : '❌'}</div>
    <h1>${title}</h1><p>${message}</p>
    <a href="/driver/home">Go to Dashboard</a>
    </div></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html' } });
}
