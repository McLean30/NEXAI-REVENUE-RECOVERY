/**
 * NRR 02 OUTPUT ADAPTER (AI Campaign Creator).
 *
 * Explicit field mapping: the first listed name found is used, and the key
 * actually used is reported back (`fields_used`) so the live contract can be
 * confirmed. Required content is never invented: if it's missing, the
 * response is rejected with the missing field names.
 */

import { extractObject, pick, precheck, toList, toText } from "./parse-ai-json";

export interface Nrr02Campaign {
  campaign_name: string;
  target_segment: string | null;
  subject_lines: string[];
  email_body: string;
  follow_up_email: string | null;
  call_to_action: string;
  warnings: string[];
}

/** Preferred name first; alternatives are names the scenario might reasonably use. */
export const NRR02_FIELD_MAP: Record<keyof Nrr02Campaign, readonly string[]> = {
  campaign_name: ["campaign_name", "name", "campaign_title", "title"],
  target_segment: ["target_segment", "target_customer_segment", "recommended_segment", "segment", "audience"],
  subject_lines: ["subject_lines", "email_subject_lines", "subjects"],
  email_body: ["email_body", "main_email", "email", "email_draft", "reactivation_email"],
  follow_up_email: ["follow_up_email", "follow_up", "follow_up_draft", "followup_email"],
  call_to_action: ["call_to_action", "cta"],
  warnings: ["warnings", "campaign_warnings", "considerations", "risks"],
};
const REQUIRED: (keyof Nrr02Campaign)[] = ["campaign_name", "subject_lines", "email_body", "call_to_action"];
const KNOWN = Object.values(NRR02_FIELD_MAP).flat();

export type Nrr02Parse =
  | { ok: true; campaign: Nrr02Campaign; fields_used: Partial<Record<keyof Nrr02Campaign, string>>; response_fields: string[] }
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields"; missing?: string[] };

/** Split one long warnings paragraph into readable items where it clearly has several. */
export function splitWarnings(items: string[]): string[] {
  if (items.length !== 1) return items;
  const parts = items[0].split(/(?<=[.!?])\s+(?=[A-Z][A-Za-z ]{2,40}:)/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts.slice(0, 10) : items;
}

export function parseNrr02Response(raw: string): Nrr02Parse {
  const pre = precheck(raw);
  if (pre) return { ok: false, code: pre };
  const obj = extractObject(raw, KNOWN);
  if (!obj) return { ok: false, code: "invalid_json" };

  const fields_used: Partial<Record<keyof Nrr02Campaign, string>> = {};
  const get = (f: keyof Nrr02Campaign) => {
    const hit = pick(obj, NRR02_FIELD_MAP[f]);
    if (hit) fields_used[f] = hit.key;
    return hit?.value;
  };
  const campaign: Nrr02Campaign = {
    campaign_name: toText(get("campaign_name")).slice(0, 200),
    target_segment: toText(get("target_segment")).slice(0, 300) || null,
    subject_lines: toList(get("subject_lines")).map((s) => s.slice(0, 200)),
    email_body: toText(get("email_body")),
    follow_up_email: toText(get("follow_up_email")) || null,
    call_to_action: toText(get("call_to_action")).slice(0, 500),
    warnings: splitWarnings(toList(get("warnings"))),
  };
  const missing = REQUIRED.filter((k) => {
    const v = campaign[k];
    return Array.isArray(v) ? v.length === 0 : !v;
  }).map((k) => k as string);
  if (missing.length) return { ok: false, code: "missing_fields", missing };
  return { ok: true, campaign, fields_used, response_fields: Object.keys(obj).slice(0, 30) };
}
