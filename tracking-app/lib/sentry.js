// lib/sentry.js — Sentry error tracking (Phase 4)
// Graceful no-op if SENTRY_DSN is not configured

let Sentry = null;

async function getSentry() {
  if (Sentry) return Sentry;
  if (!process.env.SENTRY_DSN) {
    Sentry = { captureException: () => {}, captureMessage: () => {} };
    return Sentry;
  }
  try {
    const mod = await import('@sentry/node');
    mod.init({
      dsn:              process.env.SENTRY_DSN,
      environment:      process.env.VERCEL_ENV || 'development',
      tracesSampleRate: 0.1,
    });
    Sentry = mod;
  } catch {
    Sentry = { captureException: () => {}, captureMessage: () => {} };
  }
  return Sentry;
}

export async function captureException(err, context = {}) {
  const s = await getSentry();
  try { s.captureException(err, { extra: context }); } catch {}
}

export async function captureMessage(msg, context = {}) {
  const s = await getSentry();
  try { s.captureMessage(msg, { extra: context }); } catch {}
}
