import "server-only";
import { after } from "next/server";
import { notifyCampaignError, notifyReplyAnalysed } from "@/lib/push/events";
/**
 * LIVE-mode NRR 01–04 handlers (database-backed).
 *
 * Every handler: same-origin + verified Supabase session + active staff
 * (viewers refused) → validated input → data read AS THE USER under RLS →
 * one server-side Make.com call (never retried) → validated result saved to
 * Supabase → JSON response. The browser never calls Make.com, never sees a
 * webhook URL, and can't supply approval, eligibility or test-mode values.
 *
 * Nothing here sends, schedules or approves email, imports recipients,
 * changes eligibility or contacts customers. Brevo is reached only through
 * NRR 03 and only to create an UNSENT draft after an explicit confirmation.
 */

import { buildCustomerAnalysisPayload, type AnalysisAggregates, type CustomerAnalysisPayload } from "@/lib/contacts/analysis";
import { cleanOffer } from "@/lib/demo/nrr01-payload";
import { buildNrr02Body } from "@/lib/demo/nrr02-payload";
import { buildNrr03Body, buildNrr03DraftCreationBody, type Nrr03DraftInput, type Nrr03Facts } from "@/lib/demo/nrr03-payload";
import { buildNrr04Body } from "@/lib/demo/nrr04-payload";
import { contentFingerprint, DRAFT_CONFIRMATION_TOKEN } from "@/lib/campaigns/preparation";
import { NRR_FIRSTNAME_MARKER } from "@/lib/campaigns/personalisation";
import { campaignFromRow, replyFromRow, type CampaignRow, type ReplyRow } from "@/lib/data/workflow-mappers";
import { withLeadDetails } from "@/lib/data/lead-loaders";
import { isUuid } from "@/lib/data/supabase-clients";
import type { PreparationRecord } from "@/lib/data/demo-campaign-store";
import {
  analysisGuard, campaignGuard, draftGuard, preparationGuard, replyGuard, type createAnalysisGuard,
} from "./analysis-guard";
import { containsContactDetails } from "./contact-details";
import { clientIp, jsonError, readJsonObject, type ErrorTable } from "./endpoint-guards";
import { authoriseLiveRequest, type Db, type LiveAuth } from "./live-auth";
import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeErrorCode } from "./make-webhook";
import { COMMON_ERRORS } from "./nrr01-handler";
import { asAnalysis, parseNrr01Response, type Nrr01Analysis } from "./nrr01-response";
import { parseNrr02Response, type Nrr02Campaign } from "./nrr02-response";
import { readDraft, runPrepare } from "./nrr03-handler";
import { runCreateDraft } from "./nrr03-draft-handler";
import { parseNrr04Response, type Nrr04Analysis } from "./nrr04-response";

export interface LiveDeps {
  auth?: (req: Request) => Promise<LiveAuth>;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  guard?: ReturnType<typeof createAnalysisGuard>;
  /** Push notification events (injectable for tests). */
  notify?: { replyAnalysed?: typeof notifyReplyAnalysed; campaignError?: typeof notifyCampaignError };
}

/** Run after the response is sent (Next.js `after`); outside a request (tests) run straight away. Never throws. */
function later(task: () => Promise<unknown>) {
  const safe = () => task().catch(() => undefined);
  try {
    after(safe);
  } catch {
    void safe();
  }
}

type LiveErrorCode =
  | MakeErrorCode | keyof typeof COMMON_ERRORS | "read_only" | "in_progress" | "too_many_requests" | "contact_details"
  | "no_contacts" | "archived_client" | "unknown_analysis" | "unknown_campaign" | "not_saved" | "already_created"
  | "attempt_uncertain" | "not_confirmed" | "temporary_marker" | "uncertain_outcome" | "not_created"
  | "duplicate_reply" | "unknown_inbound" | "needs_update" | "unknown_segment";

const ERRORS: ErrorTable<LiveErrorCode> = {
  ...COMMON_ERRORS,
  unauthenticated: [401, "Your session has ended. Please sign in again.", false],
  forbidden: [403, "Your account doesn't have access to this. Use the dashboard to run it.", false],
  read_only: [403, "Your role is read-only, so it can't run AI actions.", false],
  unknown_client: [404, "That client wasn't found, or you don't have access to it.", false],
  in_progress: [409, "This is already running. Please wait for it to finish.", false],
  too_many_requests: [429, "Limit reached for now. Please wait before trying again.", true],
  contact_details: [400, "Remove email addresses and telephone numbers before sending text to the AI.", false],
  no_contacts: [409, "This client has no customer contacts yet. Add or import contacts first.", false],
  archived_client: [409, "This client is archived. Restore it before running AI actions.", false],
  unknown_analysis: [404, "That analysis wasn't found for this client. Run the analysis again.", false],
  unknown_campaign: [404, "That campaign wasn't found, or it has been archived.", false],
  not_saved: [500, "The AI finished, but the result couldn't be saved. Nothing was sent. Please try again.", true],
  already_created: [409, "A Brevo draft already exists for this campaign. Tick the confirmation to create another deliberately.", false],
  attempt_uncertain: [409, "A previous attempt may already have created a Brevo draft. Check Brevo, then confirm before trying again.", false],
  not_confirmed: [400, "Use the confirmation step before continuing.", false],
  temporary_marker: [400, "The campaign still contains the temporary [[NRR_FIRSTNAME]] marker. Use the Brevo placeholder instead.", false],
  uncertain_outcome: [502, "The outcome is uncertain: a draft may already exist in Brevo. Check Brevo before trying again.", false],
  not_created: [502, "No Brevo draft was created.", false],
  rejected: [502, "The scenario rejected the request as invalid. Nothing was created.", false],
  duplicate_reply: [409, "This reply has already been analysed for this client. Open the existing record, or confirm to analyse it again.", false],
  unknown_inbound: [409, "That captured reply wasn't found, belongs to another client, or has already been handled.", false],
  unknown_segment: [404, "That segment wasn't found for this client, or it has been archived.", false],
  needs_update: [409, "Linking a customer or reply date needs the Phase 4 database update, which hasn't been applied yet. Nothing was sent.", false],
};

const NO_STORE = { "cache-control": "no-store" };
const ok = (payload: unknown) => Response.json(payload, { headers: NO_STORE });

function text(v: unknown, min: number, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return t.length >= min && t.length <= max ? t : null;
}

async function loadClient(db: Db, id: unknown) {
  if (typeof id !== "string" || !isUuid(id)) return null;
  const { data, error } = await db.from("nrr_clients")
    .select("id, business_name, industry, business_description, services_offered, status").eq("id", id).maybeSingle();
  if (error) throw new Error("client lookup failed");
  return data as { id: string; business_name: string; industry: string; business_description: string | null; services_offered: string[] | null; status: string } | null;
}

async function loadCampaign(db: Db, id: unknown): Promise<{ row: CampaignRow; clientName: string } | null> {
  if (typeof id !== "string" || !isUuid(id)) return null;
  const { data, error } = await db.from("nrr_campaigns").select("*, nrr_clients(business_name)").eq("id", id).eq("status", "draft").maybeSingle();
  if (error) throw new Error("campaign lookup failed");
  if (!data) return null;
  const { nrr_clients: client, ...row } = data as CampaignRow & { nrr_clients: { business_name: string } | null };
  return { row: row as CampaignRow, clientName: client?.business_name ?? "" };
}

/**
 * Truthful, server-derived eligibility facts. For a campaign linked to a
 * segment (Phase 6) the counts are that segment's own members; otherwise the
 * client-wide eligible count is sent and segment coverage isn't claimed.
 * eligibilityVerified stays false: preparing a draft never approves recipients.
 */
async function eligibilityFacts(db: Db, row: CampaignRow, businessName: string): Promise<Nrr03Facts> {
  if (row.segment_id) {
    const { data, error } = await db.rpc("nrr_campaign_audience", { p_campaign_id: row.id });
    if (error) throw new Error("audience failed");
    const a = data as { total?: number; eligible?: number } | null;
    return { businessName, segmentContactCount: Number(a?.total ?? 0), verifiedEligibleContacts: Number(a?.eligible ?? 0), eligibilityVerified: false };
  }
  const { data, error } = await db.rpc("nrr_contact_stats", { p_client_id: row.client_id });
  if (error) throw new Error("stats failed");
  const eligible = Number((data as { marketing_eligible?: number } | null)?.marketing_eligible ?? 0);
  return { businessName, segmentContactCount: null, verifiedEligibleContacts: eligible, eligibilityVerified: false };
}

function draftInput(row: CampaignRow): Nrr03DraftInput | "invalid" | "contact_details" {
  return readDraft({
    campaign_name: row.name, subject_line: row.subject, email_body: row.email_body,
    follow_up_email: row.follow_up_email || null, call_to_action: row.call_to_action, target_segment: row.target_segment,
  });
}

async function begin(req: Request, deps: LiveDeps) {
  const auth = await (deps.auth ?? authoriseLiveRequest)(req);
  if (!auth.ok) return { error: jsonError(ERRORS, auth.reason) } as const;
  return { ctx: auth.ctx, env: deps.env ?? process.env } as const;
}

function guarded<T>(guard: ReturnType<typeof createAnalysisGuard>, userId: string, req: Request, run: () => Promise<T>): Promise<T | Response> {
  const decision = guard.acquire(userId, clientIp(req));
  if (!decision.allowed) return Promise.resolve(jsonError(ERRORS, decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, { retryAfterMs: decision.retryAfterMs }));
  return run().finally(() => decision.release());
}

// --- NRR 01: analyse a real client's customer database (aggregates only) -------

export interface LiveAnalyseResponse {
  ok: true;
  analysis: Nrr01Analysis;
  analysis_id: string;
  meta: {
    test_mode: true; segments_sent: number; contacts_summarised: number; verified_eligible_contacts: number; duration_ms: number; completed_at: string;
    /** Aggregate figures sent with this analysis (no personal data). */
    purchase_date_known_contacts: number;
    customer_segments: CustomerAnalysisPayload["customer_segments"];
  };
}

export async function handleLiveAnalyse(req: Request, deps: LiveDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const { ctx, env } = b;
  const input = await readJsonObject(req, 4_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  const targetCustomer = text(input.target_customer, 1, 500);
  const campaignGoal = text(input.campaign_goal, 1, 500);
  if (!targetCustomer || !campaignGoal || (input.approved_offer != null && typeof input.approved_offer !== "string")) return jsonError(ERRORS, "bad_request");
  const offer = cleanOffer(input.approved_offer);
  if ([targetCustomer, campaignGoal, offer ?? ""].some(containsContactDetails)) return jsonError(ERRORS, "contact_details");
  const client = await loadClient(ctx.db, input.client_id);
  if (!client) return jsonError(ERRORS, "unknown_client");
  if (client.status === "archived") return jsonError(ERRORS, "archived_client");
  const url = getMakeWebhookUrl("MAKE_NRR01_WEBHOOK_URL", env);
  if (!url) return jsonError(ERRORS, "not_configured");
  const { data: agg, error } = await ctx.db.rpc("nrr_contact_analysis", { p_client_id: client.id });
  if (error || !agg) return jsonError(ERRORS, "unavailable");
  const aggregates = agg as AnalysisAggregates;
  if (!aggregates.total) return jsonError(ERRORS, "no_contacts");

  return guarded(deps.guard ?? analysisGuard, ctx.userId, req, async () => {
    const payload = buildCustomerAnalysisPayload(
      { businessName: client.business_name, industry: client.industry, businessDescription: client.business_description ?? "", servicesOffered: client.services_offered ?? [] },
      aggregates,
      campaignGoal,
    );
    const body = {
      business_name: client.business_name,
      business_description: client.business_description ?? "",
      services: client.services_offered ?? [],
      target_customer: targetCustomer,
      campaign_goal: campaignGoal,
      customer_segments: payload.customer_segments,
      approved_offer: offer,
      test_mode: true as const,
    };
    const result = await callMakeWebhook(body, {
      url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs ?? MAKE_TIMEOUT_MS,
      parse: (t) => { const p = parseNrr01Response(t); return p.ok ? { ok: true, value: p.analysis } : p; },
    });
    if (!result.ok) return jsonError(ERRORS, result.code, { missing: result.missing });
    const { data: saved, error: saveError } = await ctx.db.from("nrr_campaign_analyses").insert({
      client_id: client.id, target_customer: targetCustomer, campaign_goal: campaignGoal, approved_offer: offer,
      // Aggregate counts only (the same figures sent to NRR 01), so the dashboard can show verified segment sizes later.
      input_summary: { database_summary: payload.database_summary, segments_sent: payload.customer_segments.length, customer_segments: payload.customer_segments },
      result: result.data, duration_ms: result.durationMs,
    }).select("id").single();
    if (saveError || !saved) return jsonError(ERRORS, "not_saved");
    const res: LiveAnalyseResponse = {
      ok: true, analysis: result.data, analysis_id: saved.id,
      meta: {
        test_mode: true, segments_sent: payload.customer_segments.length, contacts_summarised: aggregates.total,
        verified_eligible_contacts: payload.database_summary.marketing_eligible_contacts, duration_ms: result.durationMs, completed_at: new Date().toISOString(),
        purchase_date_known_contacts: payload.database_summary.purchase_date_known_contacts, customer_segments: payload.customer_segments,
      },
    };
    return ok(res);
  });
}

// --- NRR 02: create a campaign draft from a saved analysis --------------------

export interface LiveCampaignResponse {
  ok: true;
  /** Absent for a preview: nothing was saved. */
  campaign_id?: string;
  campaign: Nrr02Campaign;
  preview?: true;
  segment?: { id: string; name: string };
  campaign_strategy: string;
  meta: { test_mode: true; duration_ms: number; completed_at: string };
}

async function loadSegment(db: Db, clientId: string, id: unknown) {
  if (typeof id !== "string" || !isUuid(id)) return null;
  const { data, error } = await db.from("nrr_segments").select("id, name, kind, archived_at").eq("id", id).eq("client_id", clientId).maybeSingle();
  if (error) return null;
  const seg = data as { id: string; name: string; kind: string; archived_at: string | null } | null;
  return seg && seg.kind === "membership" && !seg.archived_at ? seg : null;
}

export async function handleLiveCampaign(req: Request, deps: LiveDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const { ctx, env } = b;
  const input = await readJsonObject(req, 8_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  const brandTone = text(input.brand_tone, 1, 1000);
  if (!brandTone || typeof input.analysis_id !== "string" || !isUuid(input.analysis_id)) return jsonError(ERRORS, "bad_request");
  // Phase 6 (optional): a target segment and an owner-reviewed strategy for that segment.
  const strategyOverride = input.campaign_strategy == null || input.campaign_strategy === "" ? null : text(input.campaign_strategy, 1, 3000);
  if (input.campaign_strategy != null && input.campaign_strategy !== "" && !strategyOverride) return jsonError(ERRORS, "bad_request");
  if (input.segment_id != null && (typeof input.segment_id !== "string" || !isUuid(input.segment_id))) return jsonError(ERRORS, "bad_request");
  const preview = input.preview === true;
  if ([brandTone, strategyOverride ?? ""].some(containsContactDetails)) return jsonError(ERRORS, "contact_details");
  const client = await loadClient(ctx.db, input.client_id);
  if (!client) return jsonError(ERRORS, "unknown_client");
  if (client.status === "archived") return jsonError(ERRORS, "archived_client");
  const segment = input.segment_id ? await loadSegment(ctx.db, client.id, input.segment_id) : null;
  if (input.segment_id && !segment) return jsonError(ERRORS, "unknown_segment");
  const { data: row, error } = await ctx.db.from("nrr_campaign_analyses").select("id, client_id, campaign_goal, result").eq("id", input.analysis_id).eq("client_id", client.id).maybeSingle();
  if (error) return jsonError(ERRORS, "unavailable");
  const analysis = row ? asAnalysis(row.result) : null;
  if (!row || !analysis) return jsonError(ERRORS, "unknown_analysis");
  const url = getMakeWebhookUrl("MAKE_NRR02_WEBHOOK_URL", env);
  if (!url) return jsonError(ERRORS, "not_configured");
  const strategy = strategyOverride ?? analysis.campaign_strategy;

  return guarded(deps.guard ?? campaignGuard, ctx.userId, req, async () => {
    // The webhook body is unchanged: the same 8 fields. Only the segment name and strategy values differ per segment.
    const body = buildNrr02Body({
      businessName: client.business_name, businessDescription: client.business_description ?? "", services: client.services_offered ?? [],
      targetSegment: segment?.name ?? analysis.recommended_segment, campaignGoal: row.campaign_goal, campaignStrategy: strategy, brandTone,
    });
    const result = await callMakeWebhook(body, {
      url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs ?? MAKE_TIMEOUT_MS,
      parse: (t) => { const p = parseNrr02Response(t); return p.ok ? { ok: true, value: p } : p; },
    });
    if (!result.ok) return jsonError(ERRORS, result.code, { missing: result.missing });
    const c = result.data.campaign;
    const meta = { test_mode: true as const, duration_ms: result.durationMs, completed_at: new Date().toISOString() };
    const seg = segment ? { id: segment.id, name: segment.name } : undefined;
    // Owner review first: a preview is returned without saving anything.
    if (preview) return ok({ ok: true, preview: true, campaign: c, segment: seg, campaign_strategy: strategy, meta } satisfies LiveCampaignResponse);
    const { data: saved, error: saveError } = await ctx.db.from("nrr_campaigns").insert({
      client_id: client.id, analysis_id: row.id, name: c.campaign_name,
      target_segment: (segment?.name ?? c.target_segment ?? analysis.recommended_segment).slice(0, 300),
      campaign_goal: row.campaign_goal.slice(0, 500), brand_tone: brandTone, subject_lines: c.subject_lines, subject: c.subject_lines[0] ?? "",
      email_body: c.email_body, follow_up_email: c.follow_up_email ?? "", call_to_action: c.call_to_action, warnings: c.warnings.slice(0, 20),
      // Only sent when used, so the original single-campaign flow works before the Phase 6 database update.
      ...(segment ? { segment_id: segment.id, campaign_strategy: strategy.slice(0, 4000) } : {}),
    }).select("id").single();
    if (saveError || !saved) return jsonError(ERRORS, "not_saved");
    return ok({ ok: true, campaign_id: saved.id, campaign: c, segment: seg, campaign_strategy: strategy, meta } satisfies LiveCampaignResponse);
  });
}

// --- NRR 03: test-mode preparation (safety block / simulated draft) -----------

export async function handleLivePrepare(req: Request, deps: LiveDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const { ctx, env } = b;
  const input = await readJsonObject(req, 2_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  const found = await loadCampaign(ctx.db, input.campaign_id);
  if (!found) return jsonError(ERRORS, "unknown_campaign");
  const draft = draftInput(found.row);
  if (draft === "invalid") return jsonError(ERRORS, "bad_request");
  if (draft === "contact_details") return jsonError(ERRORS, "contact_details");
  const url = getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", env);
  if (!url) return jsonError(ERRORS, "not_configured");
  const facts = await eligibilityFacts(ctx.db, found.row, found.clientName);

  return guarded(deps.guard ?? preparationGuard, ctx.userId, req, async () => {
    const { status, payload } = await runPrepare(buildNrr03Body(draft, facts), { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
    if (payload.ok) {
      const record: PreparationRecord = {
        outcome: payload.outcome, at: payload.meta.completed_at, durationMs: payload.meta.duration_ms, httpStatus: payload.meta.http_status,
        reasons: payload.outcome === "blocked" ? payload.reasons : [], fields: payload.outcome === "simulated" ? payload.fields : [],
        markedSimulated: payload.outcome === "simulated" ? payload.marked_simulated : false, responseFields: payload.meta.response_fields,
      };
      await ctx.db.from("nrr_campaigns").update({ preparation: record }).eq("id", found.row.id);
    }
    return Response.json(payload, { status, headers: NO_STORE });
  });
}

// --- NRR 03: create ONE unsent Brevo draft (explicit confirmation) ------------

export async function handleLiveCreateDraft(req: Request, deps: LiveDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const { ctx, env } = b;
  const input = await readJsonObject(req, 2_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  if (input.confirmation !== DRAFT_CONFIRMATION_TOKEN) return jsonError(ERRORS, "not_confirmed");
  const found = await loadCampaign(ctx.db, input.campaign_id);
  if (!found) return jsonError(ERRORS, "unknown_campaign");
  const acknowledged = input.acknowledge_existing === true;
  if (found.row.brevo_campaign_id && !acknowledged) return jsonError(ERRORS, "already_created");
  if (found.row.brevo_attempt && !acknowledged) return jsonError(ERRORS, "attempt_uncertain");
  const draft = draftInput(found.row);
  if (draft === "invalid") return jsonError(ERRORS, "bad_request");
  if (draft === "contact_details") return jsonError(ERRORS, "contact_details");
  if (Object.values(draft).some((v) => typeof v === "string" && v.includes(NRR_FIRSTNAME_MARKER))) return jsonError(ERRORS, "temporary_marker");
  const url = getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", env);
  if (!url) return jsonError(ERRORS, "not_configured");
  const facts = await eligibilityFacts(ctx.db, found.row, found.clientName);

  return guarded(deps.guard ?? draftGuard, ctx.userId, req, async () => {
    const r = await runCreateDraft(buildNrr03DraftCreationBody(draft, facts), { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
    if (r.kind === "created") {
      const mapped = campaignFromRow(found.row, found.clientName);
      const { error } = await ctx.db.from("nrr_campaigns").update({
        brevo_campaign_id: r.draft.campaign_id, brevo_campaign_status: "draft", brevo_created_at: new Date().toISOString(),
        brevo_content_fingerprint: contentFingerprint(mapped), brevo_attempt: null,
      }).eq("id", found.row.id);
      if (error) {
        // The draft exists in Brevo: never hide its ID.
        return Response.json({ ...(r.payload as object), saved: false, save_warning: `Brevo draft ${r.draft.campaign_id} was created but couldn't be recorded here. Note this ID.` }, { status: 200, headers: NO_STORE });
      }
    } else if (r.kind === "uncertain") {
      await ctx.db.from("nrr_campaigns").update({
        brevo_attempt: { state: r.critical ? "critical" : "uncertain", at: new Date().toISOString(), message: r.message, possibleCampaignId: r.possibleCampaignId },
      }).eq("id", found.row.id);
      const attemptAt = new Date().toISOString();
      later(() => (deps.notify?.campaignError ?? notifyCampaignError)(ctx.db, { campaignId: found.row.id, clientId: found.row.client_id, attemptAt }, env));
    }
    return Response.json(r.payload, { status: r.status, headers: NO_STORE });
  });
}

// --- NRR 04: analyse a reply and save it as a lead (manual follow-up) --------

export interface LiveReplyResponse { ok: true; analysis: Nrr04Analysis; record: ReturnType<typeof replyFromRow>; meta: { test_mode: true; duration_ms: number; completed_at: string } }

export async function handleLiveReply(req: Request, deps: LiveDeps = {}): Promise<Response> {
  const b = await begin(req, deps);
  if ("error" in b) return b.error!;
  const { ctx, env } = b;
  const input = await readJsonObject(req, 10_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  if (input.confirmed !== true) return jsonError(ERRORS, "not_confirmed");
  const campaignName = text(input.campaign_name, 1, 200);
  const replyText = text(input.reply_text, 1, 3000);
  const targetSegment = input.target_segment == null || input.target_segment === "" ? null : text(input.target_segment, 1, 300);
  if (!campaignName || !replyText || (input.target_segment != null && input.target_segment !== "" && !targetSegment)) return jsonError(ERRORS, "bad_request");
  if ([campaignName, replyText, targetSegment ?? ""].some(containsContactDetails)) return jsonError(ERRORS, "contact_details");
  let campaignId = typeof input.campaign_id === "string" && isUuid(input.campaign_id) ? input.campaign_id : null;
  // Phase 4 (optional). The customer is chosen by a person and is NEVER sent to NRR 04.
  const contactId = typeof input.contact_id === "string" && isUuid(input.contact_id) ? input.contact_id : null;
  const inboundId = typeof input.inbound_message_id === "string" && isUuid(input.inbound_message_id) ? input.inbound_message_id : null;
  let receivedAt: string | null = null;
  if (input.received_at != null && input.received_at !== "") {
    const t = typeof input.received_at === "string" ? Date.parse(input.received_at) : NaN;
    if (!Number.isFinite(t) || t > Date.now() + 86_400_000) return jsonError(ERRORS, "bad_request");
    receivedAt = new Date(t).toISOString();
  }
  const client = await loadClient(ctx.db, input.client_id);
  if (!client) return jsonError(ERRORS, "unknown_client");

  if (inboundId) {
    const { data: msg } = await ctx.db.from("nrr_inbound_messages").select("id, client_id, campaign_id, status").eq("id", inboundId).maybeSingle();
    if (!msg || msg.client_id !== client.id || msg.status !== "pending_review") return jsonError(ERRORS, "unknown_inbound");
    campaignId = campaignId ?? msg.campaign_id ?? null;
  } else if (input.allow_duplicate !== true) {
    // Same text already analysed for this client: don't spend an AI run or create a second lead by accident.
    const { data: dup } = await ctx.db.from("nrr_replies").select("id, created_at").eq("client_id", client.id).eq("reply_text", replyText)
      .is("archived_at", null).limit(1).maybeSingle();
    if (dup) {
      const err = (await jsonError(ERRORS, "duplicate_reply").json()) as Record<string, unknown>;
      return Response.json({ ...err, existing: { id: dup.id, created_at: dup.created_at } }, { status: 409, headers: NO_STORE });
    }
  }

  const url = getMakeWebhookUrl("MAKE_NRR04_WEBHOOK_URL", env);
  if (!url) return jsonError(ERRORS, "not_configured");

  return guarded(deps.guard ?? replyGuard, ctx.userId, req, async () => {
    // The webhook body is unchanged: business name, campaign name, reply text, optional segment, test_mode.
    const body = buildNrr04Body({ businessName: client.business_name, campaignName, replyText, targetSegment });
    const result = await callMakeWebhook(body, { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs ?? MAKE_TIMEOUT_MS, parse: parseNrr04Response, parseClientError: () => null });
    if (!result.ok) {
      const res = jsonError(ERRORS, result.code, { missing: result.missing });
      if (result.code !== "rejected" || !result.detail) return res;
      return Response.json({ ...(await res.json()), detail: result.detail }, { status: res.status, headers: NO_STORE });
    }
    const a = result.data.analysis;
    const now = new Date().toISOString();
    const { data: saved, error } = await ctx.db.from("nrr_replies").insert({
      client_id: client.id, campaign_id: campaignId, campaign_name: campaignName, target_segment: targetSegment, reply_text: replyText,
      category: a.category, summary: a.summary, recommended_action: a.recommended_action, warnings: a.warnings.slice(0, 20),
      requires_human: true, stop_followups: true, lead_status: "awaiting_review", status_history: [{ status: "awaiting_review", at: now }],
      // Only sent when used, so manual analysis keeps working before the Phase 4 database update.
      ...(contactId ? { contact_id: contactId } : {}),
      ...(receivedAt && !inboundId ? { received_at: receivedAt } : {}),
      ...(inboundId ? { inbound_message_id: inboundId } : {}),
    }).select("*").single();
    if (error || !saved) {
      const code = (error as { code?: string } | null)?.code;
      return jsonError(ERRORS, code === "PGRST204" || code === "42703" ? "needs_update" : code === "23503" ? "unknown_client" : code === "P0001" || code === "23505" ? "unknown_inbound" : "not_saved");
    }
    const base = replyFromRow(saved as ReplyRow, client.business_name);
    const record = contactId ? (await withLeadDetails(ctx.db, [base], { single: true })).replies[0] : { ...base, activities: Object.hasOwn(saved, "source") ? [] : null };
    const res: LiveReplyResponse = { ok: true, analysis: a, record, meta: { test_mode: true, duration_ms: result.durationMs, completed_at: now } };
    // Pasted in or analysed by the owner ("manual"): the owner is already looking at it, so no alert is sent.
    later(() => (deps.notify?.replyAnalysed ?? notifyReplyAnalysed)(ctx.db, { id: res.record.id, clientId: client.id, category: a.category, replyText }, "manual", env));
    return ok(res);
  });
}
