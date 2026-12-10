import "server-only";
/**
 * HTTP handlers for the two slow, outward-facing delivery steps (they wait for
 * Make.com / Brevo, so they run as API routes with a 60 s limit):
 *   POST /api/campaigns/live-draft  create ONE unsent live Brevo draft (NRR 03 live route)
 *   POST /api/campaigns/send        send an approved campaign (Brevo sendNow), once
 * Same-origin staff session, owner/admin only, explicit confirmations; the
 * database enforces the same rules again.
 */

import { authoriseLiveRequest, type LiveAuth } from "@/lib/integrations/live-auth";
import { readJsonObject, clientIp } from "@/lib/integrations/endpoint-guards";
import { draftGuard, type createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { isUuid } from "@/lib/data/supabase-clients";
import { createLiveDraft, sendApproved, type DeliveryDeps } from "./delivery-server";
import { LIVE_DRAFT_CONFIRMATION, SEND_CONFIRMATION } from "./delivery";

export interface RouteDeps extends DeliveryDeps { auth?: (req: Request) => Promise<LiveAuth>; guard?: ReturnType<typeof createAnalysisGuard> }

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
const refuse = (status: number, code: string, message: string) => json({ ok: false, code, message }, status);

async function begin(req: Request, deps: RouteDeps) {
  const auth = await (deps.auth ?? authoriseLiveRequest)(req);
  if (!auth.ok) {
    return { error: auth.reason === "unauthenticated" ? refuse(401, "unauthenticated", "Please sign in.") : refuse(403, "forbidden", "Your role can't do that.") } as const;
  }
  if (auth.ctx.role !== "owner" && auth.ctx.role !== "admin") return { error: refuse(403, "forbidden", "Only an owner or admin can prepare or send live campaigns.") } as const;
  return { ctx: auth.ctx } as const;
}

async function withGuard(deps: RouteDeps, userId: string, req: Request, run: () => Promise<Response>): Promise<Response> {
  const decision = (deps.guard ?? draftGuard).acquire(userId, clientIp(req));
  if (!decision.allowed) return refuse(decision.reason === "rate_limited" ? 429 : 409, decision.reason === "rate_limited" ? "too_many_requests" : "in_progress",
    decision.reason === "rate_limited" ? "Too many attempts. Please wait a moment." : "Another Brevo step is already running. Please wait for it to finish.");
  try { return await run(); } finally { decision.release(); }
}

export async function handleLiveDraftRequest(req: Request, deps: RouteDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const input = await readJsonObject(req, 2_000);
  if (!input || typeof input.campaign_id !== "string" || !isUuid(input.campaign_id)) return refuse(400, "bad_request", "Invalid request.");
  const c = input.confirmations as Record<string, unknown> | undefined;
  if (input.confirmation !== LIVE_DRAFT_CONFIRMATION || !c || c.content_reviewed !== true || c.audience_reviewed !== true || c.sender_confirmed !== true) {
    return refuse(400, "not_confirmed", "Confirm that you reviewed the content, the audience and the sender before creating the live Brevo draft.");
  }
  const campaignId = input.campaign_id;
  return withGuard(deps, b.ctx.userId, req, async () => {
    try {
      const r = await createLiveDraft(b.ctx.db, campaignId, { acknowledgeExisting: input.acknowledge_existing === true }, deps);
      return r.ok ? json(r) : json(r, r.status);
    } catch (e) {
      const notReady = (e as Error).message === "not_ready";
      return refuse(notReady ? 503 : 500, notReady ? "not_ready" : "error", notReady ? "This needs the campaign delivery database update, which hasn't been applied yet." : "Something went wrong. Nothing was created.");
    }
  });
}

export async function handleSendRequest(req: Request, deps: RouteDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const input = await readJsonObject(req, 2_000);
  if (!input || typeof input.campaign_id !== "string" || !isUuid(input.campaign_id) || typeof input.approval_fingerprint !== "string"
      || !/^[0-9a-f]{64}$/.test(input.approval_fingerprint) || !Number.isSafeInteger(input.confirm_recipients)) {
    return refuse(400, "bad_request", "Invalid request.");
  }
  if (input.confirmation !== SEND_CONFIRMATION) return refuse(400, "not_confirmed", "Use the send confirmation to send a campaign.");
  const campaignId = input.campaign_id;
  return withGuard(deps, b.ctx.userId, req, async () => {
    try {
      const r = await sendApproved(b.ctx.db, campaignId, { fingerprint: input.approval_fingerprint as string, confirmRecipients: input.confirm_recipients as number }, deps);
      return r.ok ? json(r) : json(r, r.status);
    } catch (e) {
      const notReady = (e as Error).message === "not_ready";
      return refuse(notReady ? 503 : 500, notReady ? "not_ready" : "error", notReady ? "This needs the campaign delivery database update, which hasn't been applied yet." : "Something went wrong before anything was sent.");
    }
  });
}
