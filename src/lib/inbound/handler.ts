import "server-only";
/**
 * POST /api/inbound/reply: automatic capture of a customer's reply email.
 *
 * PREPARED, NOT ACTIVE. It answers 404 unless NRR_INBOUND_REPLIES_ENABLED is
 * exactly "true", and the database function it calls also refuses until the
 * owner stores its secret and enables capture (nrr_private.inbound_reply_config).
 *
 * When active, for each message posted by the mailbox integration:
 *  1. Authentication: HMAC-SHA256 over "<timestamp>.<raw body>" with
 *     NRR_INBOUND_SIGNING_SECRET (header x-nrr-signature: v1=<hex>).
 *  2. Replay protection: x-nrr-timestamp must be within 5 minutes, and the
 *     message's provider + Message-ID is an idempotency key (a repeat is a no-op).
 *  3. Auto-replies, bounces and delivery reports are ignored (nothing stored).
 *  4. Minimisation: only the customer's new words are kept; quoted history,
 *     signatures, email addresses, phone numbers and postcodes are removed.
 *  5. The database matches client, campaign and customer conservatively and
 *     stores the message for a person to review. The sender's address is used
 *     for matching and never stored (only a hash). Text is purged after the
 *     retention period.
 *
 * It never analyses, replies, notifies, changes eligibility or contacts anyone.
 * A person analyses each captured reply with NRR 04 from Replies & Leads.
 * Responses and logs contain no personal data.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { htmlToText, isAutomatedMessage, minimiseReplyText } from "./minimise";

export const MAX_BODY_BYTES = 256 * 1024;
export const REPLAY_WINDOW_SECONDS = 300;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { code?: string } | null }> };

export interface InboundDeps {
  env?: Record<string, string | undefined>;
  db?: Db;
  now?: () => number;
}

type Outcome = "disabled" | "not_configured" | "too_large" | "unauthenticated" | "bad_request" | "ignored" | "captured" | "duplicate"
  | "refused_by_database" | "contains_contact_details" | "error";

const reply = (status: number, outcome: Outcome, extra: Record<string, unknown> = {}) =>
  Response.json({ ok: status < 300, status: outcome, ...extra }, { status, headers: { "cache-control": "no-store" } });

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

export function messageKey(provider: string, messageId: string): string {
  return createHash("sha256").update(`${provider}\n${messageId.trim().toLowerCase()}`).digest("hex");
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);

export async function handleInboundReply(req: Request, deps: InboundDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!inboundEnabled(env)) return reply(404, "disabled");
  const signingSecret = env.NRR_INBOUND_SIGNING_SECRET ?? "";
  const dbSecret = env.NRR_INBOUND_DB_SECRET ?? "";
  if (signingSecret.length < 32 || dbSecret.length < 32 || (!deps.db && (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY))) return reply(503, "not_configured");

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
  const provider = str(body.provider, 40)?.toLowerCase() ?? "";
  const messageId = str(body.message_id, 998)?.trim() ?? "";
  const receivedMs = typeof body.received_at === "string" ? Date.parse(body.received_at) : NaN;
  const from = str(body.from, 320)?.trim().toLowerCase() ?? "";
  const subject = str(body.subject, 998) ?? "";
  const text = str(body.text, 200_000) ?? (str(body.html, 200_000) ? htmlToText(body.html as string) : null);
  const headers = body.headers && typeof body.headers === "object" && !Array.isArray(body.headers) ? (body.headers as Record<string, string>) : {};
  const reference = str(body.campaign_reference, 64);
  if (!/^[a-z0-9_-]{1,40}$/.test(provider) || !messageId || !Number.isFinite(receivedMs) || text === null) return reply(400, "bad_request");

  if (isAutomatedMessage({ subject, from, headers })) return reply(202, "ignored", { reason: "automated" });
  const m = minimiseReplyText(text);
  if (!m.text) return reply(202, "ignored", { reason: "empty" });

  const db = deps.db ?? (createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as Db);
  const { data, error } = await db.rpc("nrr_capture_inbound_reply", {
    p_secret: dbSecret,
    p_message: {
      message_key: messageKey(provider, messageId), provider, received_at: new Date(receivedMs).toISOString(),
      sender_email: from, subject: subject.slice(0, 300), excerpt: m.text, redactions: m.redactions,
      ...(reference ? { campaign_reference: reference } : {}),
    },
  });
  if (error) {
    // Codes only: never the message, sender or text.
    console.warn("[inbound] capture refused", { code: error.code ?? "unknown" });
    if (error.code === "42501") return reply(503, "refused_by_database");
    if (error.code === "23514") return reply(422, "contains_contact_details");
    if (error.code === "22023") return reply(400, "bad_request");
    return reply(500, "error");
  }
  const status = (data as { status?: string } | null)?.status === "duplicate" ? "duplicate" : "captured";
  console.info("[inbound] message processed", { status });
  return reply(200, status, { id: (data as { id?: string } | null)?.id ?? null });
}
