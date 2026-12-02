import { SESSION_MAX_AGE_SECONDS } from "@/lib/auth/session-policy";

/**
 * Session cookie settings shared by every Supabase client (server, proxy, browser).
 * Lifetime 30 days, the same as the absolute session limit (Supabase's own
 * default is 400 days). SameSite=Lax, and Secure in production so the session
 * only ever travels over HTTPS. The limits themselves are enforced on the server
 * (see session-policy.ts); the cookie lifetime only stops the browser keeping
 * a session longer than it could be used.
 */
export const SESSION_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax" as const,
  maxAge: SESSION_MAX_AGE_SECONDS,
  secure: process.env.NODE_ENV === "production",
};
