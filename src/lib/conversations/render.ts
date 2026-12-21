/**
 * Safe display of customer messages. Messages are shown as TEXT, never as HTML:
 * HTML bodies are reduced to plain text, and links are shown as inert text with
 * their real destination, flagged when unsafe. Nothing here produces markup.
 */

export type Segment = { kind: "text"; text: string } | { kind: "link"; text: string; host: string | null; safe: boolean; reason?: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** HTML email body -> readable plain text (scripts, styles and tags removed). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, e: string) => {
      if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 31 && n < 0x10ffff ? String.fromCodePoint(n) : ""; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")  // zero-width and bidi-override characters
    .replace(/\n{3,}/g, "\n\n").trim();
}

const URL_RE = /\b((?:https?|javascript|data|vbscript|file):[^\s<>"']+|www\.[^\s<>"']+)/gi;

export function linkSafety(raw: string): { host: string | null; safe: boolean; reason?: string } {
  const lower = raw.toLowerCase();
  if (/^(javascript|data|vbscript|file):/.test(lower)) return { host: null, safe: false, reason: "Unsafe link type" };
  try {
    const u = new URL(lower.startsWith("www.") ? `https://${raw}` : raw);
    if (u.username || u.password) return { host: u.hostname, safe: false, reason: "Link hides a different destination" };
    if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return { host: u.hostname, safe: false, reason: "Link to a bare IP address" };
    if (u.hostname.startsWith("xn--") || u.hostname.includes(".xn--")) return { host: u.hostname, safe: false, reason: "Look-alike domain" };
    if (u.protocol === "http:") return { host: u.hostname, safe: false, reason: "Not encrypted (http)" };
    return { host: u.hostname, safe: true };
  } catch {
    return { host: null, safe: false, reason: "Malformed link" };
  }
}

/** Split text into plain segments and inert link segments. */
export function segmentText(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ kind: "text", text: text.slice(last, i) });
    const raw = m[0].replace(/[).,;:!?]+$/, "");
    out.push({ kind: "link", text: raw, ...linkSafety(raw) });
    last = i + raw.length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** Instructions aimed at an AI, inside customer text. Shown as a warning; never followed. */
export function looksLikePromptInjection(text: string): boolean {
  return /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|all)\b[^.\n]{0,40}\b(instructions?|rules?|prompts?)\b|\b(system prompt|you are now|act as|developer mode)\b|\b(send|give|reveal)\b[^.\n]{0,30}\b(api key|token|password|discount code)\b/i.test(text);
}
