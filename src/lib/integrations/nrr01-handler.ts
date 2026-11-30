import "server-only";
/**
 * POST /api/nrr01/analyse — the only way the dashboard reaches NRR 01.
 *
 * 1. Demo mode, valid demo session, same origin (endpoint-guards).
 * 2. Cost control: per-session/IP/global limits; one analysis at a time.
 * 3. Builds the AGGREGATE payload on the server from the fictional database.
 * 4. Calls Make.com server-side, validates the AI JSON, and returns the
 *    validated analysis plus a signed hand-off token for NRR 02.
 *
 * Nothing here can send, schedule or approve email, or change eligibility.
 */

import { DEMO_BUSINESS, getDemoContacts } from "@/lib/demo/customer-database";
import { buildNrr01DemoPayload, cleanOffer, toNrr01WebhookBody } from "@/lib/demo/nrr01-payload";
import { analysisGuard as defaultGuard, createAnalysisGuard } from "./analysis-guard";
import { signAnalysis } from "./analysis-token";
import { authoriseDemoRequest, clientIp, jsonError, readJsonObject, type EndpointDeps, type ErrorBody, type ErrorTable } from "./endpoint-guards";
import { callNrr01Webhook, getNrr01WebhookUrl, NRR01_TIMEOUT_MS, type Nrr01ErrorCode } from "./nrr01-client";
import { canonicalAnalysis, type Nrr01Analysis } from "./nrr01-response";

export type AnalyseErrorCode =
  | Nrr01ErrorCode | "unauthenticated" | "forbidden" | "demo_only" | "bad_request" | "unknown_client" | "in_progress" | "busy"
  | "too_many_requests";

export type AnalyseResponse =
  | {
      ok: true;
      analysis: Nrr01Analysis;
      analysis_token: string;
      meta: { test_mode: true; segments_sent: number; contacts_summarised: number; verified_eligible_contacts: number; duration_ms: number; completed_at: string };
    }
  | ErrorBody<AnalyseErrorCode>;

export const COMMON_ERRORS = {
  unauthenticated: [401, "Your demo session has ended. Please sign in again.", false],
  forbidden: [403, "This request was blocked. Please use the dashboard to run it.", false],
  demo_only: [403, "AI features are only available for the fictional demo database.", false],
  bad_request: [400, "The request was not valid. Please refresh the page and try again.", false],
  unknown_client: [404, "Only ABC Plumbing & Heating has fictional demo data to use.", false],
  busy: [503, "The AI service is busy with other requests. Please try again shortly.", true],
  not_configured: [503, "This AI scenario isn't configured on the server yet. Ask an administrator to set it up.", false],
  rate_limited: [503, "The AI service is rate limiting requests. Please wait a minute and try again.", true],
  unavailable: [502, "The AI service couldn't be reached or had an error. Please try again.", true],
  timeout: [504, "The AI took too long and the request was stopped. Please try again.", true],
  invalid_response: [502, "The AI returned a response that couldn't be read. Please try again.", true],
  incomplete_response: [502, "The AI response was missing required sections. Please try again.", true],
  no_ai_response: [502, "The scenario accepted the request but returned no AI result. Please try again.", true],
  invalid_personalisation: [502, "The AI response used placeholders incorrectly. Please try again.", true],
  unsafe_response: [502, "The AI response didn't confirm the required safety settings, so it wasn't used. Please try again.", true],
} as const satisfies Record<string, [number, string, boolean]>;

const ERRORS: ErrorTable<AnalyseErrorCode> = {
  ...COMMON_ERRORS,
  in_progress: [409, "An analysis is already running. Please wait for it to finish.", false],
  too_many_requests: [429, "Analysis limit reached for now. Please wait before trying again.", true],
  rejected: [502, "The AI analyser rejected the request. Please try again; if it keeps happening, the scenario needs checking.", true],
  unavailable: [502, "The AI analyser couldn't be reached or had an error. Please try again.", true],
  timeout: [504, "The AI analysis took too long and was stopped. Please try again.", true],
  not_configured: [503, "The AI analyser isn't configured on the server yet. Ask an administrator to set it up.", false],
  no_ai_response: [502, "The analyser accepted the request but returned no AI result. Please try again.", true],
};

export async function handleAnalyseRequest(req: Request, deps: EndpointDeps & { guard?: ReturnType<typeof createAnalysisGuard> } = {}): Promise<Response> {
  const auth = await authoriseDemoRequest(req, deps);
  if (!auth.ok) return jsonError(ERRORS, auth.reason);

  const input = await readJsonObject(req, 2_000);
  if (!input) return jsonError(ERRORS, "bad_request");
  const { client_id: clientId, approved_offer: offer } = input;
  if (typeof clientId !== "string" || (offer !== undefined && offer !== null && typeof offer !== "string")) return jsonError(ERRORS, "bad_request");
  if (clientId !== DEMO_BUSINESS.clientId) return jsonError(ERRORS, "unknown_client");

  const url = getNrr01WebhookUrl(auth.env);
  if (!url) return jsonError(ERRORS, "not_configured");

  const decision = (deps.guard ?? defaultGuard).acquire(auth.sessionId, clientIp(req));
  if (!decision.allowed) return jsonError(ERRORS, decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, { retryAfterMs: decision.retryAfterMs });

  try {
    const contacts = getDemoContacts(clientId);
    const payload = buildNrr01DemoPayload(contacts, { approvedOffer: cleanOffer(offer) });
    const body = toNrr01WebhookBody(payload);
    const result = await callNrr01Webhook(body, { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs ?? NRR01_TIMEOUT_MS });
    if (!result.ok) {
      console.warn("[nrr01] analysis failed", { code: result.code, status: result.status ?? null, missing: result.missing ?? null, ms: result.durationMs });
      return jsonError(ERRORS, result.code);
    }
    console.info("[nrr01] analysis completed", { ms: result.durationMs, segments: body.customer_segments.length });
    const ok: AnalyseResponse = {
      ok: true,
      analysis: result.analysis,
      analysis_token: await signAnalysis(auth.secret, auth.sessionId, canonicalAnalysis(result.analysis)),
      meta: {
        test_mode: true,
        segments_sent: body.customer_segments.length,
        contacts_summarised: payload.database_summary.total_contacts,
        verified_eligible_contacts: payload.database_summary.marketing_eligibility.verified_eligible,
        duration_ms: result.durationMs,
        completed_at: new Date().toISOString(),
      },
    };
    return Response.json(ok, { headers: { "cache-control": "no-store" } });
  } finally {
    decision.release();
  }
}
