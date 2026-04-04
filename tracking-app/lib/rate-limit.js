// lib/rate-limit.js — Redis-based rate limiting (Phase 3)
// Uses Upstash INCR + EXPIRE via REST API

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

// Returns { allowed, remaining, count }
export async function rateLimit(key, maxRequests, windowSeconds) {
  try {
    const count = await redisCmd('INCR', key);
    if (count === 1) {
      await redisCmd('EXPIRE', key, windowSeconds);
    }
    return {
      allowed:   count <= maxRequests,
      remaining: Math.max(0, maxRequests - count),
      count,
    };
  } catch {
    // Redis down — allow the request (fail open)
    return { allowed: true, remaining: maxRequests, count: 0 };
  }
}

// Convenience: check without incrementing (uses GET)
export async function getRateCount(key) {
  try {
    const val = await redisCmd('GET', key);
    return parseInt(val || '0', 10);
  } catch {
    return 0;
  }
}
