// /api/stream — Short-lived SSE for customer tracking + driver job notifications (Phase 3)
// Vercel Hobby has 10s function timeout — we run for 8s then close.
// EventSource auto-reconnects, giving ~8 req/min vs 40 req/min from 1.5s polling.
//
// ?type=track&token=JOB_TOKEN         → customer tracking stream
// ?type=jobs&driver_id=PHONE&auth=JWT → driver job notification stream
import { getDb } from '../lib/db.js';
import { getDriverPos } from '../lib/redis.js';
import jwt from 'jsonwebtoken';

const STREAM_DURATION_MS = 8000;  // 8s window, then client auto-reconnects
const POLL_INTERVAL_MS   = 1000;  // check for changes every 1s inside the window

export async function GET(request) {
  const url    = new URL(request.url);
  const type   = url.searchParams.get('type');

  if (type === 'track') return trackStream(url);
  if (type === 'jobs')  return jobsStream(url);
  return Response.json({ ok: false, error: 'type must be track or jobs' }, { status: 400 });
}

// ── Customer tracking stream ─────────────────────────────────────────────────
async function trackStream(url) {
  const token = url.searchParams.get('token');
  if (!token) return Response.json({ ok: false, error: 'token required' }, { status: 400 });

  const { readable, writable } = new TransformStream();
  const writer  = writable.getWriter();
  const encoder = new TextEncoder();

  const send = async (data) => {
    try {
      await writer.write(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
    } catch {}
  };

  // Run async polling loop inside the 8s window
  (async () => {
    try {
      const sql      = getDb();
      const deadline = Date.now() + STREAM_DURATION_MS;
      let lastHash   = '';

      while (Date.now() < deadline) {
        try {
          const [job] = await sql`
            SELECT g.status, g.driver_id, g.driver_name, g.driver_phone,
                   g.eta_minutes, g.issue_type, g.customer_lat, g.customer_lng,
                   g.driver_lat, g.driver_lng,
                   g.destination_lat, g.destination_lng, g.destination_name, g.leg,
                   j.status AS job_status
            FROM job_gps_state g
            LEFT JOIN jobs j ON j.job_token = g.job_token
            WHERE g.job_token = ${token}
          `;

          if (job) {
            const redisPos = await getDriverPos(job.driver_id);
            // Use jobs table status as authoritative (has F8 states); fall back to gps_state
            const authStatus = job.job_status ?? job.status;
            const state = {
              ok:               true,
              status:           authStatus,
              lat:              redisPos?.lat ?? (job.driver_lat  ? parseFloat(job.driver_lat)  : null),
              lng:              redisPos?.lng ?? (job.driver_lng  ? parseFloat(job.driver_lng)  : null),
              customer_lat:     job.customer_lat ? parseFloat(job.customer_lat) : null,
              customer_lng:     job.customer_lng ? parseFloat(job.customer_lng) : null,
              driver_name:      job.driver_name,
              driver_phone:     job.driver_phone,
              eta_minutes:      job.eta_minutes,
              issue_type:       job.issue_type,
              // F8: destination + leg for two-leg journey
              destination_lat:  job.destination_lat  ? parseFloat(job.destination_lat)  : null,
              destination_lng:  job.destination_lng  ? parseFloat(job.destination_lng)  : null,
              destination_name: job.destination_name ?? null,
              leg:              job.leg ?? 'pickup',
            };

            const hash = `${state.lat},${state.lng},${state.status},${state.leg}`;
            if (hash !== lastHash) {
              await send(state);
              lastHash = hash;
            }

            if (authStatus === 'completed' || authStatus === 'arrived_at_shop') break;
          }
        } catch {}

        await sleep(POLL_INTERVAL_MS);
      }
    } catch {}

    try { await writer.close(); } catch {}
  })();

  return new Response(readable, {
    headers: {
      'Content-Type':     'text/event-stream',
      'Cache-Control':    'no-cache',
      'Connection':       'keep-alive',
      'X-Accel-Buffering':'no',
    },
  });
}

// ── Driver job notifications stream ─────────────────────────────────────────
async function jobsStream(url) {
  const driverId = url.searchParams.get('driver_id');
  const authToken = url.searchParams.get('auth');

  // Verify JWT
  let decoded;
  try {
    decoded = jwt.verify(authToken, process.env.JWT_SECRET);
  } catch {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  // Always use JWT driver_id to prevent spoofing; fall back to URL param only if absent
  const resolvedDriverId = decoded.driver_id || driverId;
  if (!resolvedDriverId) return Response.json({ ok: false, error: 'driver_id required' }, { status: 400 });
  const cid = decoded.company_id ?? null;

  const { readable, writable } = new TransformStream();
  const writer  = writable.getWriter();
  const encoder = new TextEncoder();

  const send = async (data) => {
    try {
      await writer.write(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
    } catch {}
  };

  (async () => {
    try {
      const sql      = getDb();
      const deadline = Date.now() + STREAM_DURATION_MS;
      let lastToken  = '';

      while (Date.now() < deadline) {
        try {
          // Check jobs table first (Phase 2 state machine)
          const [pending] = await (cid
            ? sql`
                SELECT job_token, customer_lat, customer_lng, eta_minutes, issue_type, urgency, status
                FROM jobs
                WHERE driver_phone = ${resolvedDriverId} AND company_id = ${cid} AND status = 'offered'
                ORDER BY created_at DESC LIMIT 1
              `
            : sql`
                SELECT job_token, customer_lat, customer_lng, eta_minutes, issue_type, urgency, status
                FROM jobs
                WHERE driver_phone = ${resolvedDriverId} AND status = 'offered'
                ORDER BY created_at DESC LIMIT 1
              `
          ).catch(() => []);

          const [active] = await (cid
            ? sql`
                SELECT job_token, status FROM jobs
                WHERE driver_phone = ${resolvedDriverId} AND company_id = ${cid}
                  AND status IN ('accepted','en_route','arrived',
                                 'en_route_to_customer','arrived_at_customer',
                                 'loading','en_route_to_shop','arrived_at_shop')
                ORDER BY created_at DESC LIMIT 1
              `
            : sql`
                SELECT job_token, status FROM jobs
                WHERE driver_phone = ${resolvedDriverId}
                  AND status IN ('accepted','en_route','arrived',
                                 'en_route_to_customer','arrived_at_customer',
                                 'loading','en_route_to_shop','arrived_at_shop')
                ORDER BY created_at DESC LIMIT 1
              `
          ).catch(() => []);

          if (active && active.job_token !== lastToken) {
            lastToken = active.job_token;
            await send({ type: 'active_job', job_token: active.job_token, status: active.status });
          } else if (pending && pending.job_token !== lastToken) {
            lastToken = pending.job_token;
            await send({ type: 'new_job', ...pending });
          }
        } catch {}

        await sleep(POLL_INTERVAL_MS);
      }
    } catch {}

    try { await writer.close(); } catch {}
  })();

  return new Response(readable, {
    headers: {
      'Content-Type':     'text/event-stream',
      'Cache-Control':    'no-cache',
      'Connection':       'keep-alive',
      'X-Accel-Buffering':'no',
    },
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
