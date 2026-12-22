/**
 * Recipient-specific unsubscribe links for the promotional emails NRR sends
 * itself (individually personalised campaign emails and follow-up emails).
 *
 * A link names ONE send (campaign send row or follow-up attempt) and is signed
 * with NRR_UNSUBSCRIBE_SECRET (HMAC-SHA256), so it can't be guessed or edited to
 * reach another customer. Opening the link only shows a confirmation page;
 * the unsubscribe happens on POST: the page's button, or the RFC 8058
 * one-click POST mail providers send from the List-Unsubscribe header. The
 * database then suppresses that email address for THAT client only.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type UnsubscribeKind = "campaign" | "followup";
const PREFIX: Record<UnsubscribeKind, string> = { campaign: "c", followup: "f" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface UnsubscribeConfig { secret: string; baseUrl: string }

/** Both values are required; without them NRR refuses to send promotional email. */
export function unsubscribeConfig(env: Record<string, string | undefined> = process.env): UnsubscribeConfig | null {
  const secret = env.NRR_UNSUBSCRIBE_SECRET ?? "";
  const base = (env.NRR_PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
  // HTTPS in every real deployment; plain http only for a local test server.
  if (secret.length < 32 || !/^(https:\/\/[a-z0-9.-]+(:\d+)?|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/i.test(base)) return null;
  return { secret, baseUrl: base };
}

const sig = (secret: string, payload: string) => createHmac("sha256", secret).update(`nrr-unsubscribe-v1:${payload}`).digest("base64url").slice(0, 32);

export function signUnsubscribe(kind: UnsubscribeKind, id: string, secret: string): string {
  const payload = `${PREFIX[kind]}${id.toLowerCase()}`;
  return `${payload}.${sig(secret, payload)}`;
}

export function verifyUnsubscribe(token: string, secret: string): { kind: UnsubscribeKind; id: string } | null {
  const m = /^([cf])([0-9a-f-]{36})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m || !UUID.test(m[2]) || secret.length < 32) return null;
  const want = Buffer.from(sig(secret, `${m[1]}${m[2]}`));
  const given = Buffer.from(m[3]);
  if (want.length !== given.length || !timingSafeEqual(want, given)) return null;
  return { kind: m[1] === "c" ? "campaign" : "followup", id: m[2] };
}

export function unsubscribeUrls(cfg: UnsubscribeConfig, kind: UnsubscribeKind, id: string): { page: string; oneClick: string } {
  const t = signUnsubscribe(kind, id, cfg.secret);
  return { page: `${cfg.baseUrl}/u/${t}`, oneClick: `${cfg.baseUrl}/api/unsubscribe/${t}` };
}

/** RFC 2369 / RFC 8058 headers: one-click HTTPS first, the reply mailbox as a fallback. */
export function listUnsubscribeHeaders(oneClickUrl: string, replyTo: string | null): Record<string, string> {
  const mailto = replyTo && /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(replyTo) ? `, <mailto:${replyTo}?subject=unsubscribe>` : "";
  return { "List-Unsubscribe": `<${oneClickUrl}>${mailto}`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}
