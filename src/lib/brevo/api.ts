import "server-only";
/**
 * Minimal Brevo API client (server only), used for live campaign delivery:
 *   - read: verified senders, a campaign (status, sender, Reply-To, lists,
 *     statistics) and a contact list's size, to check a draft before it is
 *     approved or sent;
 *   - write: ONE call, sendNow, made only by the send handler after the owner's
 *     final approval and an atomic database claim.
 * BREVO_API_KEY is read here only and never logged, returned or sent anywhere
 * but api.brevo.com. Nothing here retries a send.
 */

import { stagingAllowsBrevo, stagingBlocksAlways } from "@/lib/environment";

export const BREVO_API_BASE = "https://api.brevo.com/v3";
export const BREVO_TIMEOUT_MS = 20_000;

export type BrevoErrorCode = "not_configured" | "unauthorised" | "not_found" | "rejected" | "rate_limited" | "unavailable" | "timeout" | "invalid_response";
export type BrevoResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; code: BrevoErrorCode; status: number | null; message: string };

export interface BrevoOptions { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; timeoutMs?: number }

export function brevoApiKey(env: Record<string, string | undefined> = process.env): string | null {
  if (!stagingAllowsBrevo(env)) return null; // staging: Brevo only with internal test recipients listed
  const k = env.BREVO_API_KEY?.trim();
  return k && k.length >= 20 ? k : null;
}

/** Brevo's own error text, shortened and stripped of anything that looks like an email address or key. */
function safeMessage(body: unknown, fallback: string): string {
  const raw = body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string" ? (body as { message: string }).message : "";
  const clean = raw.replace(/[^\s@]+@[^\s@]+/g, "[address]").replace(/xkeysib-[A-Za-z0-9-]+/g, "[key]").replace(/\s+/g, " ").trim().slice(0, 300);
  return clean || fallback;
}

async function call<T>(method: "GET" | "POST", path: string, opts: BrevoOptions, parse: (json: unknown) => T | null): Promise<BrevoResult<T>> {
  const key = brevoApiKey(opts.env);
  if (!key) return { ok: false, code: "not_configured", status: null, message: "BREVO_API_KEY isn't configured on the server." };
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${BREVO_API_BASE}${path}`, {
      method,
      headers: { "api-key": key, accept: "application/json", ...(method === "POST" ? { "content-type": "application/json" } : {}) },
      signal: AbortSignal.timeout(opts.timeoutMs ?? BREVO_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, code: timeout ? "timeout" : "unavailable", status: null, message: timeout ? "Brevo didn't answer in time." : "Brevo couldn't be reached." };
  }
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (res.status >= 200 && res.status < 300) {
    const data = parse(json);
    return data === null ? { ok: false, code: "invalid_response", status: res.status, message: "Brevo's answer couldn't be read." } : { ok: true, status: res.status, data };
  }
  const code: BrevoErrorCode = res.status === 401 || res.status === 403 ? "unauthorised" : res.status === 404 ? "not_found"
    : res.status === 429 ? "rate_limited" : res.status >= 500 ? "unavailable" : "rejected";
  return { ok: false, code, status: res.status, message: safeMessage(json, `Brevo answered HTTP ${res.status}.`) };
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export interface BrevoSender { id: number | null; name: string; email: string; active: boolean }

export function listSenders(opts: BrevoOptions = {}): Promise<BrevoResult<BrevoSender[]>> {
  return call("GET", "/senders", opts, (j) => {
    const list = obj(j)?.senders;
    if (!Array.isArray(list)) return null;
    return list.flatMap((s) => {
      const o = obj(s);
      const email = str(o?.email)?.trim().toLowerCase();
      return o && email ? [{ id: num(o.id), name: str(o.name) ?? "", email, active: o.active === true }] : [];
    });
  });
}

export const BREVO_STATUSES = ["draft", "queued", "in_process", "scheduled", "sent", "suspended", "archive"] as const;
export type BrevoCampaignStatus = (typeof BREVO_STATUSES)[number];

export interface BrevoStats {
  sent: number | null; delivered: number | null; uniqueViews: number | null; uniqueClicks: number | null; hardBounces: number | null;
  softBounces: number | null; unsubscriptions: number | null; complaints: number | null;
}

export interface BrevoCampaign {
  id: string; name: string; subject: string; status: BrevoCampaignStatus;
  senderEmail: string | null; senderName: string | null; replyTo: string | null;
  listIds: number[]; exclusionListIds: number[]; sentDate: string | null; scheduledAt: string | null; stats: BrevoStats | null;
  /** Does the draft's HTML carry Brevo's unsubscribe tag? null = Brevo returned no HTML to check. */
  hasUnsubscribeTag?: boolean | null;
}

/** Brevo's campaign unsubscribe placeholders (new and legacy template syntax). */
export const BREVO_UNSUBSCRIBE_TAG = /\{\{\s*unsubscribe\s*\}\}|\[UNSUBSCRIBE\]/i;

export function parseBrevoCampaign(j: unknown): BrevoCampaign | null {
  const o = obj(j);
  if (!o) return null;
  const id = num(o.id);
  const status = str(o.status)?.toLowerCase();
  if (id === null || !status || !(BREVO_STATUSES as readonly string[]).includes(status)) return null;
  const sender = obj(o.sender);
  const rec = obj(o.recipients);
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(num).filter((n): n is number => n !== null) : []);
  const g = obj(obj(o.statistics)?.globalStats);
  const n = (k: string) => (g ? num(g[k]) : null);
  return {
    id: String(id), name: str(o.name) ?? "", subject: str(o.subject) ?? "", status: status as BrevoCampaignStatus,
    senderEmail: str(sender?.email)?.trim().toLowerCase() ?? null, senderName: str(sender?.name), replyTo: str(o.replyTo)?.trim().toLowerCase() ?? null,
    listIds: ids(rec?.lists), exclusionListIds: ids(rec?.exclusionLists), sentDate: str(o.sentDate), scheduledAt: str(o.scheduledAt),
    hasUnsubscribeTag: typeof o.htmlContent === "string" ? BREVO_UNSUBSCRIBE_TAG.test(o.htmlContent) : null,
    stats: g ? { sent: n("sent"), delivered: n("delivered"), uniqueViews: n("uniqueViews"), uniqueClicks: n("uniqueClicks"), hardBounces: n("hardBounces"),
      softBounces: n("softBounces"), unsubscriptions: n("unsubscriptions"), complaints: n("complaints") } : null,
  };
}

export function getCampaign(campaignId: string, opts: BrevoOptions = {}): Promise<BrevoResult<BrevoCampaign>> {
  if (!/^\d{1,12}$/.test(campaignId)) return Promise.resolve({ ok: false, code: "rejected", status: null, message: "Invalid Brevo campaign id." });
  return call("GET", `/emailCampaigns/${campaignId}?statistics=globalStats`, opts, parseBrevoCampaign);
}

export interface BrevoList { id: number; name: string; totalSubscribers: number | null; totalBlacklisted: number | null }

export function getList(listId: number, opts: BrevoOptions = {}): Promise<BrevoResult<BrevoList>> {
  if (!Number.isSafeInteger(listId) || listId <= 0) return Promise.resolve({ ok: false, code: "rejected", status: null, message: "Invalid Brevo list id." });
  return call("GET", `/contacts/lists/${listId}`, opts, (j) => {
    const o = obj(j);
    const id = num(o?.id);
    return o && id !== null ? { id, name: str(o.name) ?? "", totalSubscribers: num(o.totalSubscribers), totalBlacklisted: num(o.totalBlacklisted) } : null;
  });
}

/**
 * Every contact on a list, as Brevo would send to it: lower-cased emails, with
 * blacklisted contacts marked (Brevo never emails them). Paged; refuses lists
 * larger than maxContacts rather than checking only part of them.
 */
export async function listContactEmails(listId: number, opts: BrevoOptions = {}, maxContacts = 50_000): Promise<BrevoResult<{ email: string; blacklisted: boolean }[]>> {
  if (!Number.isSafeInteger(listId) || listId <= 0) return { ok: false, code: "rejected", status: null, message: "Invalid Brevo list id." };
  const out: { email: string; blacklisted: boolean }[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await call("GET", `/contacts/lists/${listId}/contacts?limit=500&offset=${offset}`, opts, (j) => {
      const o = obj(j);
      if (!o || !Array.isArray(o.contacts)) return null;
      return {
        count: num(o.count),
        contacts: o.contacts.flatMap((c) => {
          const x = obj(c);
          const email = str(x?.email)?.trim().toLowerCase();
          return x && email ? [{ email, blacklisted: x.emailBlacklisted === true }] : [];
        }),
      };
    });
    if (!page.ok) return page;
    out.push(...page.data.contacts);
    if (out.length > maxContacts) return { ok: false, code: "rejected", status: null, message: `The Brevo list has more than ${maxContacts} contacts; it can't be checked in full.` };
    if (page.data.contacts.length < 500 || (page.data.count !== null && out.length >= page.data.count)) break;
  }
  return { ok: true, status: 200, data: out };
}

/** THE send. Brevo answers 204 when it has accepted the campaign for sending. */
export function sendCampaignNow(campaignId: string, opts: BrevoOptions = {}): Promise<BrevoResult<true>> {
  if (!/^\d{1,12}$/.test(campaignId)) return Promise.resolve({ ok: false, code: "rejected", status: null, message: "Invalid Brevo campaign id." });
  if (stagingBlocksAlways(opts.env)) return Promise.resolve({ ok: false, code: "not_configured", status: null, message: "Staging: bulk Brevo sends are never made from staging." });
  return call("POST", `/emailCampaigns/${campaignId}/sendNow`, opts, () => true);
}

// --- Existing marketing opt-outs held in Brevo (read only) ---------------------

/**
 * Has this address unsubscribed from Nexai's Brevo marketing (contact
 * "emailBlacklisted")? Brevo's marketing blocklist is account-wide, so it is
 * honoured for every client. 404 = not a Brevo contact = no Brevo opt-out.
 */
export async function getMarketingOptOut(email: string, opts: BrevoOptions = {}): Promise<BrevoResult<{ found: boolean; blacklisted: boolean }>> {
  const r = await call("GET", `/contacts/${encodeURIComponent(email.trim().toLowerCase())}`, opts, (j) => {
    const o = obj(j);
    return o && typeof o.emailBlacklisted === "boolean" ? { found: true, blacklisted: o.emailBlacklisted } : null;
  });
  if (!r.ok && r.code === "not_found") return { ok: true, status: 404, data: { found: false, blacklisted: false } };
  return r;
}

/**
 * Addresses on Brevo's transactional blocklist (unsubscribed from, bounced or
 * complained about transactional email). Paged; refuses to answer if the list
 * is larger than maxContacts, so a partial list is never treated as complete.
 */
export async function listTransactionalBlocked(opts: BrevoOptions = {}, maxContacts = 20_000): Promise<BrevoResult<Set<string>>> {
  const out = new Set<string>();
  for (let offset = 0; ; offset += 100) {
    const page = await call("GET", `/smtp/blockedContacts?limit=100&offset=${offset}`, opts, (j) => {
      const o = obj(j);
      if (!o || !Array.isArray(o.contacts)) return null;
      return { count: num(o.count), emails: o.contacts.flatMap((c) => { const e = str(obj(c)?.email)?.trim().toLowerCase(); return e ? [e] : []; }) };
    });
    if (!page.ok) return page;
    for (const e of page.data.emails) out.add(e);
    if (out.size > maxContacts) return { ok: false, code: "rejected", status: null, message: `Brevo's transactional blocklist has more than ${maxContacts} entries; it can't be checked in full.` };
    if (page.data.emails.length < 100 || (page.data.count !== null && offset + 100 >= page.data.count)) break;
  }
  return { ok: true, status: 200, data: out };
}
