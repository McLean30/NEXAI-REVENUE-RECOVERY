/**
 * NRR 03 OUTPUT CLASSIFIER (Brevo Campaign Manager, TEST MODE).
 *
 * Three expected outcomes:
 *  - "blocked": the scenario refused because approval or eligibility is
 *    missing. This is an expected SAFETY BLOCK, not a system failure.
 *  - "simulated": the scenario returned a simulated draft. It is ALWAYS shown
 *    as "SIMULATED DRAFT — NOT CREATED IN BREVO"; nothing here claims a real
 *    campaign exists.
 *  - "invalid": the scenario said the request itself was invalid.
 * Values are reduced to short plain text; secrets/URLs are never displayed.
 */

import { missingFieldsFrom400, safeErrorDetail } from "./make-text";
import { extractObject, isRecord, toText } from "./parse-ai-json";

export interface PreparedField { label: string; value: string }

export type Nrr03Outcome =
  | { kind: "blocked"; reasons: string[]; response_fields: string[] }
  | { kind: "simulated"; marked_simulated: boolean; fields: PreparedField[]; response_fields: string[] }
  | { kind: "invalid"; detail: string; missing: string[]; response_fields: string[] };

const KNOWN = ["status", "result", "outcome", "simulated", "simulation", "draft", "campaign", "blocked", "approved", "success", "message", "error", "test_mode"];
const STATUS_KEYS = ["status", "result", "outcome", "state", "decision", "mode", "type"];
const MESSAGE_KEYS = ["message", "reason", "reasons", "error", "errors", "detail", "details", "warnings", "notes"];
const NESTED_KEYS = ["draft", "campaign", "simulated_draft", "prepared_campaign", "brevo_draft", "data"];
const SENSITIVE_KEY = /key|token|secret|password|auth|webhook|cookie|session|url|link|href|email_address|recipients?$/i;
const APPROVAL = /approv|eligib/i;
const BLOCK_WORDS = /block|reject|denied|refus|not[ _-]?(?:approved|allowed|eligible|verified)|ineligib|awaiting[ _-]?approval|unapproved|unverified/i;

function messages(o: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of MESSAGE_KEYS) {
    const v = Object.hasOwn(o, k) ? o[k] : undefined;
    for (const item of Array.isArray(v) ? v : [v]) {
      const t = typeof item === "string" ? item : isRecord(item) ? toText(item) : "";
      const clean = t ? safeErrorDetail(t) : "";
      if (clean) out.push(clean);
    }
  }
  return [...new Set(out)].slice(0, 8);
}

function statusText(o: Record<string, unknown>): string {
  return STATUS_KEYS.map((k) => (Object.hasOwn(o, k) && typeof o[k] === "string" ? (o[k] as string) : "")).join(" ");
}

function displayFields(o: Record<string, unknown>): PreparedField[] {
  const out: PreparedField[] = [];
  const add = (prefix: string, obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) {
      if (out.length >= 20) return;
      if (SENSITIVE_KEY.test(k)) continue;
      if (isRecord(v) && NESTED_KEYS.includes(k) && !prefix) {
        add(k, v);
        continue;
      }
      const text = toText(v);
      if (!text) continue;
      const clean = safeErrorDetail(text.length > 600 ? `${text.slice(0, 600)}…` : text);
      if (clean) out.push({ label: `${prefix ? `${prefix.replace(/_/g, " ")} › ` : ""}${k.replace(/_/g, " ")}`, value: clean });
    }
  };
  add("", o);
  return out;
}

/** HTTP 2xx bodies. */
export function classifyNrr03Body(raw: string):
  | { ok: true; value: Nrr03Outcome }
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields"; missing?: string[] } {
  const t = raw.trim();
  if (!t) return { ok: false, code: "empty_response" };
  if (/^accepted$/i.test(t)) return { ok: false, code: "no_ai_response" };
  const o = extractObject(raw, KNOWN);
  if (!o) return { ok: false, code: "invalid_json" };
  const response_fields = Object.keys(o).slice(0, 30);
  const status = statusText(o);
  const msgs = messages(o);
  const allText = `${status} ${msgs.join(" ")}`;

  const blocked = o.blocked === true || o.allowed === false || o.approved === false || (BLOCK_WORDS.test(status) && APPROVAL.test(allText))
    || (o.success === false && APPROVAL.test(allText)) || (/block/i.test(status));
  if (blocked) return { ok: true, value: { kind: "blocked", reasons: msgs, response_fields } };

  if (o.success === false || /\b(?:error|invalid|fail(?:ed|ure)?)\b/i.test(status)) {
    return { ok: true, value: { kind: "invalid", detail: msgs.join(" — ").slice(0, 300), missing: [], response_fields } };
  }

  const fields = displayFields(o);
  if (fields.length === 0) return { ok: false, code: "missing_fields", missing: ["draft"] };
  const nested = NESTED_KEYS.map((k) => (Object.hasOwn(o, k) && isRecord(o[k]) ? (o[k] as Record<string, unknown>) : null)).filter(Boolean) as Record<string, unknown>[];
  const marked = [o, ...nested].some((x) => x.simulated === true || x.simulation === true || /simulat/i.test(statusText(x)) || /simulat/i.test(messages(x).join(" ")));
  return { ok: true, value: { kind: "simulated", marked_simulated: marked, fields, response_fields } };
}

/** HTTP 4xx bodies (except 429): approval/eligibility refusals are expected blocks; anything else is an invalid request. */
export function classifyNrr03ClientError(_status: number, text: string): Nrr03Outcome | null {
  const names = missingFieldsFrom400(text);
  const nonSafety = names.filter((n) => !APPROVAL.test(n));
  if (nonSafety.length) return null; // a genuine field/validation problem
  if (!APPROVAL.test(text)) return null;
  let o: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(text);
    o = isRecord(v) ? v : null;
  } catch {
    o = null;
  }
  const reasons = o ? messages(o) : [safeErrorDetail(text)].filter(Boolean);
  return { kind: "blocked", reasons, response_fields: o ? Object.keys(o).slice(0, 30) : [] };
}
