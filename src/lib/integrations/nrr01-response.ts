/**
 * Parses and validates the NRR 01 response from Make.com.
 *
 * Make.com's Webhook Response module maps the AI module's Result straight into
 * the body, so a 200 response may contain JSON, JSON *text* (sometimes
 * double-encoded or wrapped in ```json fences), plain text, or "Accepted" when
 * no response module ran. Nothing is trusted: the result must parse to an
 * object with every required field, and every value is reduced to plain text
 * (it is rendered as text, never as HTML, and never acted upon).
 */

export const MAX_RESPONSE_BYTES = 200_000;
const MAX_FIELD_CHARS = 8_000;
const MAX_LIST_ITEMS = 10;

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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Turn the raw body into an object, unwrapping the common shapes Make/AI produce. */
export function extractObject(raw: string): Record<string, unknown> | null {
  let text = raw.replace(/^﻿/, "").trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) text = fence[1].trim();

  let value: unknown = tryJson(text);
  if (value === undefined) {
    // Prose around a JSON object: take the outermost braces.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) value = tryJson(text.slice(start, end + 1));
  }
  // Double-encoded JSON text.
  for (let i = 0; i < 2 && typeof value === "string"; i++) value = tryJson(value.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  // A single wrapper key such as { "result": "{...}" } or { "Result": {...} }.
  if (isRecord(value) && !REQUIRED_FIELDS.some((k) => Object.hasOwn(value as object, k))) {
    for (const key of ["result", "Result", "output", "content", "data", "analysis", "body"]) {
      const inner = own(value, key);
      const parsed = typeof inner === "string" ? extractObject(inner) : inner;
      if (isRecord(parsed)) {
        value = parsed;
        break;
      }
    }
  }
  return isRecord(value) ? value : null;
}

const clip = (s: string) => (s.length > MAX_FIELD_CHARS ? `${s.slice(0, MAX_FIELD_CHARS)}…` : s);

/** Reduce any JSON value to readable plain text. */
export function toText(v: unknown, depth = 0): string {
  if (v === null || v === undefined || depth > 3) return "";
  if (typeof v === "string") return clip(v.replace(/\r\n/g, "\n").trim());
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return clip(v.slice(0, MAX_LIST_ITEMS).map((x) => toText(x, depth + 1)).filter(Boolean).join("\n"));
  if (isRecord(v)) {
    const subject = toText(own(v, "subject"), depth + 1);
    const body = toText(own(v, "body") ?? own(v, "text") ?? own(v, "content"), depth + 1);
    if (body) return clip(subject ? `Subject: ${subject}\n\n${body}` : body);
    return clip(
      Object.keys(v).slice(0, 20)
        .map((k) => {
          const t = toText(v[k], depth + 1);
          return t ? `${k.replace(/_/g, " ")}: ${t}` : "";
        })
        .filter(Boolean)
        .join("\n"),
    );
  }
  return "";
}

function toList(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(/\n+/) : v === undefined || v === null ? [] : [v];
  return items
    .map((x) => toText(x).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean)
    .slice(0, MAX_LIST_ITEMS);
}

export function parseNrr01Response(raw: string): ParseResult {
  const text = raw.trim();
  if (!text) return { ok: false, code: "empty_response" };
  if (/^accepted$/i.test(text)) return { ok: false, code: "no_ai_response" };
  const obj = extractObject(text);
  if (!obj) return { ok: false, code: "invalid_json" };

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
