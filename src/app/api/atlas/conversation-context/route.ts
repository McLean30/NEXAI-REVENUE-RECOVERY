import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";

/**
 * POST /api/atlas/conversation-context — the NRR 10 tool for conversation_assist.
 * Authorization: Bearer <intelligence_token from the scenario inputs>; body { request_id }.
 * Returns ONE conversation's context while the run is active (≤10 minutes). Off unless
 * NRR_ATLAS_ENDPOINTS_ENABLED=true and NRR_ATLAS_TOOLS_DB_SECRET is set.
 */
const NO_STORE = { "cache-control": "no-store", "content-type": "application/json" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request): Promise<Response> {
  if (process.env.NRR_ATLAS_ENDPOINTS_ENABLED !== "true") return new Response(null, { status: 404, headers: NO_STORE });
  const secret = process.env.NRR_ATLAS_TOOLS_DB_SECRET ?? "";
  if (secret.length < 32) return Response.json({ ok: false, status: "not_configured" }, { status: 503, headers: NO_STORE });
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  let body: { request_id?: unknown } = {};
  try { const t = await req.text(); if (t.length > 2048) throw new Error("too large"); body = t ? JSON.parse(t) : {}; } catch { return Response.json({ ok: false, status: "bad_request" }, { status: 400, headers: NO_STORE }); }
  if (typeof body.request_id !== "string" || !UUID.test(body.request_id) || token.length < 32 || token.length > 200) return Response.json({ ok: false, status: "unauthenticated" }, { status: 401, headers: NO_STORE });
  const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { data, error } = await db.rpc("nrr_atlas_assist_context", { p_secret: secret, p_request_id: body.request_id, p_token: token });
  if (error || !data) return Response.json({ ok: false, status: "unauthenticated" }, { status: 401, headers: NO_STORE });
  return Response.json({ ok: true, ...data }, { status: 200, headers: NO_STORE });
}
