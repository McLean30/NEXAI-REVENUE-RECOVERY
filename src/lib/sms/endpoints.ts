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
 * Authentication: HMAC-SHA256 over "<timestamp>.<raw body>" with
 * NRR_SMS_SIGNING_SECRET (headers x-nrr-signature: v1=<hex>,
 * x-nrr-timestamp), 5-minute replay window, plus NRR_SMS_DB_SECRET for the
 * database. Responses and logs never contain phone numbers or message text.
 *
 * The inbound payload shape below is PROVISIONAL and must be confirmed against
 * the NRR 08 scenario before live capture.
 */

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import { verifyInboundSignature, REPLAY_WINDOW_SECONDS } from "@/lib/inbound/handler";
import { normalisePhone } from "@/lib/contacts/normalise";
import { normaliseDeliveryStatus } from "./delivery";
import { detectOptOut, detectSafetyEmergency, isPrivateOrAutomated } from "./inbound";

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
  const dbSecret = env.NRR_SMS_DB_SECRET ?? "";
  if (signing.length < 32 || dbSecret.length < 32) return reply(503, "not_configured");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > SMS_MAX_BODY_BYTES) return reply(413, "too_large");
  const raw = await req.text();
  if (raw.length > SMS_MAX_BODY_BYTES) return reply(413, "too_large");
  const ok = verifyInboundSignature(signing, req.headers.get("x-nrr-timestamp"), req.headers.get("x-nrr-signature"), raw, (deps.now ?? Date.now)());
  if (!ok) return reply(401, "unauthenticated");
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

/** NRR 08 (provisional): { message_id, device_id, sender, body, received_at } */
export async function handleSmsInbound(req: Request, deps: SmsEndpointDeps = {}): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const b = a.body;
  const messageId = str(b.message_id, 200);
  const deviceId = str(b.device_id, 100);
  const text = str(b.body, 2000);
  const received = isoTime(b.received_at);
  const rawSender = str(b.sender, 40) ?? "";
  if (!messageId || !deviceId || !text || !received) return reply(400, "bad_request");
  const parsed = normalisePhone(rawSender);
  const sender = parsed.ok && parsed.value ? parsed.value : rawSender;
  // Privacy filter before anything touches the database: OTPs, short codes, couriers...
  if (isPrivateOrAutomated(sender, text)) return reply(202, "ignored", { reason: "private_or_automated" });
  // The database re-derives the client from outbound history; here we only pre-compute the text signals.
  const { data, error } = await a.db.rpc("nrr_sms_capture_inbound", {
    p_secret: a.dbSecret,
    p_message: {
      message_key: sha(`textbee\n${deviceId}\n${messageId}`), device_id: deviceId, sender, body: text, received_at: received,
      opt_out: detectOptOut(text), safety_emergency: detectSafetyEmergency(text),
    },
  });
  if (error) return dbRefusal(error);
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.status === "not_a_reply") return reply(202, "ignored", { reason: "not_a_reply" });
  return reply(200, String(d.status ?? "ok"), {
    matched: d.matched === true,
    ...(d.status === "captured" ? { safety_emergency: d.safety_emergency === true, opt_out: d.opt_out ?? "none" } : {}),
  });
}
