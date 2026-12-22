/**
 * SMS message composition: personalisation, client identification and
 * opt-out wording checks. Pure functions, used by the composer preview and
 * re-run on the server before anything is prepared.
 */

import { analyseSms, MAX_SMS_SEGMENTS, type SegmentInfo } from "./segments";

/**
 * Placeholders an SMS may use. Values come only from the verified customer
 * facts (lib/personalisation/render.ts); a customer missing a needed fact is
 * excluded for review, never sent a generic text.
 */
export const SMS_PLACEHOLDERS = ["first_name", "business_name", "previous_service", "next_service_due", "history_description", "history_when", "history_sentence", "quote_reference"] as const;
export type SmsPlaceholder = (typeof SMS_PLACEHOLDERS)[number];

export const DEFAULT_OPT_OUT = "Reply STOP to opt out.";

/** Realistic worst-case widths used for the segment estimate (names vary in length). */
const WORST_CASE: Record<SmsPlaceholder, number> = { first_name: 12, business_name: 30, previous_service: 30, next_service_due: 17, history_description: 40, history_when: 17,
  history_sentence: 75, quote_reference: 20 };

export interface PersonalisationValues {
  first_name?: string | null;
  business_name?: string | null;
  previous_service?: string | null;
  next_service_due?: string | null;
}

const TOKEN = /\{\{?\s*([a-z_]+)\s*\}?\}/g;

/** Placeholders used in a message, including unknown ones (reported as problems). */
export function placeholdersIn(body: string): string[] {
  return [...new Set([...body.matchAll(TOKEN)].map((m) => m[1]))];
}

/**
 * DISPLAY-ONLY preview with sample values (the composer's phone mock-up). Real
 * texts are rendered by renderPersonalised from verified facts, which holds a
 * customer instead of falling back to "there".
 */
export function personalise(body: string, v: PersonalisationValues): string {
  return body
    .replace(TOKEN, (_, key: string) => {
      const val = (v as Record<string, string | null | undefined>)[key];
      if (val && val.trim()) return val.trim();
      return key === "first_name" ? "there" : "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.!?])/g, "$1")
    .trim();
}

/** The message with every placeholder at a realistic maximum width (for the segment estimate). */
export function worstCase(body: string): string {
  return body.replace(TOKEN, (_, key: string) => "x".repeat(WORST_CASE[key as SmsPlaceholder] ?? 20));
}

export type ComposeProblemCode =
  | "empty" | "unknown_placeholder" | "no_client_name" | "no_opt_out" | "too_long" | "unicode" | "url_shortener" | "all_caps";

export interface ComposeProblem {
  code: ComposeProblemCode;
  severity: "block" | "warn";
  message: string;
}

export interface ComposeCheck {
  problems: ComposeProblem[];
  /** Estimate for the longest likely personalised message. */
  estimate: SegmentInfo;
  /** Estimate with the placeholders as written. */
  asWritten: SegmentInfo;
  canSubmit: boolean;
}

/**
 * Check a message before it can move to Review. Blocking problems: no text,
 * unknown placeholders, the client not identified, no opt-out wording, or
 * more than MAX_SMS_SEGMENTS parts.
 */
export function checkSmsBody(body: string, clientName: string): ComposeCheck {
  const problems: ComposeProblem[] = [];
  const text = body.trim();
  const estimate = analyseSms(worstCase(text));
  const asWritten = analyseSms(text);
  if (!text) problems.push({ code: "empty", severity: "block", message: "Write the message." });
  const unknown = placeholdersIn(text).filter((p) => !(SMS_PLACEHOLDERS as readonly string[]).includes(p));
  if (unknown.length) problems.push({ code: "unknown_placeholder", severity: "block", message: `Unknown placeholder${unknown.length > 1 ? "s" : ""}: ${unknown.map((u) => `{${u}}`).join(", ")}.` });
  const name = clientName.trim().toLowerCase();
  const identifies = text.toLowerCase().includes("{business_name}") || (name.length > 0 && text.toLowerCase().includes(name));
  if (text && !identifies) problems.push({ code: "no_client_name", severity: "block", message: `Say who the message is from: include "${clientName}" or {business_name}.` });
  if (text && !/\bstop\b/i.test(text)) problems.push({ code: "no_opt_out", severity: "block", message: `Include opt-out wording, e.g. "${DEFAULT_OPT_OUT}"` });
  if (estimate.segments > MAX_SMS_SEGMENTS) problems.push({ code: "too_long", severity: "block", message: `Too long: up to ${estimate.segments} parts once personalised (limit ${MAX_SMS_SEGMENTS}).` });
  if (asWritten.encoding === "UCS-2") problems.push({ code: "unicode", severity: "warn", message: `Contains ${asWritten.unicodeCharacters.join(" ")} — the message uses Unicode, so fewer characters fit in each part.` });
  if (/\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd)\b/i.test(text)) problems.push({ code: "url_shortener", severity: "warn", message: "Link shorteners are often filtered as spam. Use the full web address." });
  const letters = text.replace(/\{[^}]*\}/g, "").replace(/[^A-Za-z]/g, "");
  if (letters.length >= 20 && letters === letters.toUpperCase() && !/^STOP$/i.test(letters)) problems.push({ code: "all_caps", severity: "warn", message: "Messages in capitals read as shouting and are more likely to be reported." });
  return { problems, estimate, asWritten, canSubmit: !problems.some((p) => p.severity === "block") };
}
