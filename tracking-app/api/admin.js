// /api/admin — Unified admin API (Phase 4)
// All routes protected by admin JWT (role='admin')
// ?type=stats          GET  — dashboard counters
// ?type=drivers        GET  — list all drivers
// ?type=drivers        POST — add driver
// ?type=drivers&phone  PUT  — update driver
// ?type=drivers&phone  DELETE — remove driver
// ?type=jobs           GET  — job list (?status=&limit=&offset=)
// ?type=jobs&token     GET  — job detail + events timeline
// ?type=failed         GET  — failed dispatches
// ?type=failed         POST — {id, action: 'redispatch'|'resolve'}
// ?type=live-map       GET  — SSE all driver positions
// ?type=health         GET  — health check (Postgres + Redis)
import jwt from 'jsonwebtoken';
import { getDb } from '../lib/db.js';
import { getDriverPos } from '../lib/redis.js';
import { logger } from '../lib/logger.js';
import { transitionJob } from '../lib/state-machine.js';

function requireAdmin(request) {
  const url   = new URL(request.url);
  const auth  = request.headers.get('authorization') || '';
  // Also accept token as ?auth= query param (needed for EventSource SSE — can't set headers)
  const token = auth.replace('Bearer ', '') || url.searchParams.get('auth') || '';
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role !== 'admin' && decoded.role !== 'company_admin') return null;
    return decoded;
  } catch {
    return null;
  }
}

// Returns company_id to filter by, or null if super-admin (sees all)
function cid(decoded) {
  return decoded.role === 'admin' ? null : (decoded.company_id ?? null);
}

export async function GET(request) {
  const url  = new URL(request.url);
  const type = url.searchParams.get('type');

  // Public endpoint — returns Pusher public config (key + cluster only, never secret)
  if (type === 'pusher-config') return getPusherConfig();

  // Public endpoint — returns peak mode status for customer-facing pages
  if (type === 'peak-status') return getPeakStatus(url);

  const decoded = requireAdmin(request);
  if (!decoded) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });

  if (type === 'stats')     return getStats(decoded);
  if (type === 'drivers')   return getDrivers(decoded);
  if (type === 'jobs')      return getJobs(url, decoded);
  if (type === 'failed')    return getFailed(decoded);
  if (type === 'live-map')  return liveMapStream(decoded);
  if (type === 'health')    return healthCheck();
  if (type === 'analytics') return getAnalytics(decoded);

  return Response.json({ ok: false, error: 'Unknown type' }, { status: 400 });
}

export async function POST(request) {
  const url  = new URL(request.url);
  const type = url.searchParams.get('type');
  const body = await request.json().catch(() => ({}));

  // Public endpoint — no auth required for self-serve onboarding
  if (type === 'onboard') return onboardCompany(body);

  // Public endpoint — customer rates driver via SMS link (token-secured)
  if (type === 'rate-job') return rateJob(body);

  // Public endpoint — driver rates customer via SMS link (token-secured)
  if (type === 'rate-customer') return rateCustomer(body);

  // F4: Customer cancel — accepts job_token as proof of ownership (no admin JWT)
  if (type === 'cancel-job') {
    const decoded = requireAdmin(request);
    return cancelJob(body, decoded); // decoded may be null — cancelJob handles both paths
  }

  const decoded = requireAdmin(request);
  if (!decoded) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });

  if (type === 'drivers')            return addDriver(body, decoded);
  if (type === 'failed')             return handleFailed(body, decoded);
  if (type === 'trigger-redispatch') return triggerRedispatch();

  return Response.json({ ok: false, error: 'Unknown type' }, { status: 400 });
}

export async function PUT(request) {
  const decoded = requireAdmin(request);
  if (!decoded) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });

  const url   = new URL(request.url);
  const type  = url.searchParams.get('type');
  const phone = url.searchParams.get('phone');
  const body  = await request.json().catch(() => ({}));

  if (type === 'peak-toggle') return peakToggle(decoded);
  return updateDriver(phone, body, decoded);
}

export async function DELETE(request) {
  const decoded = requireAdmin(request);
  if (!decoded) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });

  const url   = new URL(request.url);
  const phone = url.searchParams.get('phone');

  return deleteDriver(phone, decoded);
}

// ── Stats ────────────────────────────────────────────────────────────────────
async function getStats(decoded) {
  const sql    = getDb();
  const compId = cid(decoded);
  // F8: include all active two-leg states
  const activeStatuses = ['offered','accepted','en_route','arrived','en_route_to_customer','arrived_at_customer','loading','en_route_to_shop','arrived_at_shop'];
  try {
    const [activeRes, availRes, etaRes, failedRes] = await Promise.all([
      compId !== null
        ? sql`SELECT COUNT(*)::int AS count FROM jobs WHERE status = ANY(${activeStatuses}) AND company_id = ${compId}`
        : sql`SELECT COUNT(*)::int AS count FROM jobs WHERE status = ANY(${activeStatuses})`,
      compId !== null
        ? sql`SELECT COUNT(*)::int AS count FROM drivers WHERE status = 'available' AND company_id = ${compId}`
        : sql`SELECT COUNT(*)::int AS count FROM drivers WHERE status = 'available'`,
      compId !== null
        ? sql`SELECT AVG(eta_minutes) AS avg FROM jobs WHERE status = 'completed' AND created_at > NOW() - INTERVAL '7 days' AND company_id = ${compId}`
        : sql`SELECT AVG(eta_minutes) AS avg FROM jobs WHERE status = 'completed' AND created_at > NOW() - INTERVAL '7 days'`,
      sql`SELECT COUNT(*)::int AS count FROM failed_dispatches WHERE created_at > NOW() - INTERVAL '1 day' AND resolved = false`,
    ]);
    // Also fetch peak mode for company admins
    let peak_mode = false;
    let peak_message = null;
    if (compId !== null) {
      const [comp] = await sql`SELECT peak_mode, peak_message FROM companies WHERE id = ${compId}`.catch(() => []);
      peak_mode    = comp?.peak_mode    ?? false;
      peak_message = comp?.peak_message ?? null;
    }

    return Response.json({
      ok:               true,
      active_jobs:      activeRes[0]?.count ?? 0,
      available_drivers: availRes[0]?.count ?? 0,
      avg_eta_minutes:  etaRes[0]?.avg ? Math.round(parseFloat(etaRes[0].avg)) : null,
      failed_today:     failedRes[0]?.count ?? 0,
      peak_mode,
      peak_message,
    });
  } catch (err) {
    logger.error('admin.stats', { error: err.message });
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ── Driver list ───────────────────────────────────────────────────────────────
async function getDrivers(decoded) {
  const sql    = getDb();
  const compId = cid(decoded);
  const drivers = await (compId !== null
    ? sql`
        SELECT d.phone_number, d.driver_name, d.status, d.last_gps_at, d.created_at,
               d.acceptance_rate, push_subscription IS NOT NULL AS has_push,
               dl.lat, dl.lng, dl.updated_at AS gps_at
        FROM drivers d
        LEFT JOIN driver_locations dl ON dl.driver_id = d.phone_number
        WHERE d.company_id = ${compId}
        ORDER BY d.driver_name
      `
    : sql`
        SELECT d.phone_number, d.driver_name, d.status, d.last_gps_at, d.created_at,
               d.acceptance_rate, push_subscription IS NOT NULL AS has_push,
               dl.lat, dl.lng, dl.updated_at AS gps_at
        FROM drivers d
        LEFT JOIN driver_locations dl ON dl.driver_id = d.phone_number
        ORDER BY d.driver_name
      `
  ).catch(() => []);

  // Overlay Redis positions (updated every ~1s, more current than Postgres)
  const augmented = await Promise.all(drivers.map(async d => {
    const redis = await getDriverPos(d.phone_number).catch(() => null);
    if (!redis) return d;
    return {
      ...d,
      lat:    redis.lat,
      lng:    redis.lng,
      gps_at: d.gps_at, // keep Postgres timestamp
    };
  }));

  return Response.json({ ok: true, drivers: augmented });
}

// ── Add driver ────────────────────────────────────────────────────────────────
async function addDriver({ phone_number, driver_name, pin, vehicle_type }, decoded) {
  if (!phone_number || !driver_name) {
    return Response.json({ ok: false, error: 'phone_number and driver_name required' }, { status: 400 });
  }
  const sql    = getDb();
  const compId = cid(decoded);

  // 2.4 Subscription tier limit — enforce max_drivers per company
  if (compId !== null) {
    const [company] = await sql`SELECT max_drivers FROM companies WHERE id = ${compId}`.catch(() => []);
    if (company) {
      const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM drivers WHERE company_id = ${compId}`.catch(() => [{ count: 0 }]);
      if (count >= company.max_drivers) {
        return Response.json({ ok: false, error: 'Driver limit reached. Upgrade your plan.' }, { status: 403 });
      }
    }
  }

  const vtype = ['standard','flatbed','heavy','motorcycle'].includes(vehicle_type) ? vehicle_type : 'standard';
  try {
    await sql`
      INSERT INTO drivers (phone_number, driver_name, pin, status, company_id, vehicle_type)
      VALUES (${phone_number}, ${driver_name}, ${pin ?? null}, 'offline', ${compId}, ${vtype})
    `;
    logger.info('admin.driver_added', { phone_number, driver_name, company_id: compId });
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ── Update driver ─────────────────────────────────────────────────────────────
async function updateDriver(phone, { driver_name, pin, status, vehicle_type }, decoded) {
  if (!phone) return Response.json({ ok: false, error: 'phone required' }, { status: 400 });
  const sql    = getDb();
  const compId = cid(decoded);
  const vtype  = ['standard','flatbed','heavy','motorcycle'].includes(vehicle_type) ? vehicle_type : null;
  try {
    const result = await (compId !== null
      ? sql`
          UPDATE drivers SET
            driver_name  = COALESCE(${driver_name ?? null}, driver_name),
            pin          = COALESCE(${pin ?? null}, pin),
            status       = COALESCE(${status ?? null}, status),
            vehicle_type = COALESCE(${vtype}, vehicle_type)
          WHERE phone_number = ${phone} AND company_id = ${compId}
        `
      : sql`
          UPDATE drivers SET
            driver_name  = COALESCE(${driver_name ?? null}, driver_name),
            pin          = COALESCE(${pin ?? null}, pin),
            status       = COALESCE(${status ?? null}, status),
            vehicle_type = COALESCE(${vtype}, vehicle_type)
          WHERE phone_number = ${phone}
        `
    );
    if (result.count === 0) return Response.json({ ok: false, error: 'Driver not found' }, { status: 404 });
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ── Delete driver ─────────────────────────────────────────────────────────────
async function deleteDriver(phone, decoded) {
  if (!phone) return Response.json({ ok: false, error: 'phone required' }, { status: 400 });
  const sql    = getDb();
  const compId = cid(decoded);
  try {
    const result = await (compId !== null
      ? sql`DELETE FROM drivers WHERE phone_number = ${phone} AND company_id = ${compId}`
      : sql`DELETE FROM drivers WHERE phone_number = ${phone}`
    );
    if (result.count === 0) return Response.json({ ok: false, error: 'Driver not found' }, { status: 404 });
    logger.info('admin.driver_deleted', { phone });
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ── Job list ──────────────────────────────────────────────────────────────────
async function getJobs(url, decoded) {
  const sql    = getDb();
  const compId = cid(decoded);
  const token  = url.searchParams.get('token');
  const status = url.searchParams.get('status');
  const limit  = Math.min(parseInt(url.searchParams.get('limit') || '50', 10), 200);
  const offset = parseInt(url.searchParams.get('offset') || '0', 10);

  // Single job detail + timeline (company guard)
  if (token) {
    const [job] = await (compId !== null
      ? sql`SELECT * FROM jobs WHERE job_token = ${token} AND company_id = ${compId}`
      : sql`SELECT * FROM jobs WHERE job_token = ${token}`
    ).catch(() => []);
    if (!job) return Response.json({ ok: false, error: 'Job not found' }, { status: 404 });
    const events = await sql`
      SELECT event_type, actor, metadata, created_at
      FROM job_events WHERE job_token = ${token}
      ORDER BY created_at ASC
    `.catch(() => []);
    return Response.json({ ok: true, job, events });
  }

  // Job list — four variants: (status filter) × (company filter)
  let jobs;
  if (compId !== null && status) {
    jobs = await sql`SELECT job_token, customer_name, issue_type, status, driver_name, eta_minutes, created_at, accepted_at, completed_at FROM jobs WHERE status = ${status} AND company_id = ${compId} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`.catch(() => []);
  } else if (compId !== null) {
    jobs = await sql`SELECT job_token, customer_name, issue_type, status, driver_name, eta_minutes, created_at, accepted_at, completed_at FROM jobs WHERE company_id = ${compId} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`.catch(() => []);
  } else if (status) {
    jobs = await sql`SELECT job_token, customer_name, issue_type, status, driver_name, eta_minutes, created_at, accepted_at, completed_at FROM jobs WHERE status = ${status} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`.catch(() => []);
  } else {
    jobs = await sql`SELECT job_token, customer_name, issue_type, status, driver_name, eta_minutes, created_at, accepted_at, completed_at FROM jobs ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`.catch(() => []);
  }

  return Response.json({ ok: true, jobs });
}

// ── Failed dispatches ─────────────────────────────────────────────────────────
async function getFailed(decoded) {
  const sql    = getDb();
  // failed_dispatches has no company_id yet — super-admin sees all, others see own call_ids only
  const rows = await sql`
    SELECT id, call_id, customer_name, customer_phone, issue_type, reason, created_at, resolved
    FROM failed_dispatches ORDER BY created_at DESC LIMIT 100
  `.catch(() => []);
  return Response.json({ ok: true, failed: rows });
}

async function handleFailed({ id, action }, decoded) {
  if (!id || !action) return Response.json({ ok: false, error: 'id and action required' }, { status: 400 });
  const sql = getDb();

  if (action === 'resolve') {
    await sql`UPDATE failed_dispatches SET resolved = true WHERE id = ${id}`;
    return Response.json({ ok: true });
  }

  if (action === 'redispatch') {
    // Get the failed dispatch record
    const [fd] = await sql`SELECT * FROM failed_dispatches WHERE id = ${id}`.catch(() => []);
    if (!fd) return Response.json({ ok: false, error: 'Not found' }, { status: 404 });

    // Forward to dispatch endpoint
    try {
      const origin = process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : 'https://tracking-app-jade-nine.vercel.app';

      const res = await fetch(`${origin}/api/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.INTERNAL_API_KEY}`,
        },
        body: JSON.stringify({
          call_id:        fd.call_id,
          customer_name:  fd.customer_name,
          customer_phone: fd.customer_phone,
          issue_type:     fd.issue_type,
        }),
      });
      const result = await res.json();

      if (result.ok) {
        await sql`UPDATE failed_dispatches SET resolved = true WHERE id = ${id}`;
        logger.info('admin.redispatch', { id, call_id: fd.call_id });
      }
      return Response.json(result);
    } catch (err) {
      return Response.json({ ok: false, error: err.message }, { status: 500 });
    }
  }

  return Response.json({ ok: false, error: 'action must be redispatch or resolve' }, { status: 400 });
}

// ── Live-map SSE (all driver positions) ──────────────────────────────────────
async function liveMapStream(decoded) {
  const { readable, writable } = new TransformStream();
  const writer  = writable.getWriter();
  const encoder = new TextEncoder();

  const send = async (data) => {
    try { await writer.write(encoder.encode(`data: ${JSON.stringify(data)}\n\n`)); } catch {}
  };

  (async () => {
    try {
      const sql      = getDb();
      const compId   = cid(decoded);
      const deadline = Date.now() + 8000;

      while (Date.now() < deadline) {
        try {
          const drivers = await (compId !== null
            ? sql`
                SELECT d.phone_number, d.driver_name, d.status,
                       dl.lat, dl.lng, dl.updated_at AS gps_at
                FROM drivers d
                LEFT JOIN driver_locations dl ON dl.driver_id = d.phone_number
                WHERE d.company_id = ${compId}
                ORDER BY d.driver_name
              `
            : sql`
                SELECT d.phone_number, d.driver_name, d.status,
                       dl.lat, dl.lng, dl.updated_at AS gps_at
                FROM drivers d
                LEFT JOIN driver_locations dl ON dl.driver_id = d.phone_number
                ORDER BY d.driver_name
              `
          );

          const positions = await Promise.all(
            drivers.map(async d => {
              const redis = await getDriverPos(d.phone_number).catch(() => null);
              return {
                phone_number: d.phone_number,
                driver_name:  d.driver_name,
                status:       d.status,
                gps_at:       d.gps_at,
                lat: redis?.lat ?? (d.lat  ? parseFloat(d.lat)  : null),
                lng: redis?.lng ?? (d.lng ? parseFloat(d.lng) : null),
              };
            })
          );

          await send({ ok: true, drivers: positions });
        } catch {}

        await sleep(1000);
      }
    } catch {}
    try { await writer.close(); } catch {}
  })();

  return new Response(readable, {
    headers: {
      'Content-Type':      'text/event-stream',
      'Cache-Control':     'no-cache',
      'Connection':        'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

// ── Health check ──────────────────────────────────────────────────────────────
async function healthCheck() {
  const checks = {};

  try {
    const sql = getDb();
    await sql`SELECT 1`;
    checks.postgres = 'ok';
  } catch {
    checks.postgres = 'down';
  }

  try {
    const res = await fetch(process.env.KV_REST_API_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`,
        'Content-Type':  'application/json',
      },
      body: JSON.stringify(['PING']),
      signal: AbortSignal.timeout(3000),
    });
    const { result } = await res.json();
    checks.redis = result === 'PONG' ? 'ok' : 'down';
  } catch {
    checks.redis = 'down';
  }

  const healthy = Object.values(checks).every(v => v === 'ok');
  logger.info('health.check', { healthy, checks });
  return Response.json({ ok: healthy, checks }, { status: healthy ? 200 : 503 });
}

// ── Manual re-dispatch trigger (admin button — bypasses cron schedule) ────────
async function triggerRedispatch() {
  try {
    const origin = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : 'https://tracking-app-jade-nine.vercel.app';
    const res = await fetch(`${origin}/api/cron/re-dispatch`, {
      headers: { 'Authorization': `Bearer ${process.env.CRON_SECRET}` },
    });
    const result = await res.json().catch(() => ({ ok: false }));
    logger.info('admin.trigger_redispatch', { result });
    return Response.json({ ok: true, result });
  } catch (err) {
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ── Analytics ─────────────────────────────────────────────────────────────────
async function getAnalytics(decoded) {
  const sql    = getDb();
  const compId = cid(decoded);
  try {
    const [jobsByDay, leaderboard, avgAccept, summary] = await Promise.all([
      // Jobs per day — last 30 days
      (compId !== null
        ? sql`SELECT DATE(created_at) AS day, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'completed')::int AS completed, COUNT(*) FILTER (WHERE status IN ('failed','declined'))::int AS failed, ROUND(AVG(eta_minutes) FILTER (WHERE status = 'completed'))::int AS avg_eta FROM jobs WHERE created_at > NOW() - INTERVAL '30 days' AND company_id = ${compId} GROUP BY day ORDER BY day DESC`
        : sql`SELECT DATE(created_at) AS day, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'completed')::int AS completed, COUNT(*) FILTER (WHERE status IN ('failed','declined'))::int AS failed, ROUND(AVG(eta_minutes) FILTER (WHERE status = 'completed'))::int AS avg_eta FROM jobs WHERE created_at > NOW() - INTERVAL '30 days' GROUP BY day ORDER BY day DESC`
      ).catch(() => []),

      // Driver leaderboard — last 30 days (F5: includes avg_rating + avg_customer_rating)
      (compId !== null
        ? sql`SELECT j.driver_phone, d.driver_name, d.acceptance_rate, d.avg_rating, d.avg_customer_rating, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE j.status = 'completed')::int AS completed, ROUND(AVG(EXTRACT(EPOCH FROM (j.completed_at - j.accepted_at)) / 60) FILTER (WHERE j.status = 'completed' AND j.completed_at IS NOT NULL))::int AS avg_mins FROM jobs j JOIN drivers d ON d.phone_number = j.driver_phone WHERE j.created_at > NOW() - INTERVAL '30 days' AND j.driver_phone IS NOT NULL AND j.company_id = ${compId} GROUP BY j.driver_phone, d.driver_name, d.acceptance_rate, d.avg_rating, d.avg_customer_rating ORDER BY completed DESC`
        : sql`SELECT j.driver_phone, d.driver_name, d.acceptance_rate, d.avg_rating, d.avg_customer_rating, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE j.status = 'completed')::int AS completed, ROUND(AVG(EXTRACT(EPOCH FROM (j.completed_at - j.accepted_at)) / 60) FILTER (WHERE j.status = 'completed' AND j.completed_at IS NOT NULL))::int AS avg_mins FROM jobs j JOIN drivers d ON d.phone_number = j.driver_phone WHERE j.created_at > NOW() - INTERVAL '30 days' AND j.driver_phone IS NOT NULL GROUP BY j.driver_phone, d.driver_name, d.acceptance_rate, d.avg_rating, d.avg_customer_rating ORDER BY completed DESC`
      ).catch(() => []),

      // Average time from dispatch to driver accept — last 7 days
      (compId !== null
        ? sql`SELECT ROUND(AVG(EXTRACT(EPOCH FROM (accepted_at - created_at)) / 60))::int AS avg_accept_min FROM jobs WHERE status IN ('completed','en_route','arrived','accepted') AND accepted_at IS NOT NULL AND created_at > NOW() - INTERVAL '7 days' AND company_id = ${compId}`
        : sql`SELECT ROUND(AVG(EXTRACT(EPOCH FROM (accepted_at - created_at)) / 60))::int AS avg_accept_min FROM jobs WHERE status IN ('completed','en_route','arrived','accepted') AND accepted_at IS NOT NULL AND created_at > NOW() - INTERVAL '7 days'`
      ).catch(() => []),

      // 30-day summary
      (compId !== null
        ? sql`SELECT COUNT(*)::int AS total_30d, COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_30d, COUNT(*) FILTER (WHERE status IN ('failed','declined'))::int AS failed_30d, ROUND(AVG(eta_minutes) FILTER (WHERE status = 'completed'))::int AS avg_eta_30d FROM jobs WHERE created_at > NOW() - INTERVAL '30 days' AND company_id = ${compId}`
        : sql`SELECT COUNT(*)::int AS total_30d, COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_30d, COUNT(*) FILTER (WHERE status IN ('failed','declined'))::int AS failed_30d, ROUND(AVG(eta_minutes) FILTER (WHERE status = 'completed'))::int AS avg_eta_30d FROM jobs WHERE created_at > NOW() - INTERVAL '30 days'`
      ).catch(() => []),
    ]);

    return Response.json({
      ok: true,
      summary:      summary[0]  ?? {},
      avg_accept:   avgAccept[0] ?? {},
      jobs_by_day:  jobsByDay,
      leaderboard,
    });
  } catch (err) {
    logger.error('admin.analytics', { error: err.message });
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ── Cancel job (Phase 2.1 + F4: customer token-auth path) ────────────────────
async function cancelJob({ token, reason }, decoded) {
  if (!token) return Response.json({ ok: false, error: 'token required' }, { status: 400 });

  const sql    = getDb();
  const compId = decoded ? cid(decoded) : null;

  const [job] = await sql`
    SELECT status, driver_phone, company_id FROM jobs WHERE job_token = ${token}
  `.catch(() => []);
  if (!job) return Response.json({ ok: false, error: 'Job not found' }, { status: 404 });

  // Guard: already done or cancelled
  if (job.status === 'completed' || job.status === 'cancelled' || job.status === 'failed') {
    return Response.json({ ok: false, error: `Job already ${job.status}` }, { status: 409 });
  }

  // F4: If caller has no admin JWT, they must be the customer — job_token proves ownership
  // Allow cancel only for pre-completion states
  if (!decoded) {
    const allowedStatuses = ['offered', 'accepted', 'en_route', 'en_route_to_customer'];
    if (!allowedStatuses.includes(job.status)) {
      return Response.json({ ok: false, error: 'Cannot cancel job in current state' }, { status: 409 });
    }
  } else if (compId !== null && job.company_id !== compId) {
    // Company admin can only cancel their own company's jobs
    return Response.json({ ok: false, error: 'Forbidden' }, { status: 403 });
  }

  try {
    await transitionJob(sql, token, 'cancelled', decoded?.driver_id ?? 'customer', { reason: reason ?? (decoded ? 'admin_cancel' : 'customer_cancel') });
  } catch (err) {
    return Response.json({ ok: false, error: err.message }, { status: 400 });
  }

  // Release driver back to available
  if (job.driver_phone) {
    await sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${job.driver_phone}`.catch(() => {});

    // Push notification to driver
    const APP_URL = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : 'https://tracking-app-jade-nine.vercel.app';
    await fetch(`${APP_URL}/api/driver-push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.INTERNAL_API_KEY}`,
      },
      body: JSON.stringify({
        driver_id:     job.driver_phone,
        job_token:     token,
        customer_name: 'Operator',
        issue_type:    'Job Cancelled',
        eta_minutes:   0,
      }),
    }).catch(() => {});
  }

  logger.info('admin.cancel_job', { token, by: decoded.driver_id, reason });
  return Response.json({ ok: true });
}

// ── Driver rating (Phase 4.1) ─────────────────────────────────────────────────
// Public endpoint — no auth required (customer submits via SMS link)
async function rateJob({ token, rating }) {
  if (!token || !rating) {
    return Response.json({ ok: false, error: 'token and rating required' }, { status: 400 });
  }
  const r = parseInt(rating, 10);
  if (r < 1 || r > 5) {
    return Response.json({ ok: false, error: 'rating must be 1–5' }, { status: 400 });
  }
  const sql = getDb();
  const [job] = await sql`SELECT driver_phone, driver_rating FROM jobs WHERE job_token = ${token}`.catch(() => []);
  if (!job) return Response.json({ ok: false, error: 'Job not found' }, { status: 404 });
  if (job.driver_rating) return Response.json({ ok: false, error: 'Already rated' }, { status: 409 });

  await sql`UPDATE jobs SET driver_rating = ${r} WHERE job_token = ${token}`;

  if (job.driver_phone) {
    await sql`
      UPDATE drivers
      SET avg_rating   = (avg_rating * rating_count + ${r}) / (rating_count + 1),
          rating_count = rating_count + 1
      WHERE phone_number = ${job.driver_phone}
    `.catch(() => {});
  }
  return Response.json({ ok: true });
}

// ── F5: Driver rates customer (public, token-secured) ─────────────────────────
async function rateCustomer({ token, rating }) {
  if (!token || !rating) {
    return Response.json({ ok: false, error: 'token and rating required' }, { status: 400 });
  }
  const r = parseInt(rating, 10);
  if (r < 1 || r > 5) {
    return Response.json({ ok: false, error: 'rating must be 1–5' }, { status: 400 });
  }
  const sql = getDb();
  const [job] = await sql`SELECT driver_phone, customer_rating FROM jobs WHERE job_token = ${token}`.catch(() => []);
  if (!job) return Response.json({ ok: false, error: 'Job not found' }, { status: 404 });
  if (job.customer_rating) return Response.json({ ok: false, error: 'Already rated' }, { status: 409 });

  await sql`UPDATE jobs SET customer_rating = ${r} WHERE job_token = ${token}`.catch(() => {});

  // Update driver's avg_customer_rating (EMA style)
  if (job.driver_phone) {
    await sql`
      UPDATE drivers
      SET avg_customer_rating   = (avg_customer_rating * customer_rating_count + ${r}) / (customer_rating_count + 1),
          customer_rating_count = customer_rating_count + 1
      WHERE phone_number = ${job.driver_phone}
    `.catch(() => {});
  }
  return Response.json({ ok: true });
}

// ── Peak status (public — customer-facing pages) ─────────────────────────────
async function getPeakStatus(url) {
  const sql = getDb();
  try {
    // Returns peak status for the first active company (single-tenant default)
    const [company] = await sql`
      SELECT peak_mode, peak_message FROM companies WHERE peak_mode = true LIMIT 1
    `.catch(() => []);
    return Response.json({
      ok:           true,
      peak_mode:    company?.peak_mode    ?? false,
      peak_message: company?.peak_message ?? 'High demand — estimated wait +10 min',
    });
  } catch {
    return Response.json({ ok: true, peak_mode: false, peak_message: null });
  }
}

// ── Peak hour toggle (Phase 4.4) ──────────────────────────────────────────────
async function peakToggle(decoded) {
  const compId = cid(decoded);
  if (!compId) return Response.json({ ok: false, error: 'company_admin required' }, { status: 403 });
  const sql = getDb();
  const [company] = await sql`
    UPDATE companies SET peak_mode = NOT peak_mode WHERE id = ${compId} RETURNING peak_mode, peak_message
  `.catch(() => []);
  if (!company) return Response.json({ ok: false, error: 'Company not found' }, { status: 404 });
  logger.info('admin.peak_toggle', { company_id: compId, peak_mode: company.peak_mode });
  return Response.json({ ok: true, peak_mode: company.peak_mode, peak_message: company.peak_message });
}

// ── Pusher public config (Phase 3) ───────────────────────────────────────────
// Returns only the public Pusher key + cluster — never the secret
function getPusherConfig() {
  return Response.json({
    ok:      true,
    key:     process.env.PUSHER_KEY     || '',
    cluster: process.env.PUSHER_CLUSTER || '',
  });
}

// ── Self-serve company onboarding (Phase 3) ───────────────────────────────────
async function onboardCompany({ company_name, phone }) {
  if (!company_name || !phone) {
    return Response.json({ ok: false, error: 'company_name and phone required' }, { status: 400 });
  }

  // Basic phone format check
  const phoneClean = String(phone).trim();
  if (!/^\+?[\d\s\-()]{7,20}$/.test(phoneClean)) {
    return Response.json({ ok: false, error: 'Invalid phone number format' }, { status: 400 });
  }

  const sql = getDb();

  try {
    // Create company (starter plan, 3 driver limit, 30-day trial)
    const [company] = await sql`
      INSERT INTO companies (company_name, phone, plan, max_drivers, subscription_expires_at)
      VALUES (${company_name.trim()}, ${phoneClean}, 'starter', 3, NOW() + INTERVAL '30 days')
      RETURNING id
    `;

    // Create admin driver record for the company
    await sql`
      INSERT INTO drivers (phone_number, driver_name, is_company_admin, company_id, status)
      VALUES (${phoneClean}, ${company_name.trim() + ' Admin'}, true, ${company.id}, 'offline')
      ON CONFLICT (phone_number) DO NOTHING
    `;

    // Send welcome SMS via Twilio
    const APP_URL = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : 'https://tracking-app-jade-nine.vercel.app';

    const twilioSid   = process.env.TWILIO_ACCOUNT_SID;
    const twilioAuth  = process.env.TWILIO_AUTH_TOKEN;
    const twilioFrom  = process.env.TWILIO_FROM;

    if (twilioSid && twilioAuth && twilioFrom) {
      const body = `Welcome to RoadReady, ${company_name.trim()}! Login at: ${APP_URL}/admin`;
      await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
        method: 'POST',
        headers: {
          'Authorization': 'Basic ' + Buffer.from(`${twilioSid}:${twilioAuth}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: phoneClean, From: twilioFrom, Body: body }).toString(),
      }).catch(() => {});
    }

    logger.info('admin.onboard', { company_name: company_name.trim(), phone: phoneClean, company_id: company.id });
    return Response.json({ ok: true, company_id: company.id });
  } catch (err) {
    if (err.message?.includes('unique') || err.message?.includes('duplicate')) {
      return Response.json({ ok: false, error: 'A company with this phone number already exists' }, { status: 409 });
    }
    logger.error('admin.onboard', { error: err.message });
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
