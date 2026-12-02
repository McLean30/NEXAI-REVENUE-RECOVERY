/**
 * Basic in-memory login rate limiting for the demo password.
 *
 * - Per client (IP): 5 failed attempts per 15 minutes, then locked until the
 *   window ends.
 * - Globally: 50 failed attempts per 15 minutes across all clients, which slows
 *   guessing spread over many IPs.
 *
 * In-memory state is per server instance. On Vercel each instance keeps its
 * own counters, so this is a basic safeguard rather than a guarantee. That is
 * acceptable for a temporary shared demo password protecting fictional data.
 */

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_CLIENT = 5;
export const MAX_FAILURES_GLOBAL = 50;

interface Bucket {
  failures: number;
  windowStart: number;
}

export function createLoginRateLimiter(opts: { perClient?: number; global?: number; windowMs?: number } = {}) {
  const perClient = opts.perClient ?? MAX_FAILURES_PER_CLIENT;
  const globalMax = opts.global ?? MAX_FAILURES_GLOBAL;
  const windowMs = opts.windowMs ?? LOGIN_WINDOW_MS;
  const clients = new Map<string, Bucket>();
  let global: Bucket = { failures: 0, windowStart: 0 };

  const current = (b: Bucket | undefined, now: number): Bucket =>
    !b || now - b.windowStart >= windowMs ? { failures: 0, windowStart: now } : b;

  return {
    /** Returns the ms until retry is allowed, or 0 if an attempt may be made now. */
    retryAfter(key: string, now = Date.now()): number {
      const c = current(clients.get(key), now);
      global = current(global, now);
      if (c.failures >= perClient) return c.windowStart + windowMs - now;
      if (global.failures >= globalMax) return global.windowStart + windowMs - now;
      return 0;
    },
    recordFailure(key: string, now = Date.now()) {
      const c = current(clients.get(key), now);
      c.failures++;
      clients.set(key, c);
      global = current(global, now);
      global.failures++;
      // Keep memory bounded.
      if (clients.size > 10_000) clients.delete(clients.keys().next().value!);
    },
    recordSuccess(key: string) {
      clients.delete(key);
    },
  };
}

/** Shared limiters for the running server instance. */
export const demoLoginLimiter = createLoginRateLimiter();
/**
 * Live owner sign-in. A first line of defence in front of Supabase Auth's own
 * server-side rate limits (which apply across all instances).
 */
export const ownerLoginLimiter = createLoginRateLimiter();
