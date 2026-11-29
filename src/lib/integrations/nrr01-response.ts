/**
 * NRR 01 output adapter: validates the AI Customer & Campaign Analyser JSON.
 * Shared parsing lives in ./parse-ai-json.
 */

import { extractObject, own, precheck, toList, toText } from "./parse-ai-json";

export { MAX_RESPONSE_BYTES, toText } from "./parse-ai-json";

export interface Nrr01Analysis {
  recommended_segment: string;
  reasoning: string;
  campaign_strategy: string;
  subject_lines: string[];
  email_draft: string;
  follow_up_draft: string | null;
  call_to_action: string;
  warnings: string[];
}

export const REQUIRED_FIELDS = [
  "recommended_segment", "reasoning", "campaign_strategy", "subject_lines", "email_draft", "call_to_action", "warnings",
] as const;

export type ParseResult =
  | { ok: true; analysis: Nrr01Analysis }
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields"; missing?: string[] };

export function parseNrr01Object(obj: Record<string, unknown>): ParseResult {
  const analysis: Nrr01Analysis = {
    recommended_segment: toText(own(obj, "recommended_segment")),
    reasoning: toText(own(obj, "reasoning")),
    campaign_strategy: toText(own(obj, "campaign_strategy")),
    subject_lines: toList(own(obj, "subject_lines")),
    email_draft: toText(own(obj, "email_draft")),
    follow_up_draft: toText(own(obj, "follow_up_draft")) || null,
    call_to_action: toText(own(obj, "call_to_action")),
    warnings: toList(own(obj, "warnings")),
  };
  const missing = REQUIRED_FIELDS.filter((k) => {
    if (k === "warnings") return !Object.hasOwn(obj, "warnings"); // may be an empty list
    const val = analysis[k];
    return Array.isArray(val) ? val.length === 0 : !val;
  });
  if (missing.length) return { ok: false, code: "missing_fields", missing };
  return { ok: true, analysis };
}

export function parseNrr01Response(raw: string): ParseResult {
  const pre = precheck(raw);
  if (pre) return { ok: false, code: pre };
  const obj = extractObject(raw, REQUIRED_FIELDS);
  if (!obj) return { ok: false, code: "invalid_json" };
  return parseNrr01Object(obj);
}

/** Stable serialisation used to sign/verify an analysis hand-off (field order fixed). */
export function canonicalAnalysis(a: Nrr01Analysis): string {
  return JSON.stringify([
    a.recommended_segment, a.reasoning, a.campaign_strategy, a.subject_lines, a.email_draft, a.follow_up_draft, a.call_to_action, a.warnings,
  ]);
}

/** Strictly re-check an analysis object coming back from the browser (types only; content is verified by signature). */
export function asAnalysis(v: unknown): Nrr01Analysis | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const str = (k: string, max = 9000) => (typeof o[k] === "string" && (o[k] as string).length <= max ? (o[k] as string) : null);
  const list = (k: string) =>
    Array.isArray(o[k]) && (o[k] as unknown[]).length <= 10 && (o[k] as unknown[]).every((x) => typeof x === "string" && x.length <= 9000) ? (o[k] as string[]) : null;
  const a = {
    recommended_segment: str("recommended_segment"), reasoning: str("reasoning"), campaign_strategy: str("campaign_strategy"),
    subject_lines: list("subject_lines"), email_draft: str("email_draft"),
    follow_up_draft: o.follow_up_draft === null ? null : str("follow_up_draft"), call_to_action: str("call_to_action"), warnings: list("warnings"),
  };
  if (Object.entries(a).some(([k, val]) => val === null && k !== "follow_up_draft")) return null;
  if (o.follow_up_draft !== null && a.follow_up_draft === null) return null;
  return a as Nrr01Analysis;
}
