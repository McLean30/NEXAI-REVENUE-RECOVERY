/**
 * Shared, defensive parsing for AI output returned through Make.com.
 *
 * Make.com Webhook Response modules often map an AI module's text output
 * straight into the body, so a 200 may hold JSON, JSON *text* (sometimes
 * double-encoded or wrapped in ```json fences), prose around JSON, or
 * "Accepted" when no response module ran. Nothing is trusted: callers decide
 * which fields are required, and every value is reduced to plain text that is
 * rendered as text (never HTML) and never acted upon.
 */

export const MAX_RESPONSE_BYTES = 200_000;
const MAX_FIELD_CHARS = 8_000;
const MAX_LIST_ITEMS = 10;
const WRAPPER_KEYS = ["result", "Result", "output", "content", "data", "analysis", "campaign", "body"];

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const own = (o: Record<string, unknown>, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Turn a raw body into an object, unwrapping the common shapes Make/AI
 * produce. `knownKeys` are fields the expected object has at its top level;
 * an object with none of them is checked for a single wrapper key.
 */
export function extractObject(raw: string, knownKeys: readonly string[]): Record<string, unknown> | null {
  let text = raw.replace(/^﻿/, "").trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) text = fence[1].trim();

  let value: unknown = tryJson(text);
  if (value === undefined) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) value = tryJson(text.slice(start, end + 1));
  }
  for (let i = 0; i < 2 && typeof value === "string"; i++) value = tryJson(value.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  if (isRecord(value) && !knownKeys.some((k) => Object.hasOwn(value as object, k))) {
    for (const key of WRAPPER_KEYS) {
      const inner = own(value, key);
      const parsed = typeof inner === "string" ? extractObject(inner, knownKeys) : inner;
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

/** A list of short text items (strings, arrays or newline-separated text). */
export function toList(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(/\n+/) : v === undefined || v === null ? [] : [v];
  return items
    .map((x) => toText(x).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean)
    .slice(0, MAX_LIST_ITEMS);
}

/** First own property present among `aliases` (explicit adapter mapping). */
export function pick(obj: Record<string, unknown>, aliases: readonly string[]): { key: string; value: unknown } | null {
  for (const k of aliases) if (Object.hasOwn(obj, k)) return { key: k, value: obj[k] };
  return null;
}

/** Common pre-checks before parsing: empty bodies and Make's "Accepted". */
export function precheck(raw: string): "empty_response" | "no_ai_response" | null {
  const t = raw.trim();
  if (!t) return "empty_response";
  if (/^accepted$/i.test(t)) return "no_ai_response";
  return null;
}
