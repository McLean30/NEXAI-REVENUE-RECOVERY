import "server-only";
/**
 * /api/internal/* — for schedulers (e.g. a Vercel cron entry, NOT created) and Make callbacks.
 * Authorization: Bearer NRR_INTERNAL_API_SECRET (≥32 chars). Missing secret = the endpoint
 * doesn't exist (404). Constant-time comparison; no body echo; no-store.
 */
import { timingSafeEqual } from "node:crypto";
import { liveConfig } from "./config";

export const NO_STORE = { "cache-control": "no-store", "content-type": "application/json" };

export function internalAuth(req: Request, env: Record<string, string | undefined> = process.env): Response | null {
  const secret = liveConfig(env).internalApiSecret;
  if (!secret) return new Response(null, { status: 404, headers: NO_STORE });
  const auth = req.headers.get("authorization") ?? "";
  const given = Buffer.from(auth.startsWith("Bearer ") ? auth.slice(7).trim() : "");
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return Response.json({ ok: false, status: "unauthenticated" }, { status: 401, headers: NO_STORE });
  return null;
}

export async function readSmallJson(req: Request, max = 4096): Promise<Record<string, unknown> | null> {
  try { const t = await req.text(); if (t.length > max) return null; const v = t ? JSON.parse(t) : {}; return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}
