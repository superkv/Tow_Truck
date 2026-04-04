// /api/driver-push — sends Web Push notification to a driver
// Phase 1: reads push_subscription from drivers PostgreSQL table
// Phase 4: retry once after 3s on failure; cleanup 410 Gone subscriptions
import webpush from 'web-push';
import { getDb } from '../lib/db.js';
import { logger } from '../lib/logger.js';

export async function POST(request) {
  const auth = request.headers.get('authorization') || '';
  if (auth !== `Bearer ${process.env.INTERNAL_API_KEY}`) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { driver_id, job_token, customer_name, issue_type, eta_minutes } = await request.json();
  if (!driver_id || !job_token) {
    return Response.json({ ok: false, error: 'driver_id and job_token required' }, { status: 400 });
  }

  const sql = getDb();
  const [driver] = await sql`
    SELECT push_subscription FROM drivers WHERE phone_number = ${driver_id}
  `;

  const pushSubStr = driver?.push_subscription;
  if (!pushSubStr) {
    return Response.json({ ok: false, reason: 'no_subscription' });
  }

  let subscription;
  try {
    subscription = JSON.parse(pushSubStr);
  } catch {
    return Response.json({ ok: false, reason: 'invalid_subscription' });
  }

  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );

  const payload = JSON.stringify({
    title: 'New Job — RoadReady',
    body:  `${customer_name || 'Customer'}: ${issue_type || 'Service call'} (~${eta_minutes} min away)`,
    url:   `/driver/home`,
    job_token,
  });

  const result = await trySendPush(subscription, payload);

  // 410 Gone: subscription is dead — clean it up
  if (result.statusCode === 410) {
    await sql`UPDATE drivers SET push_subscription = NULL WHERE phone_number = ${driver_id}`.catch(() => {});
    logger.warn('push.subscription_gone', { driver_id });
    return Response.json({ ok: false, reason: 'subscription_gone' });
  }

  if (!result.ok) {
    // Retry once after 3 seconds
    await sleep(3000);
    const retry = await trySendPush(subscription, payload);
    if (!retry.ok) {
      logger.warn('push.failed', { driver_id, error: retry.error });
      return Response.json({ ok: false, reason: 'push_failed', error: retry.error });
    }
  }

  logger.info('push.sent', { driver_id, job_token });
  return Response.json({ ok: true });
}

async function trySendPush(subscription, payload) {
  try {
    await webpush.sendNotification(subscription, payload);
    return { ok: true };
  } catch (err) {
    return { ok: false, statusCode: err.statusCode, error: err.message };
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
