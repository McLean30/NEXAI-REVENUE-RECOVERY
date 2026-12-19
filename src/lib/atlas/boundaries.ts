import "server-only";
/**
 * Future Atlas intelligence boundaries (for the Make NRR 10A–10D sub-scenarios):
 *
 *   POST /api/atlas/customer-intelligence     customers, dormancy, service due
 *   POST /api/atlas/campaign-intelligence     campaigns, replies, triage counts
 *   POST /api/atlas/revenue-performance       quotations, recovered revenue, commission
 *   POST /api/atlas/operational-intelligence  SMS health, inbox workload
 *
 * PREPARED, NOT ACTIVE: each answers 404 unless NRR_ATLAS_ENDPOINTS_ENABLED=true.
 * When enabled they require a signed-in staff session and return aggregate
 * facts only (no names, emails or numbers), limited by Row Level Security to
 * the clients that person can see. Body: { "client_id": "<uuid>" | null }.
 * Machine access for Make (signed requests) is not implemented yet.
 */

import { getStaffAccess } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { gatherAtlasFacts, type AtlasFacts } from "./facts";

export type Boundary = "customer" | "campaign" | "revenue" | "operational";
const NO_STORE = { "cache-control": "no-store" };

export function pickBoundary(b: Boundary, f: AtlasFacts): Record<string, unknown> {
  const base = { scope: f.scope, generated_at: f.generatedAt, units: { money: "GBP_minor" } };
  switch (b) {
    case "customer": return { ...base, customers: f.customers, top_services: f.topServices };
    case "campaign": return { ...base, campaigns: f.campaigns, replies: f.replies };
    case "revenue": return { ...base, quotations: f.quotations, revenue: f.revenue };
    case "operational": return { ...base, sms: f.sms, replies: f.replies };
  }
}

export async function handleAtlasBoundary(b: Boundary, req: Request, env: Record<string, string | undefined> = process.env): Promise<Response> {
  if (env.NRR_ATLAS_ENDPOINTS_ENABLED !== "true") return new Response(null, { status: 404, headers: NO_STORE });
  const access = await getStaffAccess();
  if (access.status !== "staff") return Response.json({ ok: false, status: "unauthenticated" }, { status: 401, headers: NO_STORE });
  let body: unknown = {};
  try { body = await req.json(); } catch { /* empty body = all visible clients */ }
  const raw = (body as { client_id?: unknown })?.client_id ?? null;
  if (raw !== null && (typeof raw !== "string" || !isUuid(raw))) return Response.json({ ok: false, status: "bad_request" }, { status: 400, headers: NO_STORE });
  if (raw === null && access.staff.role !== "owner" && access.staff.role !== "admin") return Response.json({ ok: false, status: "forbidden" }, { status: 403, headers: NO_STORE });
  const facts = await gatherAtlasFacts(await createSupabaseServerClient(), raw);
  if (raw !== null && facts.scope.clientCount === 0) return Response.json({ ok: false, status: "not_found" }, { status: 404, headers: NO_STORE });
  return Response.json({ ok: true, ...pickBoundary(b, facts) }, { headers: NO_STORE });
}
