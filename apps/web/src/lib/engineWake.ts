/**
 * Wakes the matching engine straight from the browser.
 *
 * The engine sleeps on Render's free tier after about fifteen idle minutes.
 * The gateway used to be the only thing that woke it, and on 30 November that
 * stopped working: Render answered every request from the gateway to the
 * sleeping engine with 429 in milliseconds, all afternoon, while a request
 * from outside Render woke it normally. A request from the visitor's own
 * connection is the one route that reliably starts it.
 *
 * `no-cors` because the engine's CORS policy does not (and need not) admit
 * this origin. The request is still sent -- a GET without custom headers is a
 * simple request -- and arriving is all that wakes the instance. The response
 * is opaque and ignored; whether the engine is ready is asked of the gateway
 * via /match/ready, which can read the answer.
 */

const ENGINE_URL = (import.meta.env.VITE_ENGINE_URL ?? '').replace(/\/+$/, '');

// A wake takes about a minute. Re-sending it more often than this only queues
// requests on an instance that is already starting.
const MIN_INTERVAL_MS = 20_000;
let lastSent = 0;

export function wakeEngine(force = false): void {
  if (!ENGINE_URL) return; // development: the engine runs locally and never sleeps
  const now = Date.now();
  if (!force && now - lastSent < MIN_INTERVAL_MS) return;
  lastSent = now;
  fetch(`${ENGINE_URL}/health`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {
    // Nothing to do: the next call tries again, and the match request itself
    // reports properly if the engine really is down.
  });
}
