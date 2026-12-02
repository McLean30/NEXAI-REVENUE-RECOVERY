/**
 * Live session lifetime (single owner, password-only sign-in).
 *
 * Supabase's Free plan has no server-side session limits (sessions never expire
 * on their own), so the dashboard enforces them against server-side records:
 *
 *  - Absolute limit: 30 days from sign-in, measured from auth.sessions.created_at
 *    (written only by Supabase Auth). Checked on every page, Server Action and
 *    API request (public.nrr_session_check), and early in the proxy from the
 *    signed `amr` sign-in time in the access token.
 *  - Inactivity limit: 7 days since the session was last used, from a
 *    server-side last-seen record updated on every authorised request.
 *  - When either limit is passed the session is revoked in Supabase (so its
 *    refresh token stops working everywhere) and the user is sent to sign in.
 *  - Cookies last 30 days (renewed when the 1-hour access token is refreshed),
 *    so the browser never keeps a session longer than the absolute limit allows
 *    it to be used.
 */

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_IDLE_TIMEOUT_SECONDS = 7 * 24 * 60 * 60;

/** True when a session's server-side age or idle time is past the limits. */
export function isSessionOverLimits(row: { age_seconds: number; idle_seconds: number }): boolean {
  return row.age_seconds > SESSION_MAX_AGE_SECONDS || row.idle_seconds > SESSION_IDLE_TIMEOUT_SECONDS;
}

interface AmrEntry { method?: unknown; timestamp?: unknown }

/** When the user last proved their password (seconds since epoch), from verified JWT claims. null = unknown. */
export function passwordSignInTime(claims: { amr?: unknown } | null | undefined): number | null {
  const amr = Array.isArray(claims?.amr) ? (claims!.amr as AmrEntry[]) : [];
  const times = amr
    .filter((e) => e && typeof e.timestamp === "number" && Number.isFinite(e.timestamp))
    .map((e) => ({ method: e.method, t: e.timestamp as number }));
  const password = times.filter((e) => e.method === "password").map((e) => e.t);
  const pick = password.length ? password : times.map((e) => e.t);
  return pick.length ? Math.max(...pick) : null;
}

/**
 * Proxy's early check on verified claims: true only when the signed sign-in time
 * shows the session is past the absolute limit. If the time isn't present it
 * returns false and leaves the decision to the authoritative server-side check
 * (public.nrr_session_check on every page, action and API request).
 */
export function isSessionTooOld(claims: { amr?: unknown } | null | undefined, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const t = passwordSignInTime(claims);
  return t !== null && nowSeconds - t > SESSION_MAX_AGE_SECONDS;
}
