/**
 * NRR 03 DRAFT-CREATION RESPONSE VALIDATOR (Milestone 7).
 *
 * A draft counts as created ONLY if the response has ok: true, a real
 * campaign_id, campaign_name, campaign_status "draft", provider "brevo",
 * test_mode true, and sent/scheduled/recipients_attached all false.
 *
 * Anything that can't prove either outcome is UNCERTAIN: Brevo may already
 * hold a draft, so the user must check Brevo before trying again. A
 * campaign ID is never invented.
 */

import { classifyNrr03Body, classifyNrr03ClientError } from "./nrr03-response";
import { extractObject, isRecord, own, precheck } from "./parse-ai-json";
import { safeErrorDetail } from "./make-text";

export interface BrevoDraftResult {
  campaign_id: string;
  campaign_name: string;
  campaign_status: "draft";
  provider: "brevo";
  test_mode: true;
  sent: false;
  scheduled: false;
  recipients_attached: false;
}

export type DraftOutcome =
  | { kind: "created"; draft: BrevoDraftResult; response_fields: string[] }
  | { kind: "blocked"; reasons: string[]; response_fields: string[] }
  | { kind: "not_created"; reason: string; response_fields: string[] }
  | { kind: "uncertain"; possible_campaign_id: string | null; problems: string[]; critical: boolean; response_fields: string[] };

const KNOWN = ["ok", "campaign_id", "campaign_status", "provider", "sent", "scheduled", "recipients_attached", "status", "error", "message"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function campaignId(v: unknown): string | null {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : "";
  return ID.test(s) ? s : null;
}

export function validateDraftObject(o: Record<string, unknown>): DraftOutcome {
  const response_fields = Object.keys(o).slice(0, 30);
  const id = campaignId(own(o, "campaign_id"));
  const problems: string[] = [];
  if (o.ok !== true) problems.push("ok must be true");
  if (!id) problems.push("campaign_id missing or invalid");
  const name = typeof o.campaign_name === "string" ? o.campaign_name.trim().slice(0, 200) : "";
  if (!name) problems.push("campaign_name missing");
  if (typeof o.campaign_status !== "string" || o.campaign_status.trim().toLowerCase() !== "draft") problems.push("campaign_status must be draft");
  if (typeof o.provider !== "string" || o.provider.trim().toLowerCase() !== "brevo") problems.push("provider must be brevo");
  if (o.test_mode !== true) problems.push("test_mode must be true");
  const critical: string[] = [];
  for (const f of ["sent", "scheduled", "recipients_attached"] as const) {
    if (o[f] === true) critical.push(`${f} is true`);
    else if (o[f] !== false) problems.push(`${f} must be false`);
  }
  if (critical.length || problems.length) {
    return { kind: "uncertain", possible_campaign_id: id, problems: [...critical, ...problems], critical: critical.length > 0, response_fields };
  }
  return {
    kind: "created",
    draft: { campaign_id: id!, campaign_name: name, campaign_status: "draft", provider: "brevo", test_mode: true, sent: false, scheduled: false, recipients_attached: false },
    response_fields,
  };
}

/** HTTP 2xx bodies. */
export function classifyDraftBody(raw: string): { ok: true; value: DraftOutcome } | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" } {
  const pre = precheck(raw);
  if (pre) return { ok: false, code: pre };
  const o = extractObject(raw, KNOWN);
  if (!o) return { ok: false, code: "invalid_json" };
  // Anything mentioning a campaign ID or the draft flags is judged as a draft result.
  if (["campaign_id", "sent", "scheduled", "recipients_attached", "campaign_status"].some((k) => Object.hasOwn(o, k))) return { ok: true, value: validateDraftObject(o) };
  // Otherwise it's one of the existing NRR 03 routes (safety block / simulated / invalid).
  const legacy = classifyNrr03Body(raw);
  if (legacy.ok) {
    const v = legacy.value;
    if (v.kind === "blocked") return { ok: true, value: { kind: "blocked", reasons: v.reasons, response_fields: v.response_fields } };
    if (v.kind === "invalid") return { ok: true, value: { kind: "not_created", reason: v.detail || "NRR 03 said the request was invalid.", response_fields: v.response_fields } };
    return { ok: true, value: { kind: "not_created", reason: "NRR 03 returned a simulated draft, so no Brevo draft was created.", response_fields: v.response_fields } };
  }
  return { ok: true, value: { kind: "uncertain", possible_campaign_id: null, problems: ["unrecognised response"], critical: false, response_fields: Object.keys(o).slice(0, 30) } };
}

/** HTTP 4xx bodies (except 429): a safety block, or a definite rejection (validation runs before Brevo). */
export function classifyDraftClientError(status: number, text: string): DraftOutcome | null {
  const block = classifyNrr03ClientError(status, text);
  if (block && block.kind === "blocked") return { kind: "blocked", reasons: block.reasons, response_fields: block.response_fields };
  let o: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(text);
    o = isRecord(v) ? v : null;
  } catch {
    o = null;
  }
  // A 4xx that nevertheless reports a campaign ID is not trusted as "not created".
  if (o && campaignId(own(o, "campaign_id"))) return { kind: "uncertain", possible_campaign_id: campaignId(own(o, "campaign_id")), problems: [`HTTP ${status} with a campaign ID`], critical: false, response_fields: Object.keys(o) };
  return null;
}

export { safeErrorDetail };
