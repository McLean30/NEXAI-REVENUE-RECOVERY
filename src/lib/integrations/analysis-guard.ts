/**
 * Cost control for AI analysis requests (in memory, per server instance).
 *
 * - Per session: 5 analyses per 10 minutes. Per IP: 10 per 10 minutes.
 *   Globally: 30 per hour. Every request that reaches Make.com counts,
 *   successful or not.
 * - Only one analysis at a time per session, and at most 3 at once overall,
 *   so double-clicks or parallel tabs can't trigger duplicate AI runs.
 *
 * On Vercel each instance keeps its own counters, so these are basic
 * safeguards for the fictional demo, not hard guarantees.
 */

interface Window { times: number[] }

export interface AnalysisGuardOptions {
  perSession?: number;
  perIp?: number;
  windowMs?: number;
  global?: number;
  globalWindowMs?: number;
  maxConcurrent?: number;
}

export type GuardDecision =
  | { allowed: true; release: () => void }
  | { allowed: false; reason: "in_progress" | "busy" | "rate_limited"; retryAfterMs?: number };

export function createAnalysisGuard(o: AnalysisGuardOptions = {}) {
  const perSession = o.perSession ?? 5;
  const perIp = o.perIp ?? 10;
  const windowMs = o.windowMs ?? 10 * 60_000;
  const globalMax = o.global ?? 30;
  const globalWindowMs = o.globalWindowMs ?? 60 * 60_000;
  const maxConcurrent = o.maxConcurrent ?? 3;

  const windows = new Map<string, Window>();
  const inFlight = new Set<string>();

  const prune = (key: string, span: number, now: number) => {
    const w = windows.get(key) ?? { times: [] };
    w.times = w.times.filter((t) => now - t < span);
    windows.set(key, w);
    return w;
  };
  const waitFor = (w: Window, span: number, now: number) => Math.max(1000, w.times[0] + span - now);

  return {
    /** Reserve a slot. Call release() when the request finishes. */
    acquire(sessionId: string, ip: string, now = Date.now()): GuardDecision {
      if (inFlight.has(sessionId)) return { allowed: false, reason: "in_progress" };
      if (inFlight.size >= maxConcurrent) return { allowed: false, reason: "busy", retryAfterMs: 15_000 };
      const s = prune(`s:${sessionId}`, windowMs, now);
      const i = prune(`i:${ip}`, windowMs, now);
      const g = prune("global", globalWindowMs, now);
      if (s.times.length >= perSession) return { allowed: false, reason: "rate_limited", retryAfterMs: waitFor(s, windowMs, now) };
      if (i.times.length >= perIp) return { allowed: false, reason: "rate_limited", retryAfterMs: waitFor(i, windowMs, now) };
      if (g.times.length >= globalMax) return { allowed: false, reason: "rate_limited", retryAfterMs: waitFor(g, globalWindowMs, now) };
      s.times.push(now);
      i.times.push(now);
      g.times.push(now);
      inFlight.add(sessionId);
      if (windows.size > 5_000) windows.delete(windows.keys().next().value!);
      let released = false;
      return {
        allowed: true,
        release: () => {
          if (released) return;
          released = true;
          inFlight.delete(sessionId);
        },
      };
    },
  };
}

export const analysisGuard = createAnalysisGuard();

/** Separate limits for NRR 02 campaign creation (same defaults). */
export const campaignGuard = createAnalysisGuard();

/** Separate limits for NRR 03 campaign preparation (same defaults). */
export const preparationGuard = createAnalysisGuard();

/** Separate limits for NRR 04 reply analysis (same defaults). */
export const replyGuard = createAnalysisGuard();

/** Stricter limits for creating Brevo drafts: 3 per session and 5 per IP per 10 minutes, 10 per hour overall. */
export const draftGuard = createAnalysisGuard({ perSession: 3, perIp: 5, global: 10 });
