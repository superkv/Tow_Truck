// /api/dispatch — internal, key-protected entry point (n8n / voice agent).
// Dispatch logic lives in lib/dispatch-core.js and is shared with /api/tow-request.
import { getDb } from '../lib/db.js';
import { dispatchJob } from '../lib/dispatch-core.js';

export async function POST(request) {
  try {
    const key = process.env.INTERNAL_API_KEY;
    const auth = request.headers.get('authorization') || '';
    if (!key || auth !== `Bearer ${key}`) {
      return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }

    let body;
    try { body = await request.json(); } catch {
      return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
    }

    if (!body.job_token || body.customer_lat == null || body.customer_lng == null) {
      return Response.json({ ok: false, error: 'job_token, customer_lat, customer_lng required' }, { status: 400 });
    }

    const result = await dispatchJob(getDb(), body);
    return Response.json(result.body, { status: result.status });
  } catch (err) {
    console.error('[dispatch] UNCAUGHT ERROR:', err.message, err.stack);
    return Response.json({ ok: false, error: 'Dispatch failed' }, { status: 500 });
  }
}
