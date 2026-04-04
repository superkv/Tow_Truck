// /api/gps — GPS service (locate, get_locate, update, read, job_init, activate, status, set_shop)
// Feature flag: GPS_BACKEND=postgres → PostgreSQL + Redis
//               GPS_BACKEND unset   → proxy to n8n WF3 (safe rollback)
// Phase 1: job_init also writes to jobs table; activate uses state machine
// Phase 3: type='status' merged from driver-status.js (JWT-authenticated GPS push)
// Phase 6: type='set_shop' (F8); 2s GPS debounce + rate limit (F3); ETA write-back (F2)
import jwt from 'jsonwebtoken';
import { getDb } from '../lib/db.js';
import { setDriverPos, getDriverPos } from '../lib/redis.js';
import { transitionJob, canTransition } from '../lib/state-machine.js';
import { rateLimit } from '../lib/rate-limit.js';
import { getPusher } from '../lib/pusher.js';

const PUSHER_ENABLED = !!(process.env.PUSHER_APP_ID && process.env.PUSHER_KEY && process.env.PUSHER_SECRET);

const USE_POSTGRES = process.env.GPS_BACKEND === 'postgres';
const N8N_URL = process.env.N8N_GPS_WEBHOOK_URL ||
  'https://eloise-uncomplicated-nonhedonically.ngrok-free.dev/webhook/gps';

export async function POST(request) {
  // ── Legacy proxy mode (default until GPS_BACKEND=postgres is set) ──────────
  if (!USE_POSTGRES) {
    try {
      const body = await request.json();
      const upstream = await fetch(N8N_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return Response.json(await upstream.json());
    } catch (err) {
      return Response.json({ ok: false, error: err.message }, { status: 500 });
    }
  }

  // ── PostgreSQL + Redis mode ─────────────────────────────────────────────────
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const {
    type, token, lat, lng, accuracy,
    driver_id, driver_name, driver_phone,
    customer_lat, customer_lng, eta_minutes, issue_type,
    status: driverStatus,   // used by type='status' to update drivers table
    // F8: set_shop fields
    shop_name, shop_lat, shop_lng, shop_address,
  } = body;

  const sql = getDb();

  try {
    switch (type) {

      // ── Customer GPS before job exists ──────────────────────────────────────
      case 'locate': {
        await sql`
          INSERT INTO locate_sessions (call_id, lat, lng, accuracy)
          VALUES (${token}, ${lat}, ${lng}, ${accuracy ?? null})
          ON CONFLICT (call_id) DO UPDATE
            SET lat = ${lat}, lng = ${lng}, accuracy = ${accuracy ?? null}
        `;
        return Response.json({ ok: true });
      }

      // ── WF1 reads customer GPS for Haversine ────────────────────────────────
      case 'get_locate': {
        const [row] = await sql`
          SELECT lat, lng FROM locate_sessions WHERE call_id = ${token}
        `;
        if (!row) return Response.json({ ok: false, error: 'GPS not found yet' });
        return Response.json({ ok: true, lat: parseFloat(row.lat), lng: parseFloat(row.lng) });
      }

      // ── WF1 seeds job GPS state after dispatch ──────────────────────────────
      case 'job_init': {
        const {
          call_id, customer_name, customer_phone, urgency,
        } = body;

        await sql`
          INSERT INTO job_gps_state (
            job_token, driver_id, driver_name, driver_phone,
            customer_lat, customer_lng, eta_minutes, issue_type, status
          ) VALUES (
            ${token}, ${driver_id}, ${driver_name ?? null}, ${driver_phone ?? null},
            ${customer_lat ?? null}, ${customer_lng ?? null},
            ${eta_minutes ?? null}, ${issue_type ?? null}, 'offered'
          )
          ON CONFLICT (job_token) DO UPDATE SET
            driver_id    = ${driver_id},
            driver_name  = ${driver_name ?? null},
            driver_phone = ${driver_phone ?? null},
            customer_lat = ${customer_lat ?? null},
            customer_lng = ${customer_lng ?? null},
            eta_minutes  = ${eta_minutes ?? null},
            issue_type   = ${issue_type ?? null},
            updated_at   = NOW()
        `;

        try {
          await sql`
            INSERT INTO jobs (
              job_token, call_id, customer_name, customer_phone,
              issue_type, urgency, customer_lat, customer_lng,
              driver_phone, driver_name, eta_minutes, status
            ) VALUES (
              ${token}, ${call_id ?? null}, ${customer_name ?? null}, ${customer_phone ?? null},
              ${issue_type ?? null}, ${urgency ?? 3},
              ${customer_lat ?? null}, ${customer_lng ?? null},
              ${driver_phone ?? null}, ${driver_name ?? null},
              ${eta_minutes ?? null}, 'offered'
            )
            ON CONFLICT (job_token) DO UPDATE SET
              driver_phone = ${driver_phone ?? null},
              driver_name  = ${driver_name ?? null},
              eta_minutes  = ${eta_minutes ?? null},
              updated_at   = NOW()
          `;
        } catch (err) {
          console.warn('[gps] job_init: jobs table write failed:', err.message);
        }

        return Response.json({ ok: true });
      }

      // ── WF2 activates job after driver accepts ──────────────────────────────
      case 'activate': {
        await sql`
          UPDATE job_gps_state SET status = 'active', updated_at = NOW()
          WHERE job_token = ${token}
        `;

        try {
          const [jobRow] = await sql`SELECT status FROM jobs WHERE job_token = ${token}`;
          if (jobRow && canTransition(jobRow.status, 'accepted')) {
            await transitionJob(sql, token, 'accepted', 'driver');
          }
        } catch (err) {
          console.warn('[gps] activate: state machine transition failed:', err.message);
        }

        return Response.json({ ok: true });
      }

      // ── Driver live GPS push (F3: 2s rate, F2: ETA write-back) ─────────────
      case 'update': {
        if (!driver_id || lat == null || lng == null) {
          return Response.json({ ok: false, error: 'driver_id, lat, lng required' }, { status: 400 });
        }
        // Rate limit: 1 update per second per driver
        const gpsLimit = await rateLimit(`gps_rate:${driver_id}`, 1, 1);
        if (!gpsLimit.allowed) return Response.json({ ok: true, skipped: true });

        // Write to Redis immediately — sub-millisecond, customer reads this
        setDriverPos(driver_id, lat, lng, driver_name, 120).catch(() => {});

        // PostgreSQL debounce: skip burst duplicates (< 900ms)
        const [existing] = await sql`
          SELECT updated_at FROM driver_locations WHERE driver_id = ${driver_id}
        `;
        if (existing) {
          const ageMs = Date.now() - new Date(existing.updated_at).getTime();
          if (ageMs < 900) return Response.json({ ok: true, skipped: true });
        }

        // Upsert persistent position
        await sql`
          INSERT INTO driver_locations (driver_id, driver_name, lat, lng, updated_at)
          VALUES (${driver_id}, ${driver_name ?? null}, ${lat}, ${lng}, NOW())
          ON CONFLICT (driver_id) DO UPDATE
            SET lat = ${lat}, lng = ${lng}, updated_at = NOW()
        `;

        // Update job GPS state with driver coords
        if (token) {
          sql`
            UPDATE job_gps_state
            SET driver_lat = ${lat}, driver_lng = ${lng}, updated_at = NOW()
            WHERE job_token = ${token}
          `.catch(() => {});

          // F2: Write ETA back to job_gps_state so customer SSE shows fresh value
          if (eta_minutes != null) {
            sql`
              UPDATE job_gps_state
              SET eta_minutes = ${eta_minutes}
              WHERE job_token = ${token}
            `.catch(() => {});
          }
        }

        // Location history
        sql`
          INSERT INTO location_history (driver_id, job_token, lat, lng)
          VALUES (${driver_id}, ${token ?? null}, ${lat}, ${lng})
        `.catch(() => {});

        // Phase 3: Pusher real-time push to customer tracking page
        if (PUSHER_ENABLED && token) {
          getPusher().trigger('job-' + token, 'gps-update', {
            lat,
            lng,
            driver_name:  driver_name ?? null,
            eta_minutes:  eta_minutes ?? null,
          }).catch(() => {});
        }

        return Response.json({ ok: true });
      }

      // ── Customer / driver polls for job state ───────────────────────────────
      case 'read': {
        const [job] = await sql`
          SELECT
            j.status, j.driver_id, j.driver_name, j.driver_phone,
            j.eta_minutes, j.issue_type,
            j.customer_lat, j.customer_lng,
            j.driver_lat, j.driver_lng,
            j.destination_lat, j.destination_lng, j.destination_name, j.leg
          FROM job_gps_state j
          WHERE j.job_token = ${token}
        `;
        if (!job) return Response.json({ ok: false, error: 'Job not found' });

        // Try Redis for freshest driver position
        const redisPos = await getDriverPos(job.driver_id);
        const driverLat = redisPos?.lat ?? job.driver_lat;
        const driverLng = redisPos?.lng ?? job.driver_lng;

        // F8: also read job status from jobs table (more authoritative for new states)
        const [jobRow] = await sql`SELECT status FROM jobs WHERE job_token = ${token}`.catch(() => []);

        return Response.json({
          ok:               true,
          status:           jobRow?.status ?? job.status,
          lat:              driverLat  != null ? parseFloat(driverLat)  : null,
          lng:              driverLng  != null ? parseFloat(driverLng)  : null,
          customer_lat:     job.customer_lat != null ? parseFloat(job.customer_lat) : null,
          customer_lng:     job.customer_lng != null ? parseFloat(job.customer_lng) : null,
          driver_name:      job.driver_name,
          driver_phone:     job.driver_phone,
          eta_minutes:      job.eta_minutes,
          issue_type:       job.issue_type,
          // F8: destination info for second leg
          destination_lat:  job.destination_lat  != null ? parseFloat(job.destination_lat)  : null,
          destination_lng:  job.destination_lng  != null ? parseFloat(job.destination_lng)  : null,
          destination_name: job.destination_name ?? null,
          leg:              job.leg ?? 'pickup',
        });
      }

      // ── F8: Set shop destination (public, token-secured) ─────────────────────
      case 'set_shop': {
        if (!token || !shop_lat || !shop_lng) {
          return Response.json({ ok: false, error: 'token, shop_lat, shop_lng required' }, { status: 400 });
        }

        // Update jobs table with shop info
        await sql`
          UPDATE jobs SET
            shop_name    = ${shop_name    ?? null},
            shop_lat     = ${shop_lat},
            shop_lng     = ${shop_lng},
            shop_address = ${shop_address ?? null},
            updated_at   = NOW()
          WHERE job_token = ${token}
            AND (shop_lat IS NULL OR ${!!shop_name})
        `.catch(() => {});

        // Update job_gps_state destination
        await sql`
          UPDATE job_gps_state SET
            destination_lat  = ${shop_lat},
            destination_lng  = ${shop_lng},
            destination_name = ${shop_name ?? null},
            updated_at       = NOW()
          WHERE job_token = ${token}
        `.catch(() => {});

        return Response.json({ ok: true });
      }

      // ── PWA driver GPS push (JWT-authenticated, merged from driver-status.js) ──
      case 'status': {
        const auth = request.headers.get('authorization') || '';
        const jwtToken = auth.replace('Bearer ', '');
        let decoded;
        try {
          decoded = jwt.verify(jwtToken, process.env.JWT_SECRET);
        } catch {
          return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
        }

        const phone = driver_id || decoded.driver_id;

        // Rate limit: 5 status updates/sec per driver
        if (phone) {
          const sl = await rateLimit(`status_rate:${phone}`, 5, 1);
          if (!sl.allowed) return Response.json({ ok: true, skipped: true });
        }
        const name  = decoded.driver_name;

        if (!phone) {
          return Response.json({ ok: false, error: 'driver_id required' }, { status: 400 });
        }

        const dbStatus = driverStatus === 'offline'   ? 'offline'
                       : driverStatus === 'available' ? 'available'
                       : null;

        if (dbStatus) {
          await sql`
            UPDATE drivers SET status = ${dbStatus}, last_gps_at = NOW()
            WHERE phone_number = ${phone}
          `.catch(() => {});
        }

        if (dbStatus === 'offline' || lat == null || lng == null) {
          return Response.json({ ok: true });
        }

        setDriverPos(phone, lat, lng, name, 120).catch(() => {});

        // F3: 2s debounce for status type too
        const [existingStatus] = await sql`
          SELECT updated_at FROM driver_locations WHERE driver_id = ${phone}
        `;
        if (existingStatus) {
          const ageMs = Date.now() - new Date(existingStatus.updated_at).getTime();
          if (ageMs < 1800) return Response.json({ ok: true, skipped: true });
        }

        await sql`
          INSERT INTO driver_locations (driver_id, driver_name, lat, lng, updated_at)
          VALUES (${phone}, ${name ?? null}, ${lat}, ${lng}, NOW())
          ON CONFLICT (driver_id) DO UPDATE
            SET lat = ${lat}, lng = ${lng}, driver_name = ${name ?? null}, updated_at = NOW()
        `;

        // Phase 3: Pusher real-time push to admin live map
        if (PUSHER_ENABLED) {
          getPusher().trigger('admin-drivers', 'driver-update', {
            phone,
            status: dbStatus ?? 'available',
            lat,
            lng,
            driver_name: name ?? null,
          }).catch(() => {});
        }

        return Response.json({ ok: true });
      }

      default:
        if (type === 'complete') {
          return Response.json({
            ok: false,
            error: 'Use POST /api/job-complete for job completion',
          }, { status: 400 });
        }
        return Response.json({ ok: false, error: `Unknown type: ${type}` }, { status: 400 });
    }
  } catch (err) {
    console.error('[gps]', type, err.message);
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}
