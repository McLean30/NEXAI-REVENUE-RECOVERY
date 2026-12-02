/**
 * Session cookie settings shared by every Supabase client (server, proxy, browser).
 * Supabase's defaults (path "/", SameSite=Lax, 400-day lifetime, refreshed on use)
 * plus Secure in production, so the session only ever travels over HTTPS.
 */
export const SESSION_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax" as const,
  maxAge: 400 * 24 * 60 * 60,
  secure: process.env.NODE_ENV === "production",
};
