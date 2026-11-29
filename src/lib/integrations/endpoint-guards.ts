import "server-only";
/**
 * Shared protections for the demo AI endpoints (NRR 01, NRR 02):
 * demo mode, a valid demo session (checked here as well as in the proxy),
 * same-origin requests, bounded JSON bodies and friendly JSON errors.
 */

import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SESSION_COOKIE, getDemoAccessPassword, verifyDemoSessionToken } from "@/lib/auth/demo-session";

export interface EndpointDeps {
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  demoMode?: boolean;
  timeoutMs?: number;
}

export type ErrorTable<C extends string> = Record<C, [status: number, message: string, retryable: boolean]>;

export interface ErrorBody<C extends string> {
  ok: false;
  code: C;
  message: string;
  retryable: boolean;
  retry_after_seconds?: number;
  missing_fields?: string[];
}

export function jsonError<C extends string>(table: ErrorTable<C>, code: C, extra: { retryAfterMs?: number; missing?: string[] } = {}): Response {
  const [status, message, retryable] = table[code];
  const body: ErrorBody<C> = { ok: false, code, message, retryable };
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (extra.retryAfterMs) {
    body.retry_after_seconds = Math.ceil(extra.retryAfterMs / 1000);
    headers["retry-after"] = String(body.retry_after_seconds);
  }
  if (extra.missing?.length) body.missing_fields = extra.missing.slice(0, 20);
  return Response.json(body, { status, headers });
}

export function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    if (new URL(origin).host !== host.split(",")[0].trim()) return false;
  } catch {
    return false;
  }
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin";
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for")?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim().slice(0, 64);
}

export type Authorised = { ok: true; sessionId: string; secret: string; env: Record<string, string | undefined> };
export type Refused = { ok: false; reason: "demo_only" | "unauthenticated" | "forbidden" };

/** Demo mode → valid session → same origin. */
export async function authoriseDemoRequest(req: Request, deps: EndpointDeps): Promise<Authorised | Refused> {
  if (!(deps.demoMode ?? IS_DEMO_MODE)) return { ok: false, reason: "demo_only" };
  const env = deps.env ?? process.env;
  const secret = env === process.env ? getDemoAccessPassword() : env.NRR_DEMO_ACCESS_PASSWORD || null;
  const session = await verifyDemoSessionToken(readCookie(req.headers.get("cookie"), DEMO_SESSION_COOKIE), secret);
  if (!session.valid || !secret) return { ok: false, reason: "unauthenticated" };
  if (!sameOrigin(req)) return { ok: false, reason: "forbidden" };
  return { ok: true, sessionId: session.sessionId, secret, env };
}

/** A JSON object body of at most `maxChars`, or null. */
export async function readJsonObject(req: Request, maxChars: number): Promise<Record<string, unknown> | null> {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return null;
  const raw = await req.text().catch(() => "");
  if (!raw || raw.length > maxChars) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
