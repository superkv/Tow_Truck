// /api/driver-subscribe — saves Web Push subscription to PostgreSQL drivers table
// Phase 1: writes to drivers.push_subscription column instead of Google Sheets
// Phase 3: GET handler returns VAPID public key (merged from vapid-public-key.js)
import jwt from 'jsonwebtoken';
import { getDb } from '../lib/db.js';

export async function GET() {
  return Response.json(
    { publicKey: process.env.VAPID_PUBLIC_KEY },
    { headers: { 'Cache-Control': 'public, max-age=86400' } }
  );
}

export async function POST(request) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.replace('Bearer ', '');
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { driver_id, subscription } = await request.json();
  const phone = driver_id || decoded.driver_id;

  if (!phone || !subscription) {
    return Response.json({ ok: false, error: 'driver_id and subscription required' }, { status: 400 });
  }

  const sql = getDb();
  const [updated] = await sql`
    UPDATE drivers SET push_subscription = ${JSON.stringify(subscription)}
    WHERE phone_number = ${phone}
    RETURNING phone_number
  `;

  if (!updated) {
    return Response.json({ ok: false, error: 'Driver not found' }, { status: 404 });
  }

  return Response.json({ ok: true });
}
