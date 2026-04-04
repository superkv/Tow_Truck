// /api/driver-login — authenticates a driver by phone_number + PIN
// Returns a signed access JWT (2h) + refresh token (7d) stored in Redis
// Phase 1: reads from drivers PostgreSQL table; signs with JWT_SECRET
// Phase 3: rate-limited (5 attempts per 15 min per phone) + refresh tokens
import jwt from 'jsonwebtoken';
import { getDb } from '../lib/db.js';
import { rateLimit } from '../lib/rate-limit.js';

const REFRESH_TTL = 604800; // 7 days in seconds

export async function POST(request) {
  const { driver_id, pin } = await request.json();
  if (!driver_id || !pin) {
    return Response.json({ ok: false, error: 'driver_id and pin required' }, { status: 400 });
  }

  const limit = await rateLimit(`login:${driver_id}`, 5, 900);
  if (!limit.allowed) {
    return Response.json({ ok: false, error: 'Too many login attempts. Wait 15 minutes.' }, { status: 429 });
  }

  const sql = getDb();
  const [driver] = await sql`
    SELECT driver_name, pin, company_id, is_company_admin FROM drivers WHERE phone_number = ${driver_id}
  `;

  if (!driver) {
    return Response.json({ ok: false, error: 'Driver not found' }, { status: 401 });
  }

  if (driver.pin !== String(pin)) {
    return Response.json({ ok: false, error: 'Invalid PIN' }, { status: 401 });
  }

  const tokenId = Math.random().toString(36).slice(2) + Date.now().toString(36);

  const accessToken = jwt.sign(
    {
      driver_id,
      driver_name: driver.driver_name,
      company_id:  driver.company_id ?? null,
      ...(driver.is_company_admin ? { role: 'company_admin' } : {}),
    },
    process.env.JWT_SECRET,
    { expiresIn: '2h' }
  );

  const refreshToken = jwt.sign(
    { driver_id, token_id: tokenId },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );

  // Store refresh token in Redis (TTL 7 days)
  await redisSet(`refresh:${tokenId}`, driver_id, REFRESH_TTL).catch(() => {});

  return Response.json({
    ok: true,
    token:         accessToken,
    refresh_token: refreshToken,
    driver_name:   driver.driver_name,
    driver_id,
    expires_in:    7200,
  });
}

// ── Redis helper (inline to avoid extra import) ───────────────────────────────
async function redisSet(key, value, ttl) {
  return fetch(process.env.KV_REST_API_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(['SET', key, value, 'EX', ttl]),
  }).catch(() => {});
}
