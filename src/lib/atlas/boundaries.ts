import "server-only";
/**
 * Atlas specialist endpoints — read-only intelligence for NRR 10's four tools:
 *
 *   POST /api/atlas/customer-intelligence     customers, eligibility, dormancy, service due, top services
 *   POST /api/atlas/campaign-intelligence     campaign counts, reply triage counts
 *   POST /api/atlas/revenue-performance       quotations, recovered revenue, commission, Revenue Intelligence (integer pence)
 *   POST /api/atlas/operational-intelligence  SMS phone health, inbox workload, capacity and follow-up queues
 *
 * DISABLED unless NRR_ATLAS_ENDPOINTS_ENABLED=true (returns 404).
 *
 * Two ways in, both tied to an operator:
 *  1. Operator session (signed-in staff). Body { "client_id": "<uuid>" | null };
 *     null (all clients) is owners/admins only. Figures are read through Row
 *     Level Security, so only clients that person can see are counted.
 *  2. Make tool call during an Atlas request: header
 *     `Authorization: Bearer <intelligence_token>` and body { "request_id": "<uuid>" }.
 *     Returns ONLY that request's facts snapshot (gathered as the operator who
 *     asked, at the time they asked), for 15 minutes while the run is
 *     unfinished. Needs NRR_ATLAS_TOOLS_DB_SECRET and the database switch
 *     (scripts/db/activate-atlas-tools.sql, not run).
 *
 * Output is aggregate only — no names, emails, numbers or message text. A
 * value that couldn't be read is null, never 0. Money is integer GBP pence.
 */

import { createClient } from "@supabase/supabase-js";
import { getStaffAccess } from "@/lib/auth/staff";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { gatherAtlasFacts, type AtlasFacts } from "./facts";

export type Boundary = "customer" | "campaign" | "revenue" | "operational";
const NO_STORE = { "cache-control": "no-store" };
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: NO_STORE });

/** Minimal slice of the facts for each tool. */
export function pickBoundary(b: Boundary, f: Partial<AtlasFacts>): Record<string, unknown> {
  const base = { scope: f.scope ?? null, generated_at: f.generatedAt ?? null, units: { money: "GBP_minor" } };
  switch (b) {
    case "customer": return { ...base, customers: f.customers ?? null, top_services: (f.topServices ?? []).slice(0, 8), customer_intelligence: f.customerIntelligence ?? null };
    case "campaign": return { ...base, campaigns: f.campaigns ?? null, replies: f.replies ?? null };
    case "revenue": return { ...base, quotations: f.quotations ?? null, revenue: f.revenue ?? null, revenue_intelligence: f.intelligence ?? null };
    case "operational": {
      const ri = f.intelligence;
      return {
        ...base, sms: f.sms ?? null, replies: f.replies ?? null,
        capacity: ri ? { tomorrow: ri.tomorrow, free_places_next_7_days: ri.freePlacesNext7 } : null,
        follow_up: ri ? { awaiting_client_updates: ri.awaitingClientUpdates, completed_unpaid: ri.completedUnpaid, attribution_issues: ri.attributionIssues, price_review: ri.priceReview } : null,
      };
    }
  }
}

// Simple per-instance limiter (best effort on serverless; the database checks are the real boundary).
const hits = new Map<string, number[]>();
export function rateLimited(key: string, now = Date.now(), max = 30, windowMs = 60_000): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > max;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { code?: string } | null }> };

export interface BoundaryDeps {
  env?: Record<string, string | undefined>;
  toolDb?: Db;
  session?: () => Promise<{ userId: string; isAdmin: boolean } | null>;
  facts?: (clientId: string | null) => Promise<AtlasFacts>;
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > 4096) return null;
  try {
    const t = await req.text();
    if (t.length > 4096) return null;
    const b = t ? JSON.parse(t) : {};
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

export async function handleAtlasBoundary(b: Boundary, req: Request, deps: BoundaryDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (env.NRR_ATLAS_ENDPOINTS_ENABLED !== "true") return new Response(null, { status: 404, headers: NO_STORE });
  const body = await readBody(req);
  if (!body) return json(400, { ok: false, status: "bad_request" });
  const auth = req.headers.get("authorization") ?? "";

  // 2. Make tool call with the single-request token.
  if (auth.startsWith("Bearer ")) {
    const token = auth.slice(7).trim();
    const requestId = body.request_id;
    const secret = env.NRR_ATLAS_TOOLS_DB_SECRET ?? "";
    if (secret.length < 32) return json(503, { ok: false, status: "not_configured" });
    if (typeof requestId !== "string" || !isUuid(requestId) || token.length < 32 || token.length > 200) return json(401, { ok: false, status: "unauthenticated" });
    if (rateLimited(`tool:${requestId}`)) return json(429, { ok: false, status: "rate_limited" });
    const db = deps.toolDb ?? (createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } }) as unknown as Db);
    const { data, error } = await db.rpc("nrr_atlas_tool_facts", { p_secret: secret, p_request_id: requestId, p_token: token });
    if (error || !data) return json(401, { ok: false, status: "unauthenticated" });
    const d = data as { request_id: string; client_id: string | null; facts: Partial<AtlasFacts> | null };
    return json(200, { ok: true, request_id: d.request_id, ...pickBoundary(b, d.facts ?? {}) });
  }

  // 1. Operator session.
  const who = deps.session ? await deps.session() : await (async () => {
    const access = await getStaffAccess();
    return access.status === "staff" ? { userId: access.staff.userId, isAdmin: access.staff.role === "owner" || access.staff.role === "admin" } : null;
  })();
  if (!who) return json(401, { ok: false, status: "unauthenticated" });
  if (rateLimited(`op:${who.userId}`)) return json(429, { ok: false, status: "rate_limited" });
  const raw = body.client_id ?? null;
  if (raw !== null && (typeof raw !== "string" || !isUuid(raw))) return json(400, { ok: false, status: "bad_request" });
  if (raw === null && !who.isAdmin) return json(403, { ok: false, status: "forbidden" });
  const facts = deps.facts ? await deps.facts(raw) : await gatherAtlasFacts(await createSupabaseServerClient(), raw);
  // A client the operator can't see reads as not found (never as zeros).
  if (raw !== null && facts.scope.clientCount === 0) return json(404, { ok: false, status: "not_found" });
  return json(200, { ok: true, ...pickBoundary(b, facts) });
}
