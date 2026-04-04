// /api/auth — OTP authentication + JWT refresh (Phase 3)
// POST { type: 'request_otp', phone }   → send 6-digit code via SMS
// POST { type: 'verify_otp', phone, code } → issue JWT + refresh token
// POST { type: 'refresh', refresh_token }  → new access JWT
import jwt from 'jsonwebtoken';
import { rateLimit } from '../lib/rate-limit.js';

const TWILIO_SID   = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_FROM  = process.env.TWILIO_FROM_NUMBER;
const OTP_TTL      = 300;   // 5 minutes
const REFRESH_TTL  = 604800; // 7 days

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const { type } = body;

  if (type === 'request_otp') return requestOtp(body);
  if (type === 'verify_otp')  return verifyOtp(body);
  if (type === 'refresh')     return refreshToken(body);

  return Response.json({ ok: false, error: 'type must be request_otp, verify_otp, or refresh' }, { status: 400 });
}

// ── 1. Request OTP ───────────────────────────────────────────────────────────
async function requestOtp({ phone }) {
  if (!phone) return Response.json({ ok: false, error: 'phone required' }, { status: 400 });

  // Rate limit: 3 requests per 15 minutes per phone
  const limit = await rateLimit(`otp_rate:${phone}`, 3, 900);
  if (!limit.allowed) {
    return Response.json({ ok: false, error: 'Too many OTP requests. Wait 15 minutes.' }, { status: 429 });
  }

  const code = String(Math.floor(100000 + Math.random() * 900000)); // 6-digit

  // Store in Redis with 5-minute TTL
  await redisSet(`otp:${phone}`, JSON.stringify({ code, attempts: 0, ts: Date.now() }), OTP_TTL);

  // Send SMS via Twilio
  await sendSMS(phone, `Your RoadReady code: ${code}. Expires in 5 minutes. Do not share this code.`);

  return Response.json({ ok: true, message: 'Code sent' });
}

// ── 2. Verify OTP ────────────────────────────────────────────────────────────
async function verifyOtp({ phone, code }) {
  if (!phone || !code) return Response.json({ ok: false, error: 'phone and code required' }, { status: 400 });

  // Rate limit: 5 verify attempts per 15 minutes
  const limit = await rateLimit(`otp_verify:${phone}`, 5, 900);
  if (!limit.allowed) {
    return Response.json({ ok: false, error: 'Too many attempts. Request a new code.' }, { status: 429 });
  }

  const stored = await redisGet(`otp:${phone}`);
  if (!stored) return Response.json({ ok: false, error: 'Code expired or not requested' }, { status: 400 });

  let otpData;
  try { otpData = JSON.parse(stored); } catch {
    return Response.json({ ok: false, error: 'Invalid OTP state' }, { status: 500 });
  }

  if (otpData.attempts >= 3) {
    return Response.json({ ok: false, error: 'Too many wrong attempts. Request a new code.' }, { status: 400 });
  }

  if (otpData.code !== String(code)) {
    // Increment attempts
    otpData.attempts++;
    await redisSet(`otp:${phone}`, JSON.stringify(otpData), OTP_TTL);
    return Response.json({ ok: false, error: 'Invalid code' }, { status: 400 });
  }

  // Code correct — delete OTP, look up user, issue tokens
  await redisDel(`otp:${phone}`);

  // Check if this is an admin phone
  const adminPhones = (process.env.ADMIN_PHONES || '').split(',').map(p => p.trim()).filter(Boolean);
  const isAdmin = adminPhones.includes(phone);

  let driverName = 'Admin';
  let companyId  = null;
  let isCompanyAdmin = false;

  if (!isAdmin) {
    // Get driver from DB
    const { getDb } = await import('../lib/db.js');
    const sql = getDb();
    const [driver] = await sql`
      SELECT d.driver_name, d.company_id, d.is_company_admin,
             c.subscription_expires_at
      FROM drivers d
      LEFT JOIN companies c ON c.id = d.company_id
      WHERE d.phone_number = ${phone}
    `.catch(() => []);
    if (!driver) return Response.json({ ok: false, error: 'Driver not found' }, { status: 404 });

    // Block login if subscription has expired
    if (driver.subscription_expires_at && new Date(driver.subscription_expires_at) < new Date()) {
      return Response.json({
        ok:    false,
        error: 'Subscription expired. Please renew to continue.',
        code:  'subscription_expired',
      }, { status: 402 });
    }

    driverName    = driver.driver_name;
    companyId     = driver.company_id;
    isCompanyAdmin = driver.is_company_admin ?? false;
  }

  const tokenId = generateId();
  const payload = isAdmin
    ? { driver_id: phone, driver_name: driverName, role: 'admin' }
    : {
        driver_id:  phone,
        driver_name: driverName,
        company_id: companyId,
        ...(isCompanyAdmin ? { role: 'company_admin' } : {}),
      };

  const accessToken = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '2h' });
  const refreshTokenValue = jwt.sign(
    { driver_id: phone, token_id: tokenId },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );

  // Store refresh token in Redis
  await redisSet(`refresh:${tokenId}`, phone, REFRESH_TTL);

  return Response.json({
    ok: true,
    token:         accessToken,
    refresh_token: refreshTokenValue,
    driver_name:   driverName,
    driver_id:     phone,
    role:          isAdmin ? 'admin' : 'driver',
    expires_in:    7200,
  });
}

// ── 3. Refresh access token ──────────────────────────────────────────────────
async function refreshToken({ refresh_token }) {
  if (!refresh_token) return Response.json({ ok: false, error: 'refresh_token required' }, { status: 400 });

  let payload;
  try {
    payload = jwt.verify(refresh_token, process.env.JWT_SECRET);
  } catch {
    return Response.json({ ok: false, error: 'Invalid or expired refresh token' }, { status: 401 });
  }

  const stored = await redisGet(`refresh:${payload.token_id}`);
  if (!stored) {
    return Response.json({ ok: false, error: 'Refresh token revoked or expired' }, { status: 401 });
  }

  const { getDb } = await import('../lib/db.js');
  const sql = getDb();
  const [driver] = await sql`
    SELECT driver_name, company_id, is_company_admin FROM drivers WHERE phone_number = ${payload.driver_id}
  `.catch(() => []);

  const adminPhones = (process.env.ADMIN_PHONES || '').split(',').map(p => p.trim()).filter(Boolean);
  const isSuperAdmin = adminPhones.includes(payload.driver_id);

  const refreshPayload = isSuperAdmin
    ? { driver_id: payload.driver_id, driver_name: driver?.driver_name ?? 'Admin', role: 'admin' }
    : {
        driver_id:   payload.driver_id,
        driver_name: driver?.driver_name,
        company_id:  driver?.company_id ?? null,
        ...(driver?.is_company_admin ? { role: 'company_admin' } : {}),
      };

  const newAccessToken = jwt.sign(refreshPayload, process.env.JWT_SECRET, { expiresIn: '2h' });

  return Response.json({ ok: true, token: newAccessToken, expires_in: 7200 });
}

// ── Redis helpers ─────────────────────────────────────────────────────────────
async function redisCmd(...args) {
  const res = await fetch(process.env.KV_REST_API_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  const { result } = await res.json();
  return result;
}

async function redisSet(key, value, ttl) {
  return redisCmd('SET', key, value, 'EX', ttl);
}

async function redisGet(key) {
  return redisCmd('GET', key);
}

async function redisDel(key) {
  return redisCmd('DEL', key);
}

// ── Twilio SMS ────────────────────────────────────────────────────────────────
async function sendSMS(to, body) {
  if (!TWILIO_SID || !TWILIO_TOKEN) {
    console.warn('[auth] Twilio not configured');
    return;
  }
  await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ From: TWILIO_FROM, To: to, Body: body }),
  }).catch(err => console.warn('[auth] SMS error:', err.message));
}

function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
