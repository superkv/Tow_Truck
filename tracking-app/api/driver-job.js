// /api/driver-job — PWA polls for pending/active jobs + history (Phase 4: merged driver-history)
// ?type=history → completed jobs list
// (default) → pending + active job
import jwt from 'jsonwebtoken';
import { getDb } from '../lib/db.js';

export async function GET(request) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.replace('Bearer ', '');
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const url       = new URL(request.url);
  const driver_id = decoded.driver_id; // always use JWT driver_id (prevents spoofing)
  const cid       = decoded.company_id ?? null;
  const type      = url.searchParams.get('type');

  // ── History mode (merged from driver-history.js) ────────────────────────
  if (type === 'history') {
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '20', 10), 50);
    const sql = getDb();
    const jobs = await (cid
      ? sql`
          SELECT job_token, customer_name, issue_type, urgency, eta_minutes, created_at
          FROM jobs
          WHERE driver_phone = ${driver_id} AND company_id = ${cid} AND status = 'completed'
          ORDER BY created_at DESC LIMIT ${limit}
        `
      : sql`
          SELECT job_token, customer_name, issue_type, urgency, eta_minutes, created_at
          FROM jobs
          WHERE driver_phone = ${driver_id} AND status = 'completed'
          ORDER BY created_at DESC LIMIT ${limit}
        `
    ).catch(() => []);
    return Response.json({
      ok: true,
      jobs: jobs.map(j => ({
        job_token:     j.job_token,
        customer_name: j.customer_name,
        issue_type:    j.issue_type,
        urgency:       j.urgency,
        eta_minutes:   j.eta_minutes,
        created_at:    j.created_at,
      })),
    });
  }

  const sql = getDb();

  // Query jobs table (Phase 2 state machine)
  const [pendingJob] = await (cid
    ? sql`
        SELECT job_token, driver_name, driver_phone, customer_lat, customer_lng,
               eta_minutes, issue_type, status, created_at
        FROM jobs
        WHERE driver_phone = ${driver_id} AND company_id = ${cid} AND status = 'offered'
        ORDER BY created_at DESC LIMIT 1
      `
    : sql`
        SELECT job_token, driver_name, driver_phone, customer_lat, customer_lng,
               eta_minutes, issue_type, status, created_at
        FROM jobs
        WHERE driver_phone = ${driver_id} AND status = 'offered'
        ORDER BY created_at DESC LIMIT 1
      `
  ).catch(() => []);

  const [activeJob] = await (cid
    ? sql`
        SELECT job_token, driver_name, driver_phone, customer_lat, customer_lng,
               eta_minutes, issue_type, status, created_at
        FROM jobs
        WHERE driver_phone = ${driver_id} AND company_id = ${cid}
          AND status IN ('accepted', 'en_route', 'arrived')
        ORDER BY created_at DESC LIMIT 1
      `
    : sql`
        SELECT job_token, driver_name, driver_phone, customer_lat, customer_lng,
               eta_minutes, issue_type, status, created_at
        FROM jobs
        WHERE driver_phone = ${driver_id} AND status IN ('accepted', 'en_route', 'arrived')
        ORDER BY created_at DESC LIMIT 1
      `
  ).catch(() => []);

  // Fallback: check job_gps_state for legacy jobs (pre-Phase 1)
  let legacyPending = null;
  let legacyActive  = null;
  if (!pendingJob && !activeJob) {
    [legacyPending] = await sql`
      SELECT job_token, driver_name, driver_phone, customer_lat, customer_lng,
             eta_minutes, issue_type, status, created_at
      FROM job_gps_state
      WHERE driver_id = ${driver_id} AND status IN ('pending', 'offered')
      ORDER BY created_at DESC LIMIT 1
    `.catch(() => []);

    [legacyActive] = await sql`
      SELECT job_token, driver_name, driver_phone, customer_lat, customer_lng,
             eta_minutes, issue_type, status, created_at
      FROM job_gps_state
      WHERE driver_id = ${driver_id} AND status IN ('active', 'accepted', 'en_route')
      ORDER BY created_at DESC LIMIT 1
    `.catch(() => []);
  }

  return Response.json({
    ok: true,
    pending_job: pendingJob || legacyPending || null,
    active_job:  activeJob  || legacyActive  || null,
  });
}
