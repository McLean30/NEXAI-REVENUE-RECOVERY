import "server-only";
/**
 * POST /api/nrr04/analyse-reply — NRR 04 AI Reply Analyser, demo only.
 *
 * 1. Demo mode, valid demo session, same origin (endpoint-guards).
 * 2. Validates the fictional reply: confirmation ticked, bounded text, no
 *    email addresses or telephone numbers. business_name comes from the
 *    server; test_mode is always true; nothing else from the browser is used.
 * 3. Cost control: per-session/IP/global limits; one analysis at a time.
 * 4. Calls MAKE_NRR04_WEBHOOK_URL server-side; validates category, text and
 *    that requires_human and stop_followups are both true.
 *
 * Analysis only: nothing replies to the customer, books anything, updates
 * Brevo or eligibility, or triggers any outbound workflow. Nothing is stored
 * on the server.
 */

import { DEMO_BUSINESS } from "@/lib/demo/customer-database";
import { buildNrr04DemoBody } from "@/lib/demo/nrr04-payload";
import { replyGuard as defaultGuard, type createAnalysisGuard } from "./analysis-guard";
import { containsContactDetails } from "./contact-details";
import { authoriseDemoRequest, clientIp, jsonError, readJsonObject, type EndpointDeps, type ErrorBody, type ErrorTable } from "./endpoint-guards";
import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeErrorCode } from "./make-webhook";
import { COMMON_ERRORS } from "./nrr01-handler";
import { parseNrr04Response, type Nrr04Analysis } from "./nrr04-response";

export type ReplyErrorCode =
  | MakeErrorCode | "unauthenticated" | "forbidden" | "demo_only" | "bad_request" | "unknown_client" | "in_progress" | "busy"
  | "too_many_requests" | "contact_details" | "not_confirmed";

export type ReplyResponse =
  | {
      ok: true;
      analysis: Nrr04Analysis;
      context: { client_id: string; client_name: string; campaign_name: string; target_segment: string | null };
      meta: { test_mode: true; http_status: number; duration_ms: number; completed_at: string; response_fields: string[] };
    }
  | (ErrorBody<ReplyErrorCode> & { detail?: string });

const ERRORS: ErrorTable<ReplyErrorCode> = {
  ...COMMON_ERRORS,
  in_progress: [409, "A reply is already being analysed. Please wait for it to finish.", false],
  too_many_requests: [429, "Reply analysis limit reached for now. Please wait before trying again.", true],
  contact_details: [400, "Remove email addresses and telephone numbers. Demo replies must be fictional and contain no contact details.", false],
  not_confirmed: [400, "Confirm that the reply is fictional before analysing it.", false],
  rejected: [502, "NRR 04 rejected the request as invalid.", false],
  not_configured: [503, "The reply analyser isn't configured on the server yet. Ask an administrator to set it up.", false],
  incomplete_response: [502, "The AI analysis was missing required information, so it wasn't used. Please try again.", true],
  unsafe_response: [502, "The AI analysis didn't confirm that human review is required and follow-ups are stopped, so it wasn't used. Please try again.", true],
  no_ai_response: [502, "The reply analyser accepted the request but returned no AI result. Please try again.", true],
  invalid_response: [502, "The AI returned a response that couldn't be read. Please try again.", true],
  unavailable: [502, "The reply analyser couldn't be reached or had an error. Please try again.", true],
  timeout: [504, "The AI analysis took too long and was stopped. Please try again.", true],
};

const LIMITS = { campaign_name: 200, target_segment: 300, reply_text: 3000 };

function text(v: unknown, max: number, required: boolean): string | null | "invalid" {
  if (v === undefined || v === null || v === "") return required ? "invalid" : null;
  if (typeof v !== "string" || v.length > max) return "invalid";
  const clean = v.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (!clean) return required ? "invalid" : null;
  return clean;
}

export async function handleReplyRequest(req: Request, deps: EndpointDeps & { guard?: ReturnType<typeof createAnalysisGuard> } = {}): Promise<Response> {
  const auth = await authoriseDemoRequest(req, deps);
  if (!auth.ok) return jsonError(ERRORS, auth.reason);

  const input = await readJsonObject(req, 10_000);
  if (!input || typeof input.client_id !== "string") return jsonError(ERRORS, "bad_request");
  if (input.client_id !== DEMO_BUSINESS.clientId) return jsonError(ERRORS, "unknown_client");
  if (input.fictional_confirmed !== true) return jsonError(ERRORS, "not_confirmed");
  const campaignName = text(input.campaign_name, LIMITS.campaign_name, true);
  const targetSegment = text(input.target_segment, LIMITS.target_segment, false);
  const replyText = text(input.reply_text, LIMITS.reply_text, true);
  if (campaignName === "invalid" || targetSegment === "invalid" || replyText === "invalid" || !campaignName || !replyText) return jsonError(ERRORS, "bad_request");
  if ([campaignName, targetSegment ?? "", replyText].some(containsContactDetails)) return jsonError(ERRORS, "contact_details");
  // Approval, sending permission and test-mode values from the browser are never read.

  const url = getMakeWebhookUrl("MAKE_NRR04_WEBHOOK_URL", auth.env);
  if (!url) return jsonError(ERRORS, "not_configured");

  const decision = (deps.guard ?? defaultGuard).acquire(auth.sessionId, clientIp(req));
  if (!decision.allowed) return jsonError(ERRORS, decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, { retryAfterMs: decision.retryAfterMs });

  try {
    const body = buildNrr04DemoBody({ campaignName, replyText, targetSegment });
    const result = await callMakeWebhook(body, {
      url,
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.timeoutMs ?? MAKE_TIMEOUT_MS,
      parse: parseNrr04Response,
      // A 4xx is always reported as an invalid request, with the scenario's message.
      parseClientError: () => null,
    });
    if (!result.ok) {
      console.warn("[nrr04] analysis failed", { code: result.code, status: result.status ?? null, missing: result.missing ?? null, ms: result.durationMs });
      const res = jsonError(ERRORS, result.code, { missing: result.missing });
      if (result.code !== "rejected" || !result.detail) return res;
      const err = (await res.json()) as Record<string, unknown>;
      return Response.json({ ...err, detail: result.detail }, { status: res.status, headers: { "cache-control": "no-store" } });
    }
    console.info("[nrr04] analysis completed", { category: result.data.analysis.category, ms: result.durationMs });
    const ok: ReplyResponse = {
      ok: true,
      analysis: result.data.analysis,
      context: { client_id: DEMO_BUSINESS.clientId, client_name: DEMO_BUSINESS.businessName, campaign_name: campaignName, target_segment: targetSegment },
      meta: { test_mode: true, http_status: result.status, duration_ms: result.durationMs, completed_at: new Date().toISOString(), response_fields: result.data.response_fields },
    };
    return Response.json(ok, { headers: { "cache-control": "no-store" } });
  } finally {
    decision.release();
  }
}
