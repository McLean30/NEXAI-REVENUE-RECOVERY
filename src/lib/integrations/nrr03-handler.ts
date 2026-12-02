import "server-only";
/**
 * POST /api/nrr03/prepare — NRR 03 Brevo Campaign Manager, TEST MODE only.
 *
 * 1. Demo mode, valid demo session, same origin (endpoint-guards).
 * 2. Validates the browser's demo draft (text only, bounded, no contact
 *    details). The server alone sets business name, aggregate counts,
 *    human_approved (always false), marketing_eligibility_verified
 *    (truthful) and test_mode (always true).
 * 3. Cost control: per-session/IP/global limits; one preparation at a time.
 * 4. Calls MAKE_NRR03_WEBHOOK_URL server-side and classifies the response:
 *    expected safety block / simulated draft / invalid request.
 *
 * This endpoint never uses BREVO_API_KEY, never calls Brevo, and cannot send,
 * schedule, approve or import anything.
 */

import { DEMO_BUSINESS } from "@/lib/demo/customer-database";
import { buildNrr03DemoBody, type Nrr03DraftInput, type Nrr03WebhookBody } from "@/lib/demo/nrr03-payload";
import { preparationGuard as defaultGuard, type createAnalysisGuard } from "./analysis-guard";
import { authoriseDemoRequest, clientIp, jsonError, readJsonObject, type EndpointDeps, type ErrorBody, type ErrorTable } from "./endpoint-guards";
import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeErrorCode } from "./make-webhook";
import { COMMON_ERRORS } from "./nrr01-handler";
import { containsContactDetails } from "./contact-details";
import { classifyNrr03Body, classifyNrr03ClientError, type PreparedField } from "./nrr03-response";

import { BLOCKED_MESSAGE } from "@/lib/campaigns/preparation";

export { BLOCKED_MESSAGE };

export type PrepareErrorCode =
  | MakeErrorCode | "unauthenticated" | "forbidden" | "demo_only" | "bad_request" | "unknown_client" | "in_progress" | "busy"
  | "too_many_requests" | "contact_details";

interface PrepareMeta {
  test_mode: true;
  http_status: number;
  duration_ms: number;
  completed_at: string;
  sent_fields: string[];
  response_fields: string[];
  human_approved: false;
  marketing_eligibility_verified: boolean;
  segment_contact_count: number | null;
  verified_eligible_contacts: number;
}

export type PrepareResponse =
  | { ok: true; outcome: "blocked"; message: string; reasons: string[]; meta: PrepareMeta }
  | { ok: true; outcome: "simulated"; marked_simulated: boolean; fields: PreparedField[]; meta: PrepareMeta }
  | (ErrorBody<PrepareErrorCode> & { detail?: string });

export const PREPARE_ERRORS: ErrorTable<PrepareErrorCode> = {
  ...COMMON_ERRORS,
  in_progress: [409, "A preparation is already running. Please wait for it to finish.", false],
  too_many_requests: [429, "Preparation limit reached for now. Please wait before trying again.", true],
  contact_details: [400, "Remove email addresses and telephone numbers from the draft before preparing it.", false],
  rejected: [502, "NRR 03 rejected the request as invalid.", false],
  not_configured: [503, "NRR 03 isn't configured on the server yet. Ask an administrator to set it up.", false],
  incomplete_response: [502, "NRR 03's response was missing required information. Please try again.", true],
  no_ai_response: [502, "NRR 03 accepted the request but returned no result. Please try again.", true],
  invalid_response: [502, "NRR 03 returned a response that couldn't be read. Please try again.", true],
  unavailable: [502, "NRR 03 couldn't be reached or had an error. Please try again.", true],
  timeout: [504, "NRR 03 took too long and the request was stopped. Please try again.", true],
};

const LIMITS: Record<keyof Nrr03DraftInput, [max: number, required: boolean]> = {
  campaign_name: [200, true],
  subject_line: [200, true],
  email_body: [10_000, true],
  follow_up_email: [10_000, false],
  call_to_action: [500, true],
  target_segment: [300, true],
};

export function readDraft(v: unknown): Nrr03DraftInput | "invalid" | "contact_details" {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "invalid";
  const o = v as Record<string, unknown>;
  const out: Record<string, string | null> = {};
  for (const [k, [max, required]] of Object.entries(LIMITS)) {
    const raw = o[k];
    if (raw === undefined || raw === null || raw === "") {
      if (required) return "invalid";
      out[k] = null;
      continue;
    }
    if (typeof raw !== "string" || raw.length > max) return "invalid";
    const clean = raw.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
    if (required && !clean) return "invalid";
    if (containsContactDetails(clean)) return "contact_details";
    out[k] = clean || null;
  }
  return out as unknown as Nrr03DraftInput;
}

export async function handlePrepareRequest(req: Request, deps: EndpointDeps & { guard?: ReturnType<typeof createAnalysisGuard> } = {}): Promise<Response> {
  const auth = await authoriseDemoRequest(req, deps);
  if (!auth.ok) return jsonError(PREPARE_ERRORS, auth.reason);

  const input = await readJsonObject(req, 40_000);
  if (!input) return jsonError(PREPARE_ERRORS, "bad_request");
  if (typeof input.client_id !== "string") return jsonError(PREPARE_ERRORS, "bad_request");
  if (input.client_id !== DEMO_BUSINESS.clientId) return jsonError(PREPARE_ERRORS, "unknown_client");
  const draft = readDraft(input.draft);
  if (draft === "invalid") return jsonError(PREPARE_ERRORS, "bad_request");
  if (draft === "contact_details") return jsonError(PREPARE_ERRORS, "contact_details");
  // Any approval/eligibility/test-mode values from the browser are ignored.

  const url = getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", auth.env);
  if (!url) return jsonError(PREPARE_ERRORS, "not_configured");

  const decision = (deps.guard ?? defaultGuard).acquire(auth.sessionId, clientIp(req));
  if (!decision.allowed) return jsonError(PREPARE_ERRORS, decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, { retryAfterMs: decision.retryAfterMs });

  try {
    const { status, payload } = await runPrepare(buildNrr03DemoBody(draft), { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
    return Response.json(payload, { status, headers: { "cache-control": "no-store" } });
  } finally {
    decision.release();
  }
}

/**
 * Shared core (demo and live): send one NRR 03 TEST-MODE preparation request
 * and classify the outcome. Returns the HTTP status and JSON payload.
 */
export async function runPrepare(
  body: Nrr03WebhookBody,
  opts: { url: URL; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<{ status: number; payload: PrepareResponse }> {
  const result = await callMakeWebhook(body, {
    url: opts.url,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? MAKE_TIMEOUT_MS,
    parse: classifyNrr03Body,
    parseClientError: classifyNrr03ClientError,
  });
  const metaBase = {
    test_mode: true as const,
    duration_ms: result.durationMs,
    completed_at: new Date().toISOString(),
    sent_fields: Object.keys(body),
    human_approved: false as const,
    marketing_eligibility_verified: body.marketing_eligibility_verified,
    segment_contact_count: body.segment_contact_count,
    verified_eligible_contacts: body.verified_eligible_contacts,
  };
  if (!result.ok) {
    console.warn("[nrr03] preparation failed", { code: result.code, status: result.status ?? null, missing: result.missing ?? null, ms: result.durationMs });
    const [status, message, retryable] = PREPARE_ERRORS[result.code];
    const payload: PrepareResponse = { ok: false, code: result.code, message, retryable };
    if (result.missing?.length) payload.missing_fields = result.missing.slice(0, 20);
    if (result.code === "rejected" && result.detail) payload.detail = result.detail;
    return { status, payload };
  }
  const outcome = result.data;
  const meta: PrepareMeta = { ...metaBase, http_status: result.status, response_fields: outcome.response_fields };
  console.info("[nrr03] preparation completed", { outcome: outcome.kind, status: result.status, ms: result.durationMs, fields: outcome.response_fields });
  if (outcome.kind === "invalid") {
    return { status: 502, payload: { ok: false, code: "rejected", message: PREPARE_ERRORS.rejected[1], retryable: false, ...(outcome.detail ? { detail: outcome.detail } : {}) } };
  }
  return {
    status: 200,
    payload:
      outcome.kind === "blocked"
        ? { ok: true, outcome: "blocked", message: BLOCKED_MESSAGE, reasons: outcome.reasons, meta }
        : { ok: true, outcome: "simulated", marked_simulated: outcome.marked_simulated, fields: outcome.fields, meta },
  };
}
