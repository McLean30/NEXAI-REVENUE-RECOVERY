/**
 * Password-only DEMO access (NRR_DEMO_MODE=true).
 *
 * - The shared password lives only in the server-side secret
 *   NRR_DEMO_ACCESS_PASSWORD. It is never sent to the browser.
 * - A correct password yields a signed, expiring session token stored in an
 *   HttpOnly, SameSite cookie. The token contains no password and no personal
 *   data: just version, issue time, expiry and a random id, HMAC-signed with a
 *   key derived from the secret (changing the password ends all sessions).
 * - Demo access only unlocks the fictional demo data layer. It never grants
 *   any Supabase identity, so database Row Level Security is unaffected.
 *
 * Uses Web Crypto only, so it runs in the proxy and in Server Actions.
 */

export const DEMO_SESSION_COOKIE = "nrr_demo_session";
export const DEMO_SESSION_MAX_AGE_SECONDS = 8 * 60 * 60; // 8 hours
const MAX_PASSWORD_LENGTH = 200;

const enc = new TextEncoder();

export function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64Url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function sha256(data: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

/** Constant-time comparison of equal-length byte arrays. */
function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function signingKey(secret: string): Promise<CryptoKey> {
  const raw = await sha256(`nrr-demo-session-v1:${secret}`);
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** The configured demo password, or null when not set (access is then denied). */
export function getDemoAccessPassword(): string | null {
  const v = process.env.NRR_DEMO_ACCESS_PASSWORD;
  return v && v.length > 0 ? v : null;
}

/** Compare a submitted password with the secret in constant time (via hashes). */
export async function demoPasswordMatches(input: unknown, secret: string): Promise<boolean> {
  if (typeof input !== "string" || input.length === 0 || input.length > MAX_PASSWORD_LENGTH) return false;
  const [a, b] = await Promise.all([sha256(input), sha256(secret)]);
  return equalBytes(a, b);
}

interface Payload {
  v: 1;
  iat: number;
  exp: number;
  sid: string;
}

export async function createDemoSessionToken(secret: string, nowMs = Date.now(), maxAgeSeconds = DEMO_SESSION_MAX_AGE_SECONDS): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const payload: Payload = { v: 1, iat, exp: iat + maxAgeSeconds, sid: crypto.randomUUID() };
  const body = toB64Url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(secret), enc.encode(body)));
  return `${body}.${toB64Url(sig)}`;
}

export type DemoSessionCheck = { valid: true; expiresAt: number; sessionId: string } | { valid: false; reason: "missing" | "invalid" | "expired" | "not_configured" };

export async function verifyDemoSessionToken(token: string | undefined | null, secret: string | null, nowMs = Date.now()): Promise<DemoSessionCheck> {
  if (!secret) return { valid: false, reason: "not_configured" };
  if (!token) return { valid: false, reason: "missing" };
  const parts = token.split(".");
  if (parts.length !== 2 || token.length > 1000) return { valid: false, reason: "invalid" };
  const sig = fromB64Url(parts[1]);
  const bodyBytes = fromB64Url(parts[0]);
  if (!sig || !bodyBytes) return { valid: false, reason: "invalid" };
  const ok = await crypto.subtle.verify("HMAC", await signingKey(secret), sig as BufferSource, enc.encode(parts[0]));
  if (!ok) return { valid: false, reason: "invalid" };
  let payload: Payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bodyBytes));
  } catch {
    return { valid: false, reason: "invalid" };
  }
  if (payload.v !== 1 || typeof payload.exp !== "number" || typeof payload.iat !== "number" || typeof payload.sid !== "string") return { valid: false, reason: "invalid" };
  const now = Math.floor(nowMs / 1000);
  if (payload.iat > now + 60) return { valid: false, reason: "invalid" };
  if (payload.exp <= now) return { valid: false, reason: "expired" };
  return { valid: true, expiresAt: payload.exp * 1000, sessionId: payload.sid.slice(0, 64) };
}

/** Cookie attributes for the demo session (HttpOnly, SameSite, Secure in production). */
export function demoSessionCookieOptions(maxAgeSeconds = DEMO_SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: maxAgeSeconds,
  };
}
