import "server-only";
/**
 * POST /api/nrr03/create-draft — Milestone 7: create ONE unsent Brevo draft
 * through the existing NRR 03 Make.com scenario. Demo/TEST MODE only.
 *
 * - Demo mode, valid demo session, same origin; stricter rate limits; one run
 *   at a time; 50 s timeout; never retried automatically.
 * - Requires confirmation: "create-unsent-brevo-draft" (sent only by the
 *   confirmation screen). Without it, nothing is called.
 * - The server builds the body from the existing NRR 03 builder and sets
 *   draft_only: true, human_draft_approved: true, test_mode: true,
 *   human_approved: false and truthful eligibility. Browser-supplied
 *   approval, eligibility or test-mode values are ignored.
 * - Drafts containing contact details or the temporary [[NRR_FIRSTNAME]]
 *   marker are refused; the Brevo first-name placeholder is kept as is.
 * - BREVO_API_KEY is never read: Brevo is reached only via NRR 03.
 *
 * NOTE: the NRR 03 webhook has no authentication secret yet (deferred by the
 * owner for controlled fictional tests). Webhook authentication is required
 * before routine or real-client use.
 */

import { DEMO_BUSINESS } from "@/lib/demo/customer-database";
import { buildNrr03DraftCreationBody, type Nrr03DraftCreationBody } from "@/lib/demo/nrr03-payload";
import { BLOCKED_MESSAGE, DRAFT_CONFIRMATION_TOKEN } from "@/lib/campaigns/preparation";
import { NRR_FIRSTNAME_MARKER } from "@/lib/campaigns/personalisation";
import { draftGuard as defaultGuard, type createAnalysisGuard } from "./analysis-guard";
import { authoriseDemoRequest, clientIp, jsonError, readJsonObject, type EndpointDeps, type ErrorBody, type ErrorTable } from "./endpoint-guards";
import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeErrorCode } from "./make-webhook";
import { COMMON_ERRORS } from "./nrr01-handler";
import { readDraft } from "./nrr03-handler";
import { classifyDraftBody, classifyDraftClientError, type BrevoDraftResult, type DraftOutcome } from "./nrr03-draft-response";

export type DraftErrorCode =
  | MakeErrorCode | "unauthenticated" | "forbidden" | "demo_only" | "bad_request" | "unknown_client" | "in_progress" | "busy"
  | "too_many_requests" | "contact_details" | "not_confirmed" | "temporary_marker" | "uncertain_outcome" | "not_created";

interface DraftMeta { test_mode: true; http_status: number | null; duration_ms: number; completed_at: string; sent_fields: string[]; response_fields: string[] }

export type DraftResponse =
  | { ok: true; outcome: "created"; draft: BrevoDraftResult; meta: DraftMeta }
  | { ok: true; outcome: "blocked"; message: string; reasons: string[]; meta: DraftMeta }
  | (ErrorBody<DraftErrorCode> & { detail?: string; possible_campaign_id?: string | null; critical?: boolean; draft_may_exist?: boolean });

const UNCERTAIN = "The outcome is uncertain: a draft may already exist in Brevo. Check Brevo before trying again.";
const ERRORS: ErrorTable<DraftErrorCode> = {
  ...COMMON_ERRORS,
  in_progress: [409, "A Brevo draft is already being created. Please wait for it to finish.", false],
  too_many_requests: [429, "Brevo draft limit reached for now. Please wait before trying again.", false],
  contact_details: [400, "Remove email addresses and telephone numbers from the draft before creating it in Brevo.", false],
  not_confirmed: [400, "Use the confirmation screen to create a Brevo draft.", false],
  temporary_marker: [400, "The draft still contains the temporary [[NRR_FIRSTNAME]] marker. Use the Brevo placeholder instead.", false],
  rejected: [502, "NRR 03 rejected the request as invalid. No Brevo draft was created.", false],
  rate_limited: [503, "The scenario is rate limiting requests. No Brevo draft was created. Please wait before trying again.", false],
  not_configured: [503, "NRR 03 isn't configured on the server yet. No Brevo draft was created.", false],
  not_created: [502, "No Brevo draft was created.", false],
  uncertain_outcome: [502, UNCERTAIN, false],
  timeout: [504, `NRR 03 took too long. ${UNCERTAIN}`, false],
  unavailable: [502, `NRR 03 couldn't be reached or had an error. ${UNCERTAIN}`, false],
  invalid_response: [502, `NRR 03's response couldn't be read. ${UNCERTAIN}`, false],
  incomplete_response: [502, UNCERTAIN, false],
  no_ai_response: [502, `NRR 03 returned no result. ${UNCERTAIN}`, false],
};
/** Failure codes after which Brevo may have created a draft. */
const MAYBE_CREATED: DraftErrorCode[] = ["timeout", "unavailable", "invalid_response", "incomplete_response", "no_ai_response", "uncertain_outcome"];

export async function handleCreateDraftRequest(req: Request, deps: EndpointDeps & { guard?: ReturnType<typeof createAnalysisGuard> } = {}): Promise<Response> {
  const auth = await authoriseDemoRequest(req, deps);
  if (!auth.ok) return jsonError(ERRORS, auth.reason);

  const input = await readJsonObject(req, 40_000);
  if (!input || typeof input.client_id !== "string") return jsonError(ERRORS, "bad_request");
  if (input.client_id !== DEMO_BUSINESS.clientId) return jsonError(ERRORS, "unknown_client");
  if (input.confirmation !== DRAFT_CONFIRMATION_TOKEN) return jsonError(ERRORS, "not_confirmed");
  const draft = readDraft(input.draft);
  if (draft === "invalid") return jsonError(ERRORS, "bad_request");
  if (draft === "contact_details") return jsonError(ERRORS, "contact_details");
  if (Object.values(draft).some((v) => typeof v === "string" && v.includes(NRR_FIRSTNAME_MARKER))) return jsonError(ERRORS, "temporary_marker");

  const url = getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", auth.env);
  if (!url) return jsonError(ERRORS, "not_configured");

  const decision = (deps.guard ?? defaultGuard).acquire(auth.sessionId, clientIp(req));
  if (!decision.allowed) return jsonError(ERRORS, decision.reason === "rate_limited" ? "too_many_requests" : decision.reason, { retryAfterMs: decision.retryAfterMs });

  try {
    const r = await runCreateDraft(buildNrr03DraftCreationBody(draft), { url, fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs });
    return Response.json(r.payload, { status: r.status, headers: { "cache-control": "no-store" } });
  } finally {
    decision.release();
  }
}

/** What happened, for callers that persist the outcome (live mode). */
export type DraftRunResult =
  | { kind: "created"; status: number; payload: DraftResponse; draft: BrevoDraftResult }
  | { kind: "blocked" | "not_created"; status: number; payload: DraftResponse }
  | { kind: "uncertain"; status: number; payload: DraftResponse; message: string; possibleCampaignId: string | null; critical: boolean };

function errorPayload(code: DraftErrorCode, extras: Record<string, unknown> = {}, missing?: string[]): { status: number; payload: DraftResponse } {
  const [status, message, retryable] = ERRORS[code];
  const payload = { ok: false as const, code, message, retryable, ...(missing?.length ? { missing_fields: missing.slice(0, 20) } : {}), ...extras };
  return { status, payload: payload as DraftResponse };
}

/**
 * Shared core (demo and live): send ONE draft-creation request to NRR 03 and
 * classify the outcome. Never retries.
 */
export async function runCreateDraft(
  body: Nrr03DraftCreationBody,
  opts: { url: URL; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<DraftRunResult> {
  const result = await callMakeWebhook<DraftOutcome>(body, {
    url: opts.url,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? MAKE_TIMEOUT_MS,
    parse: classifyDraftBody,
    parseClientError: classifyDraftClientError,
  });
  const meta = (status: number | null, fields: string[]): DraftMeta => ({
    test_mode: true, http_status: status, duration_ms: result.durationMs, completed_at: new Date().toISOString(), sent_fields: Object.keys(body), response_fields: fields,
  });

  if (!result.ok) {
    console.warn("[nrr03-draft] failed", { code: result.code, status: result.status ?? null, ms: result.durationMs });
    const mayExist = MAYBE_CREATED.includes(result.code);
    const e = errorPayload(result.code, { draft_may_exist: mayExist, ...(result.code === "rejected" && result.detail ? { detail: result.detail } : {}) }, result.missing);
    return mayExist
      ? { kind: "uncertain", ...e, message: ERRORS[result.code][1], possibleCampaignId: null, critical: false }
      : { kind: "not_created", ...e };
  }
  const o = result.data;
  console.info("[nrr03-draft] outcome", { outcome: o.kind, status: result.status, ms: result.durationMs, fields: o.response_fields });
  if (o.kind === "created") {
    return { kind: "created", status: 200, payload: { ok: true, outcome: "created", draft: o.draft, meta: meta(result.status, o.response_fields) }, draft: o.draft };
  }
  if (o.kind === "blocked") {
    return { kind: "blocked", status: 200, payload: { ok: true, outcome: "blocked", message: BLOCKED_MESSAGE, reasons: o.reasons, meta: meta(result.status, o.response_fields) } };
  }
  if (o.kind === "not_created") {
    return { kind: "not_created", ...errorPayload("not_created", { detail: o.reason, draft_may_exist: false }) };
  }
  const e = errorPayload("uncertain_outcome", { draft_may_exist: true, possible_campaign_id: o.possible_campaign_id, critical: o.critical }, o.problems);
  return { kind: "uncertain", ...e, message: ERRORS.uncertain_outcome[1], possibleCampaignId: o.possible_campaign_id, critical: o.critical };
}

export { ERRORS as DRAFT_ERRORS };
