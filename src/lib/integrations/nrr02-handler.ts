import "server-only";
/**
 * POST /api/nrr02/campaign — create a fictional campaign draft with NRR 02.
 *
 * 1. Demo mode, valid demo session, same origin (endpoint-guards).
 * 2. Accepts the NRR 01 analysis only with its signed token (same session,
 *    unchanged content, not expired), so NRR 01 doesn't run again.
 * 3. Cost control: per-session/IP/global limits; one creation at a time.
 * 4. Builds the aggregate NRR 02 body on the server and calls Make.com.
 * 5. Validates the AI JSON (no invented content) and returns the campaign.
 *
 * Nothing is saved on the server, sent, scheduled or approved, and no
 * eligibility can change. Drafts are stored only in the user's browser.
 */

import { DEMO_BUSINESS, getDemoContacts } from "@/lib/demo/customer-database";
import { cleanOffer } from "@/lib/demo/nrr01-payload";
import { buildNrr02DemoBody, cleanCtaUrl } from "@/lib/demo/nrr02-payload";
import { campaignGuard as defaultGuard, type createAnalysisGuard } from "./analysis-guard";
import { verifyAnalysis } from "./analysis-token";
import { authoriseDemoRequest, clientIp, jsonError, readJsonObject, type EndpointDeps, type ErrorBody, type ErrorTable } from "./endpoint-guards";
import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeErrorCode } from "./make-webhook";
import { COMMON_ERRORS } from "./nrr01-handler";
import { asAnalysis, canonicalAnalysis } from "./nrr01-response";
import { parseNrr02Response, type Nrr02Campaign } from "./nrr02-response";

export type CampaignErrorCode =
  | MakeErrorCode | "unauthenticated" | "forbidden" | "demo_only" | "bad_request" | "unknown_client" | "in_progress" | "busy"
  | "too_many_requests" | "analysis_expired" | "analysis_invalid";

export type CampaignResponse =
  | {
      ok: true;
      campaign: Nrr02Campaign;
      context: { client_id: string; client_name: string; campaign_goal: string; recommended_segment: string; approved_offer: string | null; cta_url: string | null };
      meta: { test_mode: true; duration_ms: number; completed_at: string; fields_used: Record<string, string>; response_fields: string[] };
    }
  | ErrorBody<CampaignErrorCode>;

const ERRORS: ErrorTable<CampaignErrorCode> = {
  ...COMMON_ERRORS,
  in_progress: [409, "A campaign draft is already being created. Please wait for it to finish.", false],
  too_many_requests: [429, "Campaign creation limit reached for now. Please wait before trying again.", true],
  analysis_expired: [409, "This analysis is too old to use. Run the customer analysis again, then create the draft.", false],
  analysis_invalid: [409, "This analysis can't be used (it may be from an earlier session). Run the customer analysis again.", false],
  rejected: [502, "The campaign creator rejected the request. The scenario may expect different fields.", false],
  not_configured: [503, "The campaign creator isn't configured on the server yet. Ask an administrator to set it up.", false],
  incomplete_response: [502, "The AI campaign was missing required sections. Please try again.", true],
  no_ai_response: [502, "The campaign creator accepted the request but returned no AI result. Please try again.", true],
};

export async function handleCampaignRequest(req: Request, deps: EndpointDeps & { guard?: ReturnType<typeof createAnalysisGuard> } = {}): Promise<Response> {
  const auth = await authoriseDemoRequest(req, deps);
  if (!auth.ok) return jsonError(ERRORS, auth.reason);

  const input = await readJsonObject(req, 80_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  const { client_id: clientId, analysis: rawAnalysis, analysis_token: token, approved_offer: offer, cta_url: ctaUrlRaw } = input;
  const analysis = asAnalysis(rawAnalysis);
  if (typeof clientId !== "string" || !analysis) return jsonError(ERRORS, "bad_request");
  if ((offer !== undefined && offer !== null && typeof offer !== "string") || (ctaUrlRaw !== undefined && ctaUrlRaw !== null && typeof ctaUrlRaw !== "string")) return jsonError(ERRORS, "bad_request");
  const ctaUrl = ctaUrlRaw ? cleanCtaUrl(ctaUrlRaw) : null;
  if (ctaUrlRaw && !ctaUrl) return jsonError(ERRORS, "bad_request");
  if (clientId !== DEMO_BUSINESS.clientId) return jsonError(ERRORS, "unknown_client");

  const check = await verifyAnalysis(token, auth.secret, auth.sessionId, canonicalAnalysis(analysis));
  if (!check.valid) return jsonError(ERRORS, check.reason === "expired" ? "analysis_expired" : "analysis_invalid");

  const url = getMakeWebhookUrl("MAKE_NRR02_WEBHOOK_URL", auth.env);
  if (!url) return jsonError(ERRORS, "not_configured");

  const decision = (deps.guard ?? defaultGuard).acquire(auth.sessionId, clientIp(req));
  if (!decision.allowed) return jsonError(ERRORS, decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, { retryAfterMs: decision.retryAfterMs });

  try {
    const body = buildNrr02DemoBody(getDemoContacts(clientId), analysis, { approvedOffer: offer, ctaUrl });
    const result = await callMakeWebhook(body, {
      url,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.timeoutMs ?? MAKE_TIMEOUT_MS,
      parse: (text) => {
        const p = parseNrr02Response(text);
        return p.ok ? { ok: true, value: p } : p;
      },
    });
    if (!result.ok) {
      console.warn("[nrr02] campaign failed", { code: result.code, status: result.status ?? null, missing: result.missing ?? null, ms: result.durationMs });
      return jsonError(ERRORS, result.code, { missing: result.missing });
    }
    console.info("[nrr02] campaign created", { ms: result.durationMs, fields: result.data.response_fields });
    const ok: CampaignResponse = {
      ok: true,
      campaign: result.data.campaign,
      context: {
        client_id: clientId,
        client_name: DEMO_BUSINESS.businessName,
        campaign_goal: DEMO_BUSINESS.campaignGoal,
        recommended_segment: body.recommended_segment,
        approved_offer: cleanOffer(offer),
        cta_url: ctaUrl,
      },
      meta: {
        test_mode: true,
        duration_ms: result.durationMs,
        completed_at: new Date().toISOString(),
        fields_used: result.data.fields_used as Record<string, string>,
        response_fields: result.data.response_fields,
      },
    };
    return Response.json(ok, { headers: { "cache-control": "no-store" } });
  } finally {
    decision.release();
  }
}
