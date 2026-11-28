/**
 * Keeps the AI engine awake for as long as this gateway is awake.
 *
 * Both services run on Render's free tier, which stops an instance after
 * about fifteen minutes without inbound traffic. A Cloudflare Worker pings
 * both on a schedule, and that works for the gateway but not for the engine:
 * a Worker's scheduled request is cut off after about 30 seconds, and a
 * sleeping engine takes about a minute to start. Every ping was abandoned
 * before the engine came up, so the engine stayed asleep through the whole
 * window -- observed on 28 November, when its first request of the day at
 * 10:39 UTC was a 68-second cold start despite pings every five minutes since
 * 06:00.
 *
 * The gateway starts in seconds, so the Worker does keep it awake. This loop
 * runs inside it with a timeout long enough to wait out a cold start, so the
 * engine wakes within a minute of the gateway waking and stays up while the
 * gateway does. Outside the Worker's window the gateway idles and stops, this
 * stops with it, and the engine follows -- so the free plan's instance-hours
 * are spent only when someone might be using the site.
 *
 * Fire-and-forget: a failed ping is logged and the next one tries again. It
 * never affects a request.
 */

const DEFAULT_INTERVAL_MS = 4 * 60 * 1000; // under Render's ~15 min idle limit
const PING_TIMEOUT_MS = 150_000; // longer than the worst cold start observed (~130 s)

export function startEngineKeepAlive(engineUrl: string, intervalMs = DEFAULT_INTERVAL_MS) {
  if (!engineUrl || intervalMs <= 0) return () => undefined;

  const target = `${engineUrl.replace(/\/+$/, '')}/health`;
  let inFlight = false;

  const ping = async () => {
    // One at a time: a cold start can outlast the interval, and stacking
    // requests on a waking instance helps nothing.
    if (inFlight) return;
    inFlight = true;
    const started = Date.now();
    try {
      const response = await fetch(target, { signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
      const elapsed = Date.now() - started;
      // Only worth a log line when it was slow or failed; a healthy warm
      // engine answers in well under a second every few minutes.
      if (!response.ok || elapsed > 5_000) {
        console.log(`engine keep-alive: ${response.status} in ${elapsed}ms`);
      }
    } catch (err) {
      console.warn(`engine keep-alive failed after ${Date.now() - started}ms:`, (err as Error).name);
    } finally {
      inFlight = false;
    }
  };

  void ping(); // wake it as soon as the gateway starts
  const timer = setInterval(() => void ping(), intervalMs);
  timer.unref(); // never keep the process alive on its own
  return () => clearInterval(timer);
}
