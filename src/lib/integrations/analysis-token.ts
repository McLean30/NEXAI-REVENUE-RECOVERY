/**
 * Signed hand-off of an NRR 01 analysis to NRR 02.
 *
 * NRR 01 returns its validated analysis together with a token: an HMAC over
 * the session id, expiry and a SHA-256 of the analysis, keyed from the demo
 * secret. NRR 02 accepts the analysis back from the browser only if the token
 * matches the same session and the exact same content, so NRR 01 doesn't have
 * to run again and the browser can't substitute its own "analysis".
 */

import { fromB64Url, toB64Url } from "@/lib/auth/demo-session";

export const ANALYSIS_TOKEN_TTL_SECONDS = 2 * 60 * 60;
const enc = new TextEncoder();

async function key(secret: string) {
  const raw = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(`nrr-analysis-handoff-v1:${secret}`)));
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function digest(content: string) {
  return toB64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(content))));
}

/** `content` must be a canonical serialisation (same object → same string). */
export async function signAnalysis(secret: string, sessionId: string, content: string, nowMs = Date.now()): Promise<string> {
  const payload = { sid: sessionId, exp: Math.floor(nowMs / 1000) + ANALYSIS_TOKEN_TTL_SECONDS, h: await digest(content) };
  const body = toB64Url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body)));
  return `${body}.${toB64Url(sig)}`;
}

export type AnalysisTokenCheck = { valid: true } | { valid: false; reason: "invalid" | "expired" | "other_session" | "changed" };

export async function verifyAnalysis(token: unknown, secret: string, sessionId: string, content: string, nowMs = Date.now()): Promise<AnalysisTokenCheck> {
  if (typeof token !== "string" || token.length > 1000) return { valid: false, reason: "invalid" };
  const [body, sigText, extra] = token.split(".");
  if (!body || !sigText || extra !== undefined) return { valid: false, reason: "invalid" };
  const sig = fromB64Url(sigText);
  const bodyBytes = fromB64Url(body);
  if (!sig || !bodyBytes) return { valid: false, reason: "invalid" };
  if (!(await crypto.subtle.verify("HMAC", await key(secret), sig as BufferSource, enc.encode(body)))) return { valid: false, reason: "invalid" };
  let p: { sid?: unknown; exp?: unknown; h?: unknown };
  try {
    p = JSON.parse(new TextDecoder().decode(bodyBytes));
  } catch {
    return { valid: false, reason: "invalid" };
  }
  if (typeof p.exp !== "number" || p.exp <= Math.floor(nowMs / 1000)) return { valid: false, reason: "expired" };
  if (p.sid !== sessionId) return { valid: false, reason: "other_session" };
  if (p.h !== (await digest(content))) return { valid: false, reason: "changed" };
  return { valid: true };
}
