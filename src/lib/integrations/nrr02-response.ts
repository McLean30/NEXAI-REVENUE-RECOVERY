/**
 * NRR 02 OUTPUT ADAPTER (AI Campaign Creator).
 *
 * Explicit field mapping: the first listed name found is used, and the key
 * actually used is reported back (`fields_used`) so the live contract can be
 * confirmed. Required content is never invented: if it's missing, the
 * response is rejected with the missing field names.
 *
 * Personalisation: the AI writes [[NRR_FIRSTNAME]] (Make.com would interpret
 * {{…}}). After validation, email_body and follow_up_email must contain it
 * (or already the exact Brevo token); it is converted to
 * {{ contact.FIRSTNAME|default:"there" }}. A missing marker, the marker in
 * any other field, or any other [[…]]/{{…}} placeholder is rejected.
 */

import { extractObject, pick, precheck, toList, toText } from "./parse-ai-json";
import { BREVO_FIRSTNAME_TOKEN, NRR_FIRSTNAME_MARKER, finaliseFirstNameMarker, unknownPlaceholders } from "@/lib/campaigns/personalisation";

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
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields" | "invalid_personalisation"; missing?: string[] };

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

  const problems = personalisationProblems(campaign);
  if (problems.length) return { ok: false, code: "invalid_personalisation", missing: problems };
  const finalised: Nrr02Campaign = {
    ...campaign,
    email_body: finaliseFirstNameMarker(campaign.email_body),
    follow_up_email: campaign.follow_up_email === null ? null : finaliseFirstNameMarker(campaign.follow_up_email),
  };
  return { ok: true, campaign: finalised, fields_used, response_fields: Object.keys(obj).slice(0, 30) };
}

/** Human-readable problems with the first-name marker or placeholders (empty when valid). */
export function personalisationProblems(c: Nrr02Campaign): string[] {
  const problems: string[] = [];
  const bodies: [string, string | null][] = [["email_body", c.email_body], ["follow_up_email", c.follow_up_email]];
  for (const [field, text] of bodies) {
    if (text === null) continue;
    if (!text.includes(NRR_FIRSTNAME_MARKER) && !text.includes(BREVO_FIRSTNAME_TOKEN)) problems.push(`${field}: ${NRR_FIRSTNAME_MARKER} marker missing`);
    for (const p of unknownPlaceholders(finaliseFirstNameMarker(text))) problems.push(`${field}: unknown placeholder ${p}`);
  }
  const others: [string, string][] = [
    ["campaign_name", c.campaign_name], ["target_segment", c.target_segment ?? ""], ["call_to_action", c.call_to_action],
    ...c.subject_lines.map((x, i): [string, string] => [`subject_lines[${i}]`, x]),
  ];
  for (const [field, text] of others) {
    if (text.includes(NRR_FIRSTNAME_MARKER) || text.includes(BREVO_FIRSTNAME_TOKEN)) problems.push(`${field}: personalisation is only supported in the email bodies`);
    for (const p of unknownPlaceholders(text.split(NRR_FIRSTNAME_MARKER).join(""))) problems.push(`${field}: unknown placeholder ${p}`);
  }
  return problems.slice(0, 10);
}
