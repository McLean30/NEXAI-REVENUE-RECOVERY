/**
 * Reduce an incoming customer email to the part NRR 04 needs: the customer's
 * own new words. Quoted history (our campaign email), signatures and device
 * footers are removed; email addresses, telephone numbers and postcodes are
 * replaced with placeholders. Pure and deterministic; it never adds text.
 */

import { EMAIL_PATTERN, PHONE_PATTERN, containsContactDetails } from "@/lib/integrations/contact-details";

export const MAX_EXCERPT = 3000;

const EMAIL_G = new RegExp(EMAIL_PATTERN.source, "g");
const PHONE_G = new RegExp(PHONE_PATTERN.source, "g");
// Wider phone net for redaction (international formats, spaced digits).
const LOOSE_PHONE_G = /\+?\d[\d\s().-]{8,}\d/g;
const POSTCODE_G = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;

/** Lines where quoted history starts: everything from here on is dropped. */
const HISTORY_MARKERS = [
  /^\s*On\s.{1,200}\swrote:\s*$/i,
  /^\s*Le\s.{1,200}\sa écrit\s*:\s*$/i,
  /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i,
  /^\s*-{2,}\s*Forwarded message\s*-{2,}\s*$/i,
  /^\s*_{10,}\s*$/,
  /^\s*From:\s.+$/i,
];
/** Signature separators: everything from here on is dropped. */
const SIGNATURE_MARKERS = [/^--\s?$/, /^\s*(Kind regards|Best regards|Regards|Many thanks|Thanks|Thank you|Cheers),?\s*$/i];
const FOOTER_LINES = [/^\s*Sent from my\s.{1,40}$/i, /^\s*Get Outlook for\s.{1,40}$/i, /^\s*Sent from (Yahoo|Mail for Windows|Outlook).*$/i];

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

export interface Minimised {
  text: string;
  redactions: number;
  /** Quoted history, signature or footer lines were removed. */
  trimmed: boolean;
  truncated: boolean;
}

export function minimiseReplyText(raw: string, opts: { keepSignOff?: boolean } = {}): Minimised {
  const lines = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").split("\n");
  const kept: string[] = [];
  let trimmed = false;
  for (const line of lines) {
    if (HISTORY_MARKERS.some((re) => re.test(line))) { trimmed = true; break; }
    if (!opts.keepSignOff && SIGNATURE_MARKERS.some((re) => re.test(line)) && kept.some((l) => l.trim())) { trimmed = true; break; }
    if (/^\s*>/.test(line) || FOOTER_LINES.some((re) => re.test(line))) { trimmed = true; continue; }
    kept.push(line);
  }
  let text = kept.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  let redactions = 0;
  const count = (re: RegExp, label: string) => {
    text = text.replace(re, () => ((redactions += 1), label));
  };
  count(EMAIL_G, "[email removed]");
  count(PHONE_G, "[phone removed]");
  count(LOOSE_PHONE_G, "[phone removed]");
  count(POSTCODE_G, "[postcode removed]");
  // Belt and braces: anything the detector still sees is removed line by line.
  if (containsContactDetails(text)) {
    text = text.split("\n").map((l) => (containsContactDetails(l) ? ((redactions += 1), "[line removed]") : l)).join("\n");
  }
  const truncated = text.length > MAX_EXCERPT;
  if (truncated) text = text.slice(0, MAX_EXCERPT - 1).trimEnd() + "…";
  return { text, redactions, trimmed, truncated };
}

/** Auto-replies, bounces and delivery reports are never captured. */
export function isAutomatedMessage(m: { subject?: string | null; from?: string | null; headers?: Record<string, string> }): boolean {
  const h = Object.fromEntries(Object.entries(m.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase()]));
  if (h["auto-submitted"] && h["auto-submitted"] !== "no") return true;
  if (h["x-autoreply"] || h["x-autorespond"] || h["x-auto-response-suppress"]?.includes("all")) return true;
  if (h["precedence"] && /bulk|junk|list|auto_reply/.test(h["precedence"])) return true;
  const from = (m.from ?? "").toLowerCase();
  if (/^(mailer-daemon|postmaster|no-?reply|bounces?)@/.test(from)) return true;
  const subject = (m.subject ?? "").toLowerCase();
  return /^(automatic reply|auto(-|\s)?reply|out of (the )?office|undeliverable|delivery status notification|mail delivery failed|returned mail)/.test(subject);
}
