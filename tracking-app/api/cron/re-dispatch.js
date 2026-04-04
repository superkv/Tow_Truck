// /api/cron/re-dispatch — Auto re-dispatch expired offered jobs (Phase 6)
// F1: advance current_offer_index (sequential, not flood) — 2-min per-driver timeout
// F6: weekly driver SMS reports on Mondays
// Phase 4: health checks every ~5th execution, subscription reminders
import { getDb } from '../../lib/db.js';
import { getRouteETA } from '../../lib/osrm.js';
import { logger } from '../../lib/logger.js';

const TWILIO_SID   = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_FROM  = process.env.TWILIO_FROM_NUMBER || '+19166808192';
const ADMIN_PHONE  = process.env.ADMIN_PHONE;
const APP_URL      = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : 'https://tracking-app-jade-nine.vercel.app';
const MAX_FULL_REDISPATCH = 3;   // full re-dispatch attempts before marking failed
const OFFER_TTL_MIN = 2;         // minutes before an offer expires

export async function GET(request) {
  const cronSecret = request.headers.get('x-cron-secret') || request.headers.get('authorization');
  if (process.env.CRON_SECRET && cronSecret !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const sql = getDb();

  // Find jobs that were offered but nobody accepted within OFFER_TTL_MIN minutes
  const expiredJobs = await sql`
    SELECT job_token, customer_lat, customer_lng, issue_type,
           customer_name, customer_phone, call_id,
           dispatch_attempts, offered_drivers,
           current_offer_index, offered_at, vehicle_required, company_id
    FROM jobs
    WHERE status = 'offered'
      AND (
        offered_at IS NOT NULL
          AND offered_at < NOW() - INTERVAL '${OFFER_TTL_MIN} minutes'
        OR
        offered_at IS NULL
          AND updated_at < NOW() - INTERVAL '${OFFER_TTL_MIN} minutes'
      )
    ORDER BY created_at ASC
  `.catch(() => []);

  const results = [];

  for (const job of expiredJobs) {
    const offeredDrivers = job.offered_drivers || [];
    const currentIdx     = job.current_offer_index ?? 0;
    const nextIdx        = currentIdx + 1;

    // ── F1: Try next driver in the pre-queued list first ────────────────────
    if (nextIdx < offeredDrivers.length) {
      const nextDriverPhone = offeredDrivers[nextIdx];

      // Release the current driver
      const currentDriverPhone = offeredDrivers[currentIdx];
      if (currentDriverPhone) {
        await sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${currentDriverPhone} AND status = 'dispatched'`.catch(() => {});
      }

      // Get ETA for next driver
      const [nextDriverLoc] = await sql`
        SELECT lat, lng, driver_name FROM driver_locations WHERE driver_id = ${nextDriverPhone}
      `.catch(() => []);

      let etaMin = 10;
      if (nextDriverLoc) {
        const eta = await getRouteETA(
          parseFloat(nextDriverLoc.lat), parseFloat(nextDriverLoc.lng),
          parseFloat(job.customer_lat), parseFloat(job.customer_lng)
        );
        etaMin = eta.eta_minutes;
      }

      // Advance offer index
      await sql`
        UPDATE jobs SET
          driver_phone        = ${nextDriverPhone},
          driver_name         = ${nextDriverLoc?.driver_name ?? null},
          eta_minutes         = ${etaMin},
          current_offer_index = ${nextIdx},
          offered_at          = NOW(),
          updated_at          = NOW()
        WHERE job_token = ${job.job_token}
      `.catch(() => {});

      // Mark next driver as dispatched
      await sql`UPDATE drivers SET status = 'dispatched' WHERE phone_number = ${nextDriverPhone}`.catch(() => {});

      // Send SMS + push to next driver
      const acceptUrl  = `${APP_URL}/accept?token=${job.job_token}&action=accept`;
      const declineUrl = `${APP_URL}/api/driver-accept?token=${job.job_token}&action=decline`;
      const attempts   = job.dispatch_attempts || 1;
      await sendSMS(nextDriverPhone,
        `RoadReady Job (Next in queue): ${job.issue_type || 'Tow'} for ${job.customer_name || 'Customer'} (~${etaMin} min away)\nAccept: ${acceptUrl}\nDecline: ${declineUrl}&driver=${nextDriverPhone}`
      );

      await sql`
        INSERT INTO job_events (job_token, event_type, actor, metadata)
        VALUES (${job.job_token}, 'offered', 'cron', ${JSON.stringify({
          action: 'advance_index',
          from_index: currentIdx,
          to_index: nextIdx,
          offered_to: nextDriverPhone,
        })})
      `.catch(() => {});

      results.push({ job_token: job.job_token, action: 'advanced_index', index: nextIdx, driver: nextDriverPhone });
      continue;
    }

    // ── All queued drivers exhausted — full re-dispatch round ───────────────
    const attempts = job.dispatch_attempts || 1;

    if (attempts >= MAX_FULL_REDISPATCH) {
      // Max full re-dispatch attempts reached → FAIL
      await sql`UPDATE jobs SET status = 'failed', updated_at = NOW() WHERE job_token = ${job.job_token}`.catch(() => {});
      await sql`
        INSERT INTO failed_dispatches (call_id, customer_name, customer_phone, issue_type, reason)
        VALUES (${job.call_id}, ${job.customer_name}, ${job.customer_phone}, ${job.issue_type}, 'max_attempts_reached')
      `.catch(() => {});

      if (ADMIN_PHONE) {
        await sendSMS(ADMIN_PHONE,
          `⚠️ RoadReady: Job ${job.job_token} FAILED — no driver accepted after ${MAX_FULL_REDISPATCH} rounds. Customer: ${job.customer_name}`
        );
      }

      // Release all stuck drivers
      await Promise.all(offeredDrivers.map(phone =>
        sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${phone} AND status = 'dispatched'`.catch(() => {})
      ));

      results.push({ job_token: job.job_token, action: 'failed' });
      continue;
    }

    // Find a new batch of drivers (excluding all previously offered)
    const nextDrivers = await sql`
      SELECT dl.driver_id, dl.driver_name, dl.lat, dl.lng
      FROM driver_locations dl
      JOIN drivers d ON d.phone_number = dl.driver_id
      WHERE d.status = 'available'
        AND dl.updated_at > NOW() - INTERVAL '10 minutes'
        AND dl.geom IS NOT NULL
        AND dl.driver_id != ALL(${offeredDrivers})
        AND COALESCE(d.vehicle_type, 'standard') = ${job.vehicle_required ?? 'standard'}
        AND (${job.company_id}::int IS NULL OR d.company_id = ${job.company_id}::int)
      ORDER BY dl.geom <-> ST_SetSRID(ST_MakePoint(${job.customer_lng}, ${job.customer_lat}), 4326)
      LIMIT 3
    `.catch(() => []);

    if (nextDrivers.length === 0) {
      await sql`UPDATE jobs SET status = 'failed', updated_at = NOW() WHERE job_token = ${job.job_token}`.catch(() => {});
      await sql`
        INSERT INTO failed_dispatches (call_id, customer_name, customer_phone, issue_type, reason)
        VALUES (${job.call_id}, ${job.customer_name}, ${job.customer_phone}, ${job.issue_type}, 'no_drivers_available')
      `.catch(() => {});

      if (ADMIN_PHONE) {
        await sendSMS(ADMIN_PHONE,
          `⚠️ RoadReady: No more drivers for job ${job.job_token}. Customer: ${job.customer_name}`
        );
      }
      results.push({ job_token: job.job_token, action: 'failed_no_drivers' });
      continue;
    }

    // Calculate ETAs
    const driversWithETA = await Promise.all(
      nextDrivers.map(async (d) => {
        const eta = await getRouteETA(
          parseFloat(d.lat), parseFloat(d.lng),
          parseFloat(job.customer_lat), parseFloat(job.customer_lng)
        );
        return { ...d, ...eta };
      })
    );

    const bestDriver  = driversWithETA.reduce((a, b) => a.eta_minutes < b.eta_minutes ? a : b);
    const newPhones   = driversWithETA.map(d => d.driver_id);
    const allOffered  = [...offeredDrivers, ...newPhones];

    // Release previous offered drivers
    await Promise.all(offeredDrivers.map(phone =>
      sql`UPDATE drivers SET status = 'available' WHERE phone_number = ${phone} AND status = 'dispatched'`.catch(() => {})
    ));

    await sql`
      UPDATE jobs SET
        status               = 'offered',
        driver_phone         = ${bestDriver.driver_id},
        driver_name          = ${bestDriver.driver_name},
        eta_minutes          = ${bestDriver.eta_minutes},
        offered_drivers      = ${allOffered},
        current_offer_index  = 0,
        offered_at           = NOW(),
        dispatch_attempts    = ${attempts + 1},
        updated_at           = NOW()
      WHERE job_token = ${job.job_token}
    `.catch(() => {});

    // Mark first driver of new batch as dispatched only
    await sql`UPDATE drivers SET status = 'dispatched' WHERE phone_number = ${bestDriver.driver_id}`.catch(() => {});

    const acceptUrl  = `${APP_URL}/accept?token=${job.job_token}&action=accept`;
    const declineUrl = `${APP_URL}/api/driver-accept?token=${job.job_token}&action=decline`;
    await sendSMS(bestDriver.driver_id,
      `RoadReady Job (Attempt ${attempts + 1}): ${job.issue_type || 'Tow'} for ${job.customer_name || 'Customer'} (~${bestDriver.eta_minutes} min away)\nAccept: ${acceptUrl}\nDecline: ${declineUrl}&driver=${bestDriver.driver_id}`
    );

    await sql`
      INSERT INTO job_events (job_token, event_type, actor, metadata)
      VALUES (${job.job_token}, 'offered', 'cron', ${JSON.stringify({
        action: 'full_redispatch',
        attempt: attempts + 1,
        offered_to: bestDriver.driver_id,
        new_queue: newPhones,
      })})
    `.catch(() => {});

    results.push({ job_token: job.job_token, action: 're_dispatched', attempt: attempts + 1, drivers: newPhones.length });
  }

  // Health check every ~5 runs
  await maybeHealthAlert(sql);

  // Subscription expiry reminders
  await maybeSubscriptionReminders(sql);

  // F6: Weekly driver reports (Mondays only)
  await maybeWeeklyReports(sql);

  logger.info('cron.re-dispatch', { processed: expiredJobs.length, results });
  return Response.json({ ok: true, processed: expiredJobs.length, results });
}

// ── F6: Weekly driver performance SMS (every Monday) ─────────────────────────
async function maybeWeeklyReports(sql) {
  try {
    // Only run on Mondays
    if (new Date().getDay() !== 1) return;

    // Dedup: one report per driver per week
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - weekStart.getDay() + 1); // Monday
    const weekKey = weekStart.toISOString().slice(0, 10); // YYYY-MM-DD

    const drivers = await sql`
      SELECT d.phone_number, d.driver_name,
        COUNT(j.*) AS total,
        SUM(CASE WHEN j.status = 'completed' THEN 1 ELSE 0 END) AS completed,
        ROUND(d.acceptance_rate * 100) AS acceptance_pct,
        ROUND(AVG(j.driver_rating)::numeric, 1) AS avg_rating,
        ROUND(SUM(EXTRACT(EPOCH FROM (j.completed_at - j.accepted_at))/3600)::numeric, 1) AS hours
      FROM drivers d
      LEFT JOIN jobs j ON j.driver_phone = d.phone_number
        AND j.created_at > NOW() - INTERVAL '7 days'
      WHERE d.status != 'deleted'
      GROUP BY d.phone_number, d.driver_name, d.acceptance_rate
    `.catch(() => []);

    for (const driver of drivers) {
      // Redis dedup per driver per week
      const reportKey = `weekly_report:${driver.phone_number}:${weekKey}`;
      const alreadySent = await redisGet(reportKey);
      if (alreadySent) continue;

      const total      = parseInt(driver.total || 0);
      const completed  = parseInt(driver.completed || 0);
      const accepted   = total; // total offered to this driver in the period
      const rate       = parseInt(driver.acceptance_pct || 0);
      const rating     = driver.avg_rating ? parseFloat(driver.avg_rating).toFixed(1) : 'N/A';
      const hours      = driver.hours ? parseFloat(driver.hours).toFixed(1) : '0.0';

      const msg = [
        `📊 RoadReady Weekly Report — ${driver.driver_name}`,
        `Jobs: ${total} offered, ${completed} completed`,
        `Acceptance rate: ${rate}%`,
        `Avg rating: ${rating} ⭐`,
        `Est. hours worked: ${hours}h`,
        `Great work this week!`,
      ].join('\n');

      await sendSMS(driver.phone_number, msg);

      // Mark as sent (7-day TTL)
      await redisSet(reportKey, '1', 7 * 24 * 3600);

      logger.info('cron.weekly_report', { driver: driver.driver_name, phone: driver.phone_number });
    }
  } catch (err) {
    logger.error('cron.weekly_report', { error: err.message });
  }
}

// ── Health alert (runs every ~5th execution = ~5 minutes) ────────────────────
async function maybeHealthAlert(sql) {
  try {
    const res = await fetch(process.env.KV_REST_API_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['INCR', 'health_check_tick']),
    });
    const { result: tick } = await res.json();
    if (tick % 5 !== 0) return;

    let pgOk = true;
    try { await sql`SELECT 1`; } catch { pgOk = false; }

    let redisOk = true;
    try {
      const pr = await fetch(process.env.KV_REST_API_URL, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['PING']),
        signal: AbortSignal.timeout(3000),
      });
      const { result } = await pr.json();
      if (result !== 'PONG') redisOk = false;
    } catch { redisOk = false; }

    if (!pgOk || !redisOk) {
      const down = [!pgOk && 'postgres', !redisOk && 'redis'].filter(Boolean).join(', ');
      logger.error('health.alert', { down });
      if (ADMIN_PHONE) {
        const alertKey = `health_alert_sent:${down}`;
        const alertRes = await fetch(process.env.KV_REST_API_URL, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(['SET', alertKey, '1', 'EX', '1800', 'NX']),
        });
        const { result: set } = await alertRes.json();
        if (set === 'OK') {
          await sendSMS(ADMIN_PHONE, `⚠️ RoadReady health alert: ${down} is DOWN`);
        }
      }
    }
  } catch {}
}

// ── Subscription reminders ────────────────────────────────────────────────────
async function maybeSubscriptionReminders(sql) {
  try {
    const expiring = await sql`
      SELECT id, company_name, phone, subscription_expires_at
      FROM companies
      WHERE subscription_expires_at IS NOT NULL
        AND subscription_expires_at > NOW()
        AND subscription_expires_at < NOW() + INTERVAL '7 days'
        AND (reminder_sent_at IS NULL OR reminder_sent_at < NOW() - INTERVAL '24 hours')
    `.catch(() => []);

    for (const company of expiring) {
      const daysLeft = Math.ceil(
        (new Date(company.subscription_expires_at) - Date.now()) / (1000 * 60 * 60 * 24)
      );
      await sendSMS(company.phone,
        `RoadReady: Your subscription for ${company.company_name} expires in ${daysLeft} day${daysLeft !== 1 ? 's' : ''}. Please renew to keep your service active.`
      );
      await sql`UPDATE companies SET reminder_sent_at = NOW() WHERE id = ${company.id}`.catch(() => {});
      logger.info('cron.subscription_reminder', { company_id: company.id, days_left: daysLeft });
    }
  } catch (err) {
    logger.error('cron.subscription_reminder', { error: err.message });
  }
}

// ── Redis helpers (direct REST API) ───────────────────────────────────────────
async function redisGet(key) {
  try {
    const res = await fetch(process.env.KV_REST_API_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['GET', key]),
    });
    const { result } = await res.json();
    return result;
  } catch { return null; }
}

async function redisSet(key, value, ttlSeconds) {
  try {
    await fetch(process.env.KV_REST_API_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['SET', key, value, 'EX', ttlSeconds]),
    });
  } catch {}
}

async function sendSMS(toPhone, body) {
  if (!TWILIO_SID || !TWILIO_TOKEN) return;
  try {
    await fetch(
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
  } catch (err) {
    console.warn('[re-dispatch] SMS error:', err.message);
  }
}
