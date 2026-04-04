// Upstash Redis HTTP REST API helpers — no npm needed, pure fetch
// Uses KV_REST_API_URL + KV_REST_API_TOKEN (auto-set by Vercel Marketplace)

function cmd(...args) {
  return fetch(process.env.KV_REST_API_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.KV_REST_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  }).then(r => r.json());
}

// Store GPS position with TTL (default 120s — driver considered offline after 2min)
export async function setDriverPos(driver_id, lat, lng, driver_name, ttlSeconds = 120) {
  const value = JSON.stringify({ lat, lng, name: driver_name || null, ts: Date.now() });
  await cmd('SET', `gps:${driver_id}`, value, 'EX', ttlSeconds).catch(() => {});
}

// Get latest GPS position for a driver (returns null if expired/not found)
export async function getDriverPos(driver_id) {
  try {
    const { result } = await cmd('GET', `gps:${driver_id}`);
    if (!result) return null;
    return JSON.parse(result);
  } catch {
    return null;
  }
}
