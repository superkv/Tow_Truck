// /api/tow-request — public customer intake. No API key; inputs are validated
// and rate-limited per IP and per phone before reaching the shared dispatcher.
import { randomUUID } from 'node:crypto';
import { getDb } from '../lib/db.js';
import { dispatchJob } from '../lib/dispatch-core.js';
import { rateLimit } from '../lib/rate-limit.js';

const ISSUE_TYPES = new Set(['Tow', 'Flat tire', 'Jump start', 'Lockout', 'Out of fuel', 'Winch out']);
const VEHICLE_TYPES = new Set(['standard', 'flatbed']);

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch {
    return Response.json({ ok: false, error: 'Invalid request' }, { status: 400 });
  }

  const name  = String(body.customer_name ?? '').trim().slice(0, 80);
  const phone = normalizePhone(body.customer_phone);
  const issue = String(body.issue_type ?? '');
  const vehicle = String(body.vehicle_required ?? 'standard');
  const lat = Number(body.customer_lat);
  const lng = Number(body.customer_lng);

  if (name.length < 2) return bad('Please enter your name.');
  if (!phone) return bad('Please enter a valid phone number.');
  if (!ISSUE_TYPES.has(issue)) return bad('Please choose what you need help with.');
  if (!VEHICLE_TYPES.has(vehicle)) return bad('Please choose a truck type.');
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return bad('We need your location to send a driver.');
  }

  const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const [ipLimit, phoneLimit] = await Promise.all([
    rateLimit(`tow_req_ip:${ip}`, 5, 3600),
    rateLimit(`tow_req_phone:${phone}`, 3, 3600),
  ]);
  if (!ipLimit.allowed || !phoneLimit.allowed) {
    return Response.json(
      { ok: false, error: 'Too many requests. If this is urgent, please call us.' },
      { status: 429 }
    );
  }

  const job_token = `web_${randomUUID()}`;
  try {
    const result = await dispatchJob(getDb(), {
      job_token,
      call_id: job_token,
      customer_name: name,
      customer_phone: phone,
      issue_type: issue,
      vehicle_required: vehicle,
      customer_lat: lat,
      customer_lng: lng,
    });

    if (result.status === 503) {
      return Response.json({ ok: true, job_token, queued: true });
    }
    if (!result.body.ok) {
      return Response.json({ ok: false, error: 'Could not submit your request.' }, { status: 500 });
    }
    return Response.json({ ok: true, job_token, eta_minutes: result.body.eta_minutes ?? null });
  } catch (err) {
    console.error('[tow-request] error:', err.message);
    return Response.json({ ok: false, error: 'Could not submit your request. Please try again.' }, { status: 500 });
  }
}

function bad(error) {
  return Response.json({ ok: false, error }, { status: 400 });
}

function normalizePhone(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}
