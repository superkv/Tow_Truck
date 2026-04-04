// lib/pusher.js — Pusher server singleton (Phase 3)
// Used server-side only to trigger events to connected browser clients.
// Env vars required: PUSHER_APP_ID, PUSHER_KEY, PUSHER_SECRET, PUSHER_CLUSTER
import Pusher from 'pusher';

let _pusher;

export function getPusher() {
  if (!_pusher) {
    _pusher = new Pusher({
      appId:   process.env.PUSHER_APP_ID,
      key:     process.env.PUSHER_KEY,
      secret:  process.env.PUSHER_SECRET,
      cluster: process.env.PUSHER_CLUSTER,
      useTLS:  true,
    });
  }
  return _pusher;
}
