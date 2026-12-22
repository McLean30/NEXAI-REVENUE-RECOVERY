/**
 * NRR 07 (Make "SMS Campaign Sender", Textbee Android gateway) contract.
 *
 * Request (exact shape agreed for the existing scenario; NOT modified here):
 *   { request_id, batch_id, client_id, campaign_id, provider: "textbee",
 *     approved: true, send_enabled, simulation, device_id, recipient_count,
 *     messages: [{ customer_id, phone_number: "+447700900123", message }] }
 *
 * The builder refuses to produce a request unless every server-side check has
 * already passed; it is not the place where checks are skipped.
 * Acceptance by Make/Textbee is NOT delivery.
 */

import { z } from "zod";

/*
 * NRR 07 response (required from Make — see docs/make-integration-contracts.md):
 *   { request_id, batch_id, status: simulated|accepted|partially_accepted|rejected|disabled|failed,
 *     simulation, accepted_count, rejected_count,
 *     messages: [{ customer_id, phone_number, status: accepted|rejected|failed|unknown,
 *                  provider_message_id, error }] }
 * One entry per recipient, echoing customer_id AND phone_number from the request.
 */

export interface Nrr07Message {
  customer_id: string;
  phone_number: string;
  message: string;
  /** Existing NRR 07 per-message fields: the verified facts (JSON text) and the core text without greeting/sign-off. */
  personalisation_json?: string;
  body_core?: string;
  /** Per-message references (direct replies and follow-ups). */
  kind?: "campaign" | "direct_reply" | "followup";
  conversation_id?: string | null;
  reference_id?: string;
}

export interface Nrr07Request {
  request_id: string;
  batch_id: string;
  client_id: string;
  campaign_id: string;
  provider: "textbee";
  approved: true;
  send_enabled: boolean;
  simulation: boolean;
  device_id: string;
  recipient_count: number;
  messages: Nrr07Message[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const E164 = /^\+[1-9]\d{7,14}$/;

export interface BuildInput {
  requestId: string;
  batchId: string;
  clientId: string;
  campaignId: string;
  deviceId: string;
  approved: boolean;
  sendEnabled: boolean;
  messages: Nrr07Message[];
  maxBatch: number;
}

export type BuildResult = { ok: true; request: Nrr07Request } | { ok: false; reason: string };

/** NRR 07's own maximum (reported by the Make owner): a larger request is refused with make_limit. */
export const NRR07_MAX_BATCH = 50;

/** How an approved audience is split: consecutive batches of at most `size` (never above NRR 07's maximum). */
export function smsBatchPlan(total: number, size: number): number[] {
  const n = Math.max(1, Math.min(Math.floor(size) || 1, NRR07_MAX_BATCH));
  const out: number[] = [];
  for (let left = Math.max(0, Math.floor(total)); left > 0; left -= n) out.push(Math.min(n, left));
  return out;
}

export function buildNrr07Request(i: BuildInput): BuildResult {
  if (!i.approved) return { ok: false, reason: "not_approved" };
  for (const id of [i.requestId, i.batchId, i.clientId, i.campaignId]) if (!UUID.test(id)) return { ok: false, reason: "invalid_id" };
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(i.deviceId)) return { ok: false, reason: "no_device" };
  if (i.messages.length === 0) return { ok: false, reason: "empty_batch" };
  if (i.messages.length > Math.min(i.maxBatch, NRR07_MAX_BATCH)) return { ok: false, reason: "batch_too_large" };
  const phones = new Set<string>();
  const customers = new Set<string>();
  for (const m of i.messages) {
    if (!UUID.test(m.customer_id)) return { ok: false, reason: "invalid_customer" };
    if (!E164.test(m.phone_number)) return { ok: false, reason: "invalid_phone" };
    if (!m.message.trim() || m.message.length > 1000) return { ok: false, reason: "invalid_message" };
    if (phones.has(m.phone_number) || customers.has(m.customer_id)) return { ok: false, reason: "duplicate_recipient" };
    phones.add(m.phone_number);
    customers.add(m.customer_id);
  }
  return {
    ok: true,
    request: {
      request_id: i.requestId,
      batch_id: i.batchId,
      client_id: i.clientId,
      campaign_id: i.campaignId,
      provider: "textbee",
      approved: true,
      send_enabled: i.sendEnabled,
      simulation: !i.sendEnabled,
      device_id: i.deviceId,
      recipient_count: i.messages.length,
      messages: i.messages,
    },
  };
}

export type SubmissionOutcome =
  | "simulated" // processed in simulation; nothing sent
  | "accepted" // the gateway accepted the batch (NOT delivered)
  | "partially_accepted" // some recipients accepted, some refused
  | "rejected" // refused before sending; safe to fix and resubmit
  | "disabled" // sending is switched off on the Make side
  | "failed" // definitely not sent
  | "uncertain"; // unknown whether anything was sent: never resend automatically

const responseSchema = z
  .object({
    request_id: z.string().max(100),
    batch_id: z.string().max(100).optional(),
    status: z.string().max(40),
    simulation: z.boolean().optional(),
    accepted_count: z.number().int().min(0).optional(),
    rejected_count: z.number().int().min(0).optional(),
    message: z.string().max(500).optional(),
    messages: z
      .array(z.object({
        customer_id: z.string().max(100),
        phone_number: z.string().max(40).optional(),
        status: z.string().max(40),
        provider_message_id: z.string().max(200).nullable().optional(),
        error: z.string().max(300).nullable().optional(),
      }).passthrough())
      .max(100)
      .optional(),
  })
  .passthrough();

export interface ParsedNrr07Response {
  outcome: SubmissionOutcome;
  simulation: boolean;
  acceptedCount: number | null;
  /** Per recipient, as reported. Matched to OUR messages by customer_id + phone_number — never by position. */
  perMessage: { customer_id: string; phone_number?: string; status: string; provider_message_id?: string | null }[];
  note?: string;
}

/**
 * Interpret NRR 07's answer. A response for a different request id, or one
 * claiming a live send when we asked for a simulation, is "uncertain".
 */
export function parseNrr07Response(text: string, expected: { requestId: string; simulation: boolean }): ParsedNrr07Response {
  let json: unknown;
  try { json = JSON.parse(text); } catch { return { outcome: "uncertain", simulation: expected.simulation, acceptedCount: null, perMessage: [], note: "unreadable_response" }; }
  const p = responseSchema.safeParse(json);
  if (!p.success) return { outcome: "uncertain", simulation: expected.simulation, acceptedCount: null, perMessage: [], note: "unexpected_shape" };
  const r = p.data;
  if (r.request_id !== expected.requestId) return { outcome: "uncertain", simulation: expected.simulation, acceptedCount: null, perMessage: [], note: "request_id_mismatch" };
  const sim = r.simulation ?? expected.simulation;
  if (expected.simulation && sim === false) return { outcome: "uncertain", simulation: false, acceptedCount: r.accepted_count ?? null, perMessage: r.messages ?? [], note: "live_send_reported_in_simulation" };
  const s = r.status.toLowerCase();
  // NRR 07 refuses requests above its own maximum before sending anything.
  if (s === "make_limit" || (/\bmake_limit\b/.test(r.message ?? "") && (s === "rejected" || s === "invalid" || s === "failed"))) {
    return { outcome: "rejected", simulation: sim, acceptedCount: 0, perMessage: r.messages ?? [], note: "make_limit" };
  }
  const outcome: SubmissionOutcome =
    s === "simulated" || (s === "ok" && sim) ? "simulated"
    : s === "accepted" || s === "queued" ? "accepted"
    : s === "partially_accepted" || s === "partial" ? "partially_accepted"
    : s === "rejected" || s === "invalid" ? "rejected"
    : s === "disabled" || s === "send_disabled" ? "disabled"
    : s === "failed" || s === "error" ? "failed"
    : "uncertain";
  return { outcome, simulation: sim, acceptedCount: r.accepted_count ?? null, perMessage: r.messages ?? [], ...(r.message ? { note: r.message.slice(0, 200) } : {}) };
}
