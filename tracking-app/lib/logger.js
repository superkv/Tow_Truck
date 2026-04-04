// lib/logger.js — Structured JSON logging (Phase 4)
// Vercel captures console.log → viewable/filterable in Vercel Logs dashboard

export function log(level, event, data = {}) {
  console.log(JSON.stringify({
    ts:    new Date().toISOString(),
    level,   // info | warn | error
    event,   // 'dispatch.started', 'job.accepted', 'gps.update', etc.
    ...data,
  }));
}

export const logger = {
  info:  (event, data) => log('info',  event, data),
  warn:  (event, data) => log('warn',  event, data),
  error: (event, data) => log('error', event, data),
};
