// /api/job-complete — Job state transitions + final completion
// Phase 1: state machine transitions + async Sheets write-behind
// Phase 6 F5: dual rating SMS (customer + driver)
// Phase 6 F8: intermediate two-leg transitions + completed_at GPS audit
//
// Body params:
//   token        — job token (required)
//   target_status — optional: arrived_at_customer|loading|en_route_to_shop|arrived_at_shop
//                  If omitted → advance through all states to 'completed' (legacy)
//   driver_lat, driver_lng — optional: current driver GPS for audit logging
import { getDb } from '../lib/db.js';
import { getDriverPos } from '../lib/redis.js';
import { transitionJob, canTransition } from '../lib/state-machine.js';
import { syncJobToSheets, syncDriverStatusToSheets } from '../lib/sheets-sync.js';
import { rateLimit } from '../lib/rate-limit.js';
import { getPusher } from '../lib/pusher.js';

const PUSHER_ENABLED = !!(process.env.PUSHER_APP_ID && process.env.PUSHER_KEY && process.env.PUSHER_SECRET);

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const { token, target_status, driver_lat, driver_lng } = body;

  if (!token) {
    return Response.json({ ok: false, error: 'token required' }, { status: 400 });
  }

  // Rate limit: 2 per 60s per job token
  const lim = await rateLimit(`complete_rate:${token}`, 2, 60);
  if (!lim.allowed) {
    return Response.json({ ok: false, error: 'Too many requests' }, { status: 429 });
  }

  const sql = getDb();

  const [job] = await sql`
    SELECT status, driver_phone, customer_phone FROM jobs WHERE job_token = ${token}
  `;

  if (!job) {
    // Legacy fallback: job only in job_gps_state
    await sql`
      UPDATE job_gps_state SET status = 'completed', updated_at = NOW()
      WHERE job_token = ${token}
    `.catch(() => {});
    return Response.json({ ok: true, status: 'completed' });
  }

  // ── F8: Intermediate state transition (not final completion) ────────────────
  const intermediateStates = ['arrived_at_customer', 'loading', 'en_route_to_shop', 'arrived_at_shop'];
  if (target_status && intermediateStates.includes(target_status)) {

    // Validate the transition is legal
    if (!canTransition(job.status, target_status)) {
      return Response.json({
        ok: false,
        error: `Cannot transition from '${job.status}' to '${target_status}'`,
      }, { status: 400 });
    }

    await transitionJob(sql, token, target_status, 'driver', {
      driver_lat: driver_lat ?? null,
      driver_lng: driver_lng ?? null,
    });

    // F8: when going en_route_to_shop, update job_gps_state leg
    if (target_status === 'en_route_to_shop') {
      await sql`
        UPDATE job_gps_state SET leg = 'shop', updated_at = NOW()
        WHERE job_token = ${token}
      `.catch(() => {});
    }

    // F8: arrived_at_shop → final completion
    if (target_status === 'arrived_at_shop') {
      return doFinalCompletion(sql, token, job, driver_lat, driver_lng);
    }

    return Response.json({ ok: true, status: target_status });
  }

  // ── Final completion (legacy path or explicit) ──────────────────────────────
  return doFinalCompletion(sql, token, job, driver_lat, driver_lng);
}

async function doFinalCompletion(sql, token, job, driver_lat, driver_lng) {
  // Walk through all intermediate state transitions to reach 'completed'
  const path = transitionPath(job.status);
  for (const nextStatus of path) {
    try {
      await transitionJob(sql, token, nextStatus, 'driver');
    } catch {
      // If a transition fails mid-chain (e.g. already past it), continue
    }
  }

  // Keep job_gps_state in sync
  await sql`
    UPDATE job_gps_state SET status = 'completed', updated_at = NOW()
    WHERE job_token = ${token}
  `.catch(() => {});

  // F8: Store completed_at GPS position from Redis (most current)
  let completedLat = driver_lat ?? null;
  let completedLng = driver_lng ?? null;
  if ((!completedLat || !completedLng) && job.driver_phone) {
    const redisPos = await getDriverPos(job.driver_phone).catch(() => null);
    if (redisPos) { completedLat = redisPos.lat; completedLng = redisPos.lng; }
  }
  if (completedLat && completedLng) {
    await sql`
      UPDATE jobs SET completed_at_lat = ${completedLat}, completed_at_lng = ${completedLng}
      WHERE job_token = ${token}
    `.catch(() => {});
  }

  // Reset driver to available
  if (job.driver_phone) {
    await sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${job.driver_phone}`.catch(() => {});
  }

  // Async Sheets write-behind
  syncJobToSheets({ job_token: token, status: 'completed' }).catch(() => {});
  if (job.driver_phone) {
    syncDriverStatusToSheets(job.driver_phone, 'available').catch(() => {});
  }

  const appUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : 'https://tracking-app-jade-nine.vercel.app';

  // F5: Send rating SMS to both customer AND driver
  if (job.customer_phone || job.driver_phone) {
    const twilioSid  = process.env.TWILIO_ACCOUNT_SID;
    const twilioAuth = process.env.TWILIO_AUTH_TOKEN;
    const twilioFrom = process.env.TWILIO_FROM_NUMBER || '+19166808192';

    if (twilioSid && twilioAuth) {
      // Customer rates driver
      if (job.customer_phone) {
        fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
          method: 'POST',
          headers: {
            'Authorization': 'Basic ' + Buffer.from(`${twilioSid}:${twilioAuth}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            From: twilioFrom,
            To:   job.customer_phone,
            Body: `Thank you for using RoadReady! Rate your driver (1-5 stars): ${appUrl}/rate?token=${token}&side=customer`,
          }).toString(),
        }).catch(() => {});
      }

      // Driver rates customer (F5)
      if (job.driver_phone) {
        fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
          method: 'POST',
          headers: {
            'Authorization': 'Basic ' + Buffer.from(`${twilioSid}:${twilioAuth}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            From: twilioFrom,
            To:   job.driver_phone,
            Body: `Rate your customer: ${appUrl}/rate?token=${token}&side=driver`,
          }).toString(),
        }).catch(() => {});
      }
    }
  }

  // Fire Pusher event so admin dashboard instantly updates
  if (PUSHER_ENABLED) {
    try {
      await getPusher().trigger('admin-jobs', 'job-completed', {
        job_token: token,
        status: 'completed',
      });
    } catch {}
  }

  return Response.json({ ok: true, status: 'completed' });
}

// Returns the sequence of transitions needed to reach 'completed' from a given status
function transitionPath(current) {
  // F8: full two-leg chain
  const chain = [
    'offered', 'accepted',
    'en_route_to_customer', 'arrived_at_customer',
    'loading', 'en_route_to_shop', 'arrived_at_shop',
    'completed',
  ];

  // Backward-compat: map old states to new
  const normalized = current === 'en_route' ? 'en_route_to_customer'
                   : current === 'arrived'   ? 'arrived_at_customer'
                   : current;

  const start = chain.indexOf(normalized);
  if (start === -1) return ['completed']; // unknown state → just complete
  return chain.slice(start + 1);
}
