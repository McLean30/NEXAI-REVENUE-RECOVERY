import "server-only";
/**
 * Machine endpoints for the existing Make SMS scenarios (NOT modified here):
 *
 *   POST /api/sms/inbound        NRR 08  incoming SMS replies
 *   POST /api/sms/delivery       NRR 09  delivery status events
 *   POST /api/sms/device-health  NRR 09B gateway heartbeat / availability check
 *
 * PREPARED, NOT ACTIVE. Every endpoint answers 404 unless
 * NRR_SMS_INBOUND_ENABLED is exactly "true"; the database functions refuse
 * until the owner stores the SMS secret hash, enables ingestion and grants
 * them (scripts/db/activate-sms-ingest.sql, not run).
 *
 * Authentication: EITHER an HMAC-SHA256 over "<timestamp>.<raw body>" with
 * NRR_SMS_SIGNING_SECRET (headers x-nrr-signature: v1=<hex>, x-nrr-timestamp,
 * 5-minute replay window) OR the SMS relay key in x-nrr-relay-key
 * (NRR_SMS_RELAY_API_KEY, 43+ characters). Plus NRR_SMS_DB_SECRET for the
 * database. Responses and logs never contain phone numbers or message text.
 *
 * The NRR 08 body is the exact field list of the saved Make HTTP request
 * (see NRR08_FIELDS). Make may authenticate with the HMAC signature or with
 * the dedicated relay key header x-nrr-relay-key (NRR_SMS_RELAY_API_KEY).
 */

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { verifyInboundSignature, REPLAY_WINDOW_SECONDS } from "@/lib/inbound/handler";
import { relayKeyMatches } from "@/lib/inbound/relay";
import { normalisePhone } from "@/lib/contacts/normalise";
import { normaliseDeliveryStatus } from "./delivery";
import { combineOptOut, detectOptOut, detectSafetyEmergency, isPrivateOrAutomated } from "./inbound";

export const SMS_MAX_BODY_BYTES = 64 * 1024;
export { REPLAY_WINDOW_SECONDS };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { code?: string; message?: string } | null }> };

export interface SmsEndpointDeps {
  env?: Record<string, string | undefined>;
  db?: Db;
  now?: () => number;
}

const NO_STORE = { "cache-control": "no-store" };
const reply = (status: number, outcome: string, extra: Record<string, unknown> = {}) =>
  Response.json({ ok: status < 300, status: outcome, ...extra }, { status, headers: NO_STORE });

export function smsIngestEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NRR_SMS_INBOUND_ENABLED === "true";
}

async function authenticate(req: Request, deps: SmsEndpointDeps): Promise<Response | { body: Record<string, unknown>; db: Db; dbSecret: string }> {
  const env = deps.env ?? process.env;
  if (!smsIngestEnabled(env)) return new Response(null, { status: 404, headers: NO_STORE });
  const signing = env.NRR_SMS_SIGNING_SECRET ?? "";
  const relayKey = env.NRR_SMS_RELAY_API_KEY ?? "";
  const dbSecret = env.NRR_SMS_DB_SECRET ?? "";
  if ((signing.length < 32 && relayKey.length < 43) || dbSecret.length < 32) return reply(503, "not_configured");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > SMS_MAX_BODY_BYTES) return reply(413, "too_large");
  const raw = await req.text();
  if (raw.length > SMS_MAX_BODY_BYTES) return reply(413, "too_large");
  // Either an HMAC signature (x-nrr-signature + x-nrr-timestamp) or the dedicated SMS relay key (x-nrr-relay-key).
  const signed = signing.length >= 32 && verifyInboundSignature(signing, req.headers.get("x-nrr-timestamp"), req.headers.get("x-nrr-signature"), raw, (deps.now ?? Date.now)());
  const keyed = !signed && relayKey.length >= 43 && relayKeyMatches(relayKey, req.headers.get("x-nrr-relay-key"));
  if (!signed && !keyed) return reply(401, "unauthenticated");
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return reply(400, "bad_request"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400, "bad_request");
  const db = deps.db ?? (createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } }) as unknown as Db);
  return { body: body as Record<string, unknown>, db, dbSecret };
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
const isoTime = (v: unknown): string | null => {
  const t = typeof v === "string" ? Date.parse(v) : typeof v === "number" ? v * (v < 1e12 ? 1000 : 1) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function dbRefusal(error: { code?: string }) {
  if (error.code === "42501") return reply(503, "refused_by_database");
  if (error.code === "22023") return reply(400, "bad_request");
  return reply(500, "error");
}

/** NRR 09: { event_id, provider_message_id | message_id, status, occurred_at } */
export async function handleSmsDelivery(req: Request, deps: SmsEndpointDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const b = a.body;
  const eventId = str(b.event_id, 200);
  const providerId = str(b.provider_message_id, 200);
  const messageId = str(b.message_id, 40);
  const occurred = isoTime(b.occurred_at);
  if (!eventId || (!providerId && !messageId) || !occurred) return reply(400, "bad_request");
  const status = normaliseDeliveryStatus(b.status);
  const { data, error } = await a.db.rpc("nrr_sms_record_delivery", {
    p_secret: a.dbSecret,
    p_event: { event_key: `textbee:${sha(eventId).slice(0, 48)}`, status, occurred_at: occurred, ...(providerId ? { provider_message_id: providerId } : {}), ...(messageId ? { message_id: messageId } : {}) },
  });
  if (error) return dbRefusal(error);
  return reply(200, String((data as { status?: string })?.status ?? "ok"));
}

/** NRR 09B: { check_id, device_id, observed_at, online, battery_percent, charging, connectivity, signal_bars, sending_available, ... } */
export async function handleSmsDeviceHealth(req: Request, deps: SmsEndpointDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const b = a.body;
  const checkId = str(b.check_id, 200);
  const deviceId = str(b.device_id, 100);
  const observed = isoTime(b.observed_at);
  if (!checkId || !deviceId || !/^[A-Za-z0-9_-]{4,100}$/.test(deviceId) || !observed) return reply(400, "bad_request");
  const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
  const intIn = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
  const connectivity = ["wifi", "mobile", "none"].includes(String(b.connectivity)) ? String(b.connectivity) : "unknown";
  const kind = ["scheduled", "pre_send", "manual"].includes(String(b.check_kind)) ? String(b.check_kind) : "scheduled";
  const { data, error } = await a.db.rpc("nrr_sms_record_device_check", {
    p_secret: a.dbSecret,
    p_check: {
      event_key: `chk:${sha(checkId).slice(0, 48)}`, device_id: deviceId, observed_at: observed, online: bool(b.online),
      battery_percent: intIn(b.battery_percent, 0, 100), charging: bool(b.charging), connectivity, signal_bars: intIn(b.signal_bars, 0, 5),
      sending_available: bool(b.sending_available), pending_messages: intIn(b.pending_messages, 0, 100000), failed_last_hour: intIn(b.failed_last_hour, 0, 100000),
      check_kind: kind,
    },
  });
  if (error) return dbRefusal(error);
  return reply(200, String((data as { status?: string })?.status ?? "ok"));
}

/**
 * NRR 08 "Incoming SMS Replies" — the exact fields of the saved Make HTTP
 * request body. Anything else in the body (e.g. a client or customer id) is
 * ignored: the client is derived ONLY from our own outbound history.
 */
export const NRR08_FIELDS = [
  "event_id", "provider", "device_id", "event_type", "received_at", "message_body", "sender_phone", "source_sms_id", "simulation_mode",
  "opt_out_detected", "opt_out_priority", "opt_out_ambiguous", "source_event_type", "provider_message_id", "source_idempotency_key",
  "webhook_subscription_id",
] as const;

export interface Nrr08Event {
  event_id: string;
  provider: "textbee";
  device_id: string;
  event_type: string;
  received_at: string;
  message_body: string;
  sender_phone: string;
  source_sms_id: string | null;
  simulation_mode: boolean;
  opt_out_detected: boolean | null;
  opt_out_priority: string | null;
  opt_out_ambiguous: boolean | null;
  source_event_type: string | null;
  provider_message_id: string | null;
  source_idempotency_key: string | null;
  webhook_subscription_id: string | null;
}

const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : v === "true" ? true : v === "false" ? false : null);
const opt = (v: unknown, max: number): string | null => (v === null || v === undefined || v === "" ? null : typeof v === "string" || typeof v === "number" ? String(v).slice(0, max) : null);

/** Validate an NRR 08 body. Returns the missing/invalid field names on failure. */
export function parseNrr08(b: Record<string, unknown>): { ok: true; event: Nrr08Event } | { ok: false; invalid: string[] } {
  const invalid: string[] = [];
  const req = (k: (typeof NRR08_FIELDS)[number], max: number) => { const v = opt(b[k], max); if (!v) invalid.push(k); return v ?? ""; };
  const event_id = req("event_id", 200);
  const provider = req("provider", 40).toLowerCase();
  if (provider && provider !== "textbee") invalid.push("provider");
  const device_id = req("device_id", 100);
  if (device_id && !/^[A-Za-z0-9_-]{4,100}$/.test(device_id)) invalid.push("device_id");
  const event_type = req("event_type", 60);
  const received_at = isoTime(b.received_at);
  if (!received_at) invalid.push("received_at");
  const message_body = typeof b.message_body === "string" && b.message_body.trim() && b.message_body.length <= 2000 ? b.message_body : "";
  if (!message_body) invalid.push("message_body");
  const sender_phone = req("sender_phone", 40);
  const simulation_mode = bool(b.simulation_mode);
  if (simulation_mode === null) invalid.push("simulation_mode");
  if (invalid.length) return { ok: false, invalid: [...new Set(invalid)] };
  return {
    ok: true,
    event: {
      event_id, provider: "textbee", device_id, event_type, received_at: received_at!, message_body, sender_phone,
      source_sms_id: opt(b.source_sms_id, 200), simulation_mode: simulation_mode!, opt_out_detected: bool(b.opt_out_detected),
      opt_out_priority: opt(b.opt_out_priority, 40), opt_out_ambiguous: bool(b.opt_out_ambiguous), source_event_type: opt(b.source_event_type, 60),
      provider_message_id: opt(b.provider_message_id, 200), source_idempotency_key: opt(b.source_idempotency_key, 300),
      webhook_subscription_id: opt(b.webhook_subscription_id, 200),
    },
  };
}

/** Deduplication key: Make's idempotency key, else the provider's SMS id, else the event id (per device). */
export function nrr08MessageKey(e: Nrr08Event): string {
  const id = e.source_idempotency_key ? `idem:${e.source_idempotency_key}` : e.source_sms_id ? `sms:${e.source_sms_id}` : `evt:${e.event_id}`;
  return sha(`textbee\n${e.device_id}\n${id}`);
}

export async function handleSmsInbound(req: Request, deps: SmsEndpointDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const parsed = parseNrr08(a.body);
  if (!parsed.ok) return reply(400, "bad_request", { invalid: parsed.invalid });
  const e = parsed.event;
  // Simulation events prove the pipeline works; they are never stored.
  if (e.simulation_mode) return reply(202, "ignored", { reason: "simulation" });
  // Outgoing/status events (sent, delivered, failed…) belong to NRR 09, not here.
  if (/(sent|deliver|status|fail|outgoing|outbound)/i.test(e.event_type)) return reply(202, "ignored", { reason: "not_an_incoming_sms" });
  const phone = normalisePhone(e.sender_phone);
  const sender = phone.ok && phone.value ? phone.value : e.sender_phone;
  // Privacy filter before anything touches the database: OTPs, short codes, couriers...
  if (isPrivateOrAutomated(sender, e.message_body)) return reply(202, "ignored", { reason: "private_or_automated" });
  // Our own opt-out decision; Make's flags can only make it MORE cautious.
  const optOut = combineOptOut(detectOptOut(e.message_body), { detected: e.opt_out_detected, ambiguous: e.opt_out_ambiguous });
  const { data, error } = await a.db.rpc("nrr_sms_capture_inbound", {
    p_secret: a.dbSecret,
    p_message: {
      message_key: nrr08MessageKey(e), device_id: e.device_id, sender, body: e.message_body, received_at: e.received_at,
      opt_out: optOut, safety_emergency: detectSafetyEmergency(e.message_body),
      event_id: e.event_id, provider: e.provider, event_type: e.event_type, source_event_type: e.source_event_type,
      source_sms_id: e.source_sms_id, provider_message_id: e.provider_message_id, source_idempotency_key: e.source_idempotency_key,
      webhook_subscription_id: e.webhook_subscription_id,
      source_opt_out: { detected: e.opt_out_detected, ambiguous: e.opt_out_ambiguous, priority: e.opt_out_priority },
    },
  });
  if (error) return dbRefusal(error);
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.status === "not_a_reply") return reply(202, "ignored", { reason: "not_a_reply" });
  return reply(200, String(d.status ?? "ok"), {
    matched: d.matched === true,
    ...(d.status === "captured" ? { safety_emergency: d.safety_emergency === true, opt_out: d.opt_out ?? optOut } : {}),
  });
}
