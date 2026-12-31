import "server-only";
/**
 * Automatic campaign reply tracking (machine-to-machine, Make.com).
 *
 *   POST /api/inbound/reply           NRR 06: store one captured reply (original text first)
 *   POST /api/inbound/classification  NRR 04: save the AI classification as a lead
 *   POST /api/inbound/pending         NRR 04: retry list of routed replies still unanalysed
 *
 * PREPARED, NOT ACTIVE. Every endpoint answers 404 unless
 * NRR_INBOUND_REPLIES_ENABLED is exactly "true", and the database functions
 * refuse until the owner stores the secret's hash, enables capture and grants
 * them to the server's key (docs/reply-tracking.md).
 *
 * Authentication (every endpoint):
 *  1. HMAC-SHA256 over "<timestamp>.<raw body>" with NRR_INBOUND_SIGNING_SECRET
 *     (header x-nrr-signature: v1=<hex>, header x-nrr-timestamp: unix seconds).
 *  2. Replay protection: the timestamp must be within 5 minutes.
 *  3. The database functions additionally require NRR_INBOUND_DB_SECRET.
 *
 * Routing can't be steered by a client name or id: the client comes ONLY from
 * the registered mailbox's random route token (in the capture address), the
 * campaign from its random reply reference within that client, the customer
 * from the sender's address within that client.
 *
 * Nothing here replies, sends, schedules, suppresses or changes eligibility.
 * Responses and logs contain no sender address or personal data.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { detailedFromNrr04 } from "@/lib/conversations/nrr04-detail";
import { parseNrr04Response } from "@/lib/integrations/nrr04-response";
import { htmlToText, isAutomatedMessage, minimiseReplyText } from "./minimise";
import { after } from "next/server";
import { alertCapturedReply } from "@/lib/push/reply-alerts";

export const MAX_BODY_BYTES = 256 * 1024;
export const REPLAY_WINDOW_SECONDS = 300;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { code?: string; details?: string; message?: string } | null }> };

export interface InboundDeps {
  env?: Record<string, string | undefined>;
  db?: Db;
  now?: () => number;
  /** Phone alert for a newly captured, routed reply (tests replace it). */
  alert?: (db: Db, dbSecret: string, message: { id: string; key: string }) => Promise<unknown>;
  /** Runs work after the response is sent (tests run it inline). Defaults to Next's after(). */
  defer?: (task: () => Promise<unknown>) => void;
}

/** After the response: an alert can never delay, fail or lose a captured reply. */
function runAfter(deps: InboundDeps, task: () => Promise<unknown>) {
  const safe = () => task().catch(() => undefined);
  if (deps.defer) return deps.defer(safe);
  try { after(safe); } catch { void safe(); }
}

type Outcome = "disabled" | "not_configured" | "too_large" | "unauthenticated" | "bad_request" | "ignored" | "captured" | "duplicate" | "repaired"
  | "mailbox_paused" | "saved" | "ok" | "unknown_message" | "not_routed" | "dismissed" | "text_deleted" | "invalid_classification"
  | "refused_by_database" | "contains_contact_details" | "error";

const NO_STORE = { "cache-control": "no-store" };
const reply = (status: number, outcome: Outcome, extra: Record<string, unknown> = {}) =>
  Response.json({ ok: status < 300, status: outcome, ...extra }, { status, headers: NO_STORE });

export function inboundEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NRR_INBOUND_REPLIES_ENABLED === "true";
}

export function signInbound(secret: string, timestamp: string, rawBody: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

export function verifyInboundSignature(secret: string, timestamp: string | null, signature: string | null, rawBody: string, nowMs: number): boolean {
  if (!timestamp || !signature || !/^\d{9,11}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > REPLAY_WINDOW_SECONDS) return false;
  const expected = Buffer.from(signInbound(secret, timestamp, rawBody));
  const given = Buffer.from(signature.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The Message-ID as it is compared: trimmed, lower-cased, without the angle
 * brackets some mail modules keep and others strip ("<a@b>" and "a@b" are the
 * same message), so a retry through a different Make module still deduplicates.
 */
/** Graph ids must look like Graph ids (base64url-ish, no spaces or markup). */
const GRAPH_ID = /^[A-Za-z0-9+/=_-]{8,300}$/;

export { isPlaceholderText } from "@/lib/conversations/placeholder";
import { isPlaceholderText } from "@/lib/conversations/placeholder";

/**
 * The email's text: the plain-text body, or the HTML body as text, whichever is a
 * real body. Null when neither is (the message is then stored as "text unavailable").
 */
export function emailBodyText(body: Record<string, unknown>): string | null {
  const text = typeof body.text === "string" && body.text.length <= 200_000 ? body.text : null;
  if (text !== null && !isPlaceholderText(text)) return text;
  const html = typeof body.html === "string" && body.html.length <= 200_000 ? body.html : null;
  if (html !== null && !isPlaceholderText(html)) {
    const converted = htmlToText(html);
    if (!isPlaceholderText(converted)) return converted;
  }
  return null;
}

/**
 * Microsoft 365 ids for a captured email. NRR 06 sends them as HTTP request
 * headers X-NRR-Microsoft-Message-Id and X-NRR-Microsoft-Conversation-Id
 * (covered by the signature only through the body, so the body copies win
 * when both are present); older payloads may carry provider_message_id /
 * provider_conversation_id fields, or the same names in body.headers.
 */
export function microsoftIds(reqHeaders: Headers, body: Record<string, unknown>): { messageId: string | null; conversationId: string | null } {
  const emailHeaders = normaliseHeaders(body.headers);
  const pick = (...vals: unknown[]) => {
    for (const v of vals) { const t = typeof v === "string" ? v.trim() : ""; if (t && !isPlaceholderText(t) && GRAPH_ID.test(t)) return t; }
    return null;
  };
  return {
    messageId: pick(body.provider_message_id, body.microsoft_message_id, reqHeaders.get("x-nrr-microsoft-message-id"), emailHeaders["x-nrr-microsoft-message-id"]),
    conversationId: pick(body.provider_conversation_id, body.microsoft_conversation_id, reqHeaders.get("x-nrr-microsoft-conversation-id"), emailHeaders["x-nrr-microsoft-conversation-id"]),
  };
}

export function normaliseMessageId(messageId: string): string {
  return messageId.trim().replace(/^<\s*/, "").replace(/\s*>$/, "").trim().toLowerCase();
}

export function messageKey(provider: string, messageId: string): string {
  return createHash("sha256").update(`${provider}\n${normaliseMessageId(messageId)}`).digest("hex");
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Message headers as a lower-cased name -> value map (repeated headers joined
 * by newlines). Accepts an object ({"References": "..."}) or the list Microsoft
 * Graph returns as internetMessageHeaders ([{ "name": "...", "value": "..." }]).
 */
export function normaliseHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (name: unknown, value: unknown) => {
    if (typeof name !== "string" || typeof value !== "string" || name.length > 100 || value.length > 5000) return;
    const k = name.trim().toLowerCase();
    if (Object.keys(out).length >= 200 && !(k in out)) return;
    out[k] = k in out ? `${out[k]}\n${value}`.slice(0, 20_000) : value;
  };
  if (Array.isArray(raw)) for (const h of raw.slice(0, 500)) { if (h && typeof h === "object") add((h as Record<string, unknown>).name, (h as Record<string, unknown>).value); }
  else if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 500)) add(k, v);
  return out;
}

/**
 * Headers that can carry the SMTP envelope recipient of a forwarded/redirected
 * copy (where the "+token" address survives when To/Cc still show the client's
 * own reply address). Microsoft 365 and Gmail use different ones.
 */
const ENVELOPE_HEADERS = [
  "delivered-to", "x-original-to", "x-forwarded-to", "envelope-to", "x-envelope-to", "x-rcpt-to", "resent-to",
  "x-ms-exchange-organization-originalenveloperecipients", "x-ms-exchange-organization-originalrecipient", "received",
];

/**
 * The mailbox route token: given explicitly, or found as the "+token" part of
 * the capture address (NRR_REPLY_CAPTURE_ADDRESS, e.g. replies@capture.example)
 * among the recipients of the forwarded copy, or in its envelope headers.
 */
export function routeTokenFrom(body: Record<string, unknown>, env: Record<string, string | undefined>, headers: Record<string, string> = normaliseHeaders(body.headers)): string | null {
  const explicit = str(body.route_token, 64)?.trim().toLowerCase();
  if (explicit && /^[0-9a-f]{32}$/.test(explicit)) return explicit;
  const capture = env.NRR_REPLY_CAPTURE_ADDRESS?.trim().toLowerCase() ?? "";
  const at = capture.indexOf("@");
  if (at < 1) return null;
  const local = capture.slice(0, at).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const domain = capture.slice(at + 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // "+<token>" (forwarding address) or "+<token>-nrr-<ref>" (a campaign's Reply-To when the client's mailbox is the capture inbox).
  const re = new RegExp(`(?:^|[<\\s,;":])${local}\\+([0-9a-f]{32})(?:-nrr-[0-9a-f]{12})?@${domain}(?:$|[>\\s,;"])`, "i");
  const candidates = [
    ...(Array.isArray(body.recipients) ? body.recipients.slice(0, 50) : []),
    ...ENVELOPE_HEADERS.flatMap((h) => (headers[h] ? headers[h].split("\n").slice(0, 20) : [])),
  ];
  for (const r of candidates) {
    const m = typeof r === "string" && r.length <= 5000 ? re.exec(` ${r} `) : null;
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/** Email addresses from the forwarded copy's To/Cc/Delivered-To values ("Name <a@b>", lists), lower-cased. */
export function recipientAddresses(body: Record<string, unknown>): string[] {
  if (!Array.isArray(body.recipients)) return [];
  const out = new Set<string>();
  for (const r of body.recipients.slice(0, 50)) {
    if (typeof r !== "string" || r.length > 2000) continue;
    for (const m of r.matchAll(/[^\s<>(),;:"[\]]+@[^\s<>(),;:"[\]]+\.[^\s<>(),;:"[\]]+/g)) {
      if (m[0].length <= 254) out.add(m[0].toLowerCase());
      if (out.size >= 50) return [...out];
    }
  }
  return [...out];
}

/** The campaign reply reference (NRR-<12 hex>), given explicitly or found in the subject, references or quoted original. */
export function campaignRefFrom(body: Record<string, unknown>, sources: string[]): string | null {
  const explicit = str(body.campaign_ref, 40)?.trim().toLowerCase().replace(/^nrr-/, "");
  if (explicit && /^[0-9a-f]{12}$/.test(explicit)) return explicit;
  for (const s of sources) {
    const m = /\bNRR-([0-9a-f]{12})\b/i.exec(s);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/** NRR 04's request body (unchanged contract) from the database's analysis input. */
function nrr04Input(a: unknown): Record<string, unknown> | null {
  if (!a || typeof a !== "object") return null;
  const o = a as Record<string, unknown>;
  return {
    business_name: o.business_name, campaign_name: o.campaign_name, reply_text: o.reply_text,
    ...(typeof o.target_segment === "string" && o.target_segment ? { target_segment: o.target_segment } : {}),
    test_mode: true,
  };
}

type Authed = { body: Record<string, unknown>; env: Record<string, string | undefined>; db: Db; dbSecret: string };

/** Shared gate: enabled, configured, size-limited, signed, fresh, JSON object. */
async function authenticate(req: Request, deps: InboundDeps): Promise<Authed | Response> {
  const env = deps.env ?? process.env;
  if (!inboundEnabled(env)) return reply(404, "disabled");
  const signingSecret = env.NRR_INBOUND_SIGNING_SECRET ?? "";
  const dbSecret = env.NRR_INBOUND_DB_SECRET ?? "";
  // The signing secret is shared with Make.com; the database secret must stay on
  // the server only, so the two must differ (otherwise holding Make's copy would
  // allow calling the database functions directly, skipping these checks).
  if (signingSecret.length < 32 || dbSecret.length < 32 || signingSecret === dbSecret || (!deps.db && (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY))) return reply(503, "not_configured");

  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return reply(413, "too_large");
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return reply(413, "too_large");

  const now = deps.now?.() ?? Date.now();
  if (!verifyInboundSignature(signingSecret, req.headers.get("x-nrr-timestamp"), req.headers.get("x-nrr-signature"), raw, now)) {
    return reply(401, "unauthenticated");
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reply(400, "bad_request");
    body = parsed as Record<string, unknown>;
  } catch {
    return reply(400, "bad_request");
  }
  const db = deps.db ?? (createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as Db);
  return { body, env, db, dbSecret };
}

function dbRefusal(scope: string, error: { code?: string; details?: string }): Response {
  // Codes only: never the message, sender or text.
  console.warn(`[inbound] ${scope} refused`, { code: error.code ?? "unknown" });
  if (error.code === "42501") return reply(503, "refused_by_database");
  if (error.code === "23514") return reply(422, "contains_contact_details");
  if (error.code === "22023") return reply(scope === "classification" ? 422 : 400, scope === "classification" ? "invalid_classification" : "bad_request");
  if (error.code === "P0002") return reply(404, "unknown_message");
  if (error.code === "P0001") {
    const d = error.details ?? "";
    return reply(409, d === "dismissed" ? "dismissed" : d === "purged" ? "text_deleted" : "not_routed");
  }
  return reply(500, "error");
}

/* --------------------------------------------------------- NRR 06: capture */

export async function handleInboundReply(req: Request, deps: InboundDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const { body, env, db, dbSecret } = a;
  const provider = str(body.provider, 40)?.toLowerCase() ?? "";
  const messageId = normaliseMessageId(str(body.message_id, 998) ?? "");
  const receivedMs = typeof body.received_at === "string" ? Date.parse(body.received_at) : NaN;
  // "Name <alex@example.com>" -> "alex@example.com" (only the address is used, and only for matching).
  const fromRaw = str(body.from, 320)?.trim().toLowerCase() ?? "";
  const from = recipientAddresses({ recipients: [fromRaw] })[0] ?? fromRaw;
  const subject = str(body.subject, 998) ?? "";
  // A missing or placeholder body is stored as "text unavailable" (never analysed), not refused:
  // the email really arrived and a person should see it. The same email sent again with its text repairs it.
  const fullText = emailBodyText(body);
  const headers = normaliseHeaders(body.headers);
  if (!/^[a-z0-9_-]{1,40}$/.test(provider) || !messageId || isPlaceholderText(messageId) || !Number.isFinite(receivedMs)) return reply(400, "bad_request");

  if (isAutomatedMessage({ subject, from, headers })) return reply(202, "ignored", { reason: "automated" });
  // The campaign reference is usually in the quoted original, so it is read before minimisation.
  const references = [headers["references"], headers["in-reply-to"]].filter((v): v is string => typeof v === "string").join(" ").slice(0, 5000);
  // Sources, most reliable first: a plus-addressed Reply-To (replies+nrr-<ref>@client...), the subject, threading headers, the quoted original.
  const recipientsText = recipientAddresses(body).join(" ");
  const campaignRef = campaignRefFrom(body, [recipientsText, subject, references, (fullText ?? "").slice(0, 50_000)]);
  const routeToken = routeTokenFrom(body, env, headers);
  // The watched mailbox is also an ordinary business inbox: mail that wasn't sent
  // to a client's forwarding address (no route token anywhere) is not a campaign
  // reply, so it is never stored or analysed. Nothing is written for it.
  if (!routeToken) return reply(202, "ignored", { reason: "not_a_tracked_reply" });
  // No real body at all (missing, or a placeholder such as "undefined"): stored as "text unavailable" for a person.
  // A real body with no new words (only the quoted original) is still ignored, as before.
  const bodyUnavailable = fullText === null;
  const m = bodyUnavailable ? { text: "", redactions: 0 } : minimiseReplyText(fullText);
  if (!bodyUnavailable && (!m.text || isPlaceholderText(m.text))) return reply(202, "ignored", { reason: "empty" });

  const { data, error } = await db.rpc("nrr_capture_inbound_reply", {
    p_secret: dbSecret,
    p_message: {
      message_key: messageKey(provider, messageId), provider, received_at: new Date(receivedMs).toISOString(),
      sender_email: from, subject: subject.slice(0, 300), excerpt: bodyUnavailable ? "" : m.text, redactions: m.redactions,
      ...(bodyUnavailable ? { body_status: "unavailable" } : {}),
      ...(routeToken ? { route_token: routeToken } : {}),
      recipients: recipientAddresses(body),
      ...(campaignRef ? { campaign_ref: campaignRef } : {}),
    },
  });
  if (error) return dbRefusal("capture", error);
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.status === "mailbox_paused") return reply(202, "mailbox_paused");
  const status = d.status === "duplicate" ? "duplicate" : d.status === "repaired" ? "repaired" : "captured";
  // Microsoft 365 ids: needed to thread a later one-to-one reply to this exact message. Each id only fills a
  // blank, so they are sent for duplicates and repairs too (an earlier attempt may have lacked them).
  const ids = microsoftIds(req.headers, body);
  const internetId = typeof body.internet_message_id === "string" && !isPlaceholderText(body.internet_message_id) ? body.internet_message_id.trim().slice(0, 300)
    : (str(body.message_id, 300)?.trim() || null);
  let providerIdsRecorded: boolean | null = null;
  if ((ids.messageId || internetId || ids.conversationId) && typeof d.id === "string" && typeof d.message_key === "string") {
    const { error: pe } = await db.rpc("nrr_inbound_set_provider_ids", { p_secret: dbSecret, p_message_id: d.id, p_message_key: d.message_key, p_provider_message_id: ids.messageId,
      p_internet_message_id: internetId, p_provider_conversation_id: ids.conversationId });
    providerIdsRecorded = !pe;
    if (pe) console.warn("[inbound] provider ids not recorded", { code: pe.code ?? "unknown" });
  }
  console.info("[inbound] message processed", { status, routed: d.client_matched === true || d.needs_analysis === true });
  // A genuine campaign reply that has just entered the dashboard: alert the owner's phone (once; never for duplicates or unrouted mail).
  if (status === "captured" && d.client_matched === true && typeof d.id === "string" && typeof d.message_key === "string") {
    const message = { id: d.id, key: d.message_key };
    runAfter(deps, () => (deps.alert ?? ((db2, s2, m2) => alertCapturedReply(db2, s2, m2, { env })))(db, dbSecret, message));
  }
  const input = d.needs_analysis === true ? nrr04Input(d.analysis_input) : null;
  return reply(200, status, {
    id: d.id ?? null,
    ...(typeof d.capture_warning === "string" ? { capture_warning: d.capture_warning } : {}),
    ...(providerIdsRecorded !== null ? { provider_ids_recorded: providerIdsRecorded } : {}),
    ...(typeof d.message_key === "string" ? { message_key: d.message_key } : {}),
    ...("needs_analysis" in d ? { needs_analysis: d.needs_analysis === true } : {}),
    ...(input ? { analysis_input: input } : {}),
    ...(status === "captured" && "client_matched" in d ? {
      routing: { client_matched: d.client_matched === true, campaign_match: d.campaign_match ?? "none", customer_match: d.customer_match ?? "none", warning: d.routing_warning ?? null },
    } : {}),
  });
}

/* -------------------------------------------- NRR 04: save a classification */

export async function handleInboundClassification(req: Request, deps: InboundDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const { body, db, dbSecret } = a;
  const id = str(body.inbound_message_id, 36);
  const key = str(body.message_key, 64)?.toLowerCase() ?? "";
  if (!id || !UUID.test(id) || !/^[0-9a-f]{64}$/.test(key) || !body.analysis || typeof body.analysis !== "object") return reply(400, "bad_request");
  // Same validation as the dashboard's NRR 04 call: category normalised, requires_human/stop_followups must be true.
  const parsed = parseNrr04Response(JSON.stringify(body.analysis));
  if (!parsed.ok) return reply(422, "invalid_classification", { reason: parsed.code, ...("missing" in parsed && parsed.missing ? { missing: parsed.missing } : {}) });
  const an = parsed.value.analysis;
  const { data, error } = await db.rpc("nrr_record_inbound_classification", {
    p_secret: dbSecret, p_message_id: id.toLowerCase(), p_message_key: key,
    p_analysis: { category: an.category, summary: an.summary, recommended_action: an.recommended_action, requires_human: true, stop_followups: true, warnings: an.warnings },
  });
  if (error) return dbRefusal("classification", error);
  const d = (data ?? {}) as Record<string, unknown>;
  const status = d.status === "duplicate" ? "duplicate" : "saved";
  // The detailed class (14) from NRR 04's structured field or bracketed tag. The database applies the
  // deterministic opt-out/emergency rules first and never overrides a person's decision. Best effort:
  // the lead is already saved with its broad category, so a failure here loses nothing.
  let detailed: string | null = null;
  if (status === "saved" && typeof d.reply_id === "string") {
    const det = detailedFromNrr04({ summary: an.summary, classification: (body.analysis as Record<string, unknown>).classification,
      detailed_classification: (body.analysis as Record<string, unknown>).detailed_classification });
    if (det.classification) {
      const { data: dc, error: de } = await db.rpc("nrr_inbound_set_detailed_classification", { p_secret: dbSecret, p_reply_id: d.reply_id, p_classification: det.classification, p_source: det.source });
      if (!de) detailed = (dc as { classification?: string } | null)?.classification ?? null;
    }
  }
  console.info("[inbound] classification processed", { status });
  return reply(200, status, {
    reply_id: d.reply_id ?? null,
    ...(status === "saved" ? {
      category: d.category, contact_linked: d.contact_linked === true, campaign_linked: d.campaign_linked === true, suppression_review: d.suppression_review === true,
      ...(detailed ? { classification: detailed } : {}),
    } : {}),
  });
}

/* --------------------------------------------- NRR 04: retry after failures */

export async function handleInboundPending(req: Request, deps: InboundDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const { body, db, dbSecret } = a;
  const limit = body.limit === undefined ? 20 : Number(body.limit);
  const minAge = body.min_age_seconds === undefined ? 300 : Number(body.min_age_seconds);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(minAge) || minAge < 0 || minAge > 86_400) return reply(400, "bad_request");
  const { data, error } = await db.rpc("nrr_inbound_awaiting_analysis", { p_secret: dbSecret, p_limit: limit, p_min_age_seconds: minAge });
  if (error) return dbRefusal("pending", error);
  const messages = (Array.isArray(data) ? data : []).map((x: Record<string, unknown>) => ({
    inbound_message_id: x.id, message_key: x.message_key, received_at: x.received_at, analysis_input: nrr04Input(x.analysis_input),
  })).filter((x) => x.analysis_input);
  return reply(200, "ok", { messages });
}
