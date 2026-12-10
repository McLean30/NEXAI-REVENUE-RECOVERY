/**
 * NRR 03 – live-client campaign DRAFT route (Make scenario 8801767).
 *
 * The scenario's separate live route creates ONE Brevo draft for a real client:
 * verified client sender, tagged Reply-To, the campaign's own Brevo list,
 * nothing sent. It is selected by test_mode: false with the fields below. The
 * test-only route (test_mode: true) is unchanged and still used by the
 * test-mode "Create Brevo Draft" card.
 *
 * Every flag is set by the server, only after the server itself has checked
 * what it asserts (see handleLiveBrevoDraft); nothing comes from the browser.
 */

import { extractObject, isRecord, own, precheck } from "./parse-ai-json";
import { classifyDraftClientError, type DraftOutcome } from "./nrr03-draft-response";

export interface Nrr03LiveDraftBody {
  business_name: string;
  campaign_name: string;
  subject_line: string;
  email_body: string;
  target_segment: string;
  human_approved: true;
  marketing_eligibility_verified: true;
  test_mode: false;
  draft_only: true;
  human_draft_approved: true;
  contacts_reviewed: true;
  suppression_verified: true;
  sender_email: string;
  reply_to: string;
  brevo_list_id: number;
}

export function buildNrr03LiveDraftBody(p: {
  businessName: string; campaignName: string; subject: string; emailBody: string; targetSegment: string;
  senderEmail: string; replyTo: string; brevoListId: number;
}): Nrr03LiveDraftBody {
  return {
    business_name: p.businessName,
    campaign_name: p.campaignName,
    subject_line: p.subject,
    email_body: p.emailBody,
    target_segment: p.targetSegment,
    human_approved: true,
    marketing_eligibility_verified: true,
    test_mode: false,
    draft_only: true,
    human_draft_approved: true,
    contacts_reviewed: true,
    suppression_verified: true,
    sender_email: p.senderEmail,
    reply_to: p.replyTo,
    brevo_list_id: p.brevoListId,
  };
}

export interface LiveDraftResult { campaign_id: string; campaign_status: "draft" }

export type LiveDraftOutcome =
  | { kind: "created"; draft: LiveDraftResult; response_fields: string[] }
  | Exclude<DraftOutcome, { kind: "created" }>;

const KNOWN = ["ok", "campaign_id", "campaign_status", "status", "sent", "scheduled", "test_mode", "brevo_list_id", "error", "message"];

function campaignId(v: unknown): string | null {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v.trim() : "";
  return /^\d{1,12}$/.test(s) ? s : null;
}

/**
 * Created only with a numeric Brevo campaign id and a "draft" status, and
 * nothing claiming it was sent, scheduled, made in test mode or built on a
 * different list. Anything else that mentions a campaign is UNCERTAIN (a draft
 * may exist in Brevo); the id is never invented.
 */
export function validateLiveDraft(o: Record<string, unknown>, expected: { brevoListId: number }): LiveDraftOutcome {
  const response_fields = Object.keys(o).slice(0, 30);
  const id = campaignId(own(o, "campaign_id"));
  const status = String(own(o, "campaign_status") ?? own(o, "status") ?? "").trim().toLowerCase();
  const problems: string[] = [];
  const critical: string[] = [];
  if (o.ok === false) problems.push("ok is false");
  if (!id) problems.push("campaign_id missing or not a Brevo id");
  if (status !== "draft") problems.push("status isn't draft");
  for (const f of ["sent", "scheduled"] as const) if (o[f] === true) critical.push(`${f} is true`);
  if (o.test_mode === true) problems.push("answered by the test-mode route");
  const list = own(o, "brevo_list_id");
  if (list !== undefined && list !== null && Number(list) !== expected.brevoListId) critical.push("a different Brevo list was used");
  if (critical.length || problems.length) {
    return { kind: "uncertain", possible_campaign_id: id, problems: [...critical, ...problems], critical: critical.length > 0, response_fields };
  }
  return { kind: "created", draft: { campaign_id: id!, campaign_status: "draft" }, response_fields };
}

export function classifyLiveDraftBody(raw: string, expected: { brevoListId: number }):
  { ok: true; value: LiveDraftOutcome } | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" } {
  const pre = precheck(raw);
  if (pre) return { ok: false, code: pre };
  const o = extractObject(raw, KNOWN);
  if (!o || !isRecord(o)) return { ok: false, code: "invalid_json" };
  if (["campaign_id", "campaign_status", "sent", "scheduled"].some((k) => Object.hasOwn(o, k))) return { ok: true, value: validateLiveDraft(o, expected) };
  if (o.ok === false || typeof o.error === "string") {
    const reason = typeof o.message === "string" ? o.message : typeof o.error === "string" ? o.error : "NRR 03 didn't create the draft.";
    return { ok: true, value: { kind: "not_created", reason: reason.slice(0, 300), response_fields: Object.keys(o).slice(0, 30) } };
  }
  return { ok: true, value: { kind: "uncertain", possible_campaign_id: null, problems: ["unrecognised response"], critical: false, response_fields: Object.keys(o).slice(0, 30) } };
}

export { classifyDraftClientError as classifyLiveDraftClientError };
