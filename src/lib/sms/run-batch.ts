import "server-only";
/**
 * Prepare and submit the next batch of an SMS campaign. Shared by the manual
 * "Run next batch" action and the scheduled-job executor. Runs as the
 * signed-in user; the database re-checks approval, client scope, audience,
 * eligibility, suppression, duplicates, both daily limits (atomically),
 * quiet hours, controls and the fresh device availability check.
 *
 * With the current switches every batch is a SIMULATION. An uncertain outcome
 * pauses the campaign and is never retried automatically.
 */

import { randomUUID } from "node:crypto";
import { checkSmsBody } from "./compose";
import { parseContext, personalisationJson, renderPersonalised, splitCore, type PersonalisationBasis, type VerifiedContext } from "@/lib/personalisation/render";
import { inQuietHours, readSmsConfig, type SmsConfig } from "./config";
import { freshAvailability, type DeviceHeartbeat } from "./device-health";
import { buildNrr07Request, NRR07_MAX_BATCH } from "./nrr07";
import { providerFor } from "./provider";
import { approvalFingerprint } from "./workflow";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

export interface AudienceRow { contact_id: string; phone_e164: string; first_name: string | null; previous_service: string | null; next_service_due: string | null; reason: string }

export interface PersonalisationExclusion { contact_id: string; reason: string }

/**
 * The approvable audience: eligible rows whose message renders from VERIFIED
 * facts (mandatory personalisation). Anyone else is excluded with a reason and
 * never receives a generic text.
 */
export async function loadForApproval(supabase: Sb, id: string, now: Date = new Date()) {
  const { data: c } = await supabase.from("nrr_sms_campaigns").select("*, nrr_clients(business_name)").eq("id", id).maybeSingle();
  if (!c) return null;
  const { data: rows, error } = await supabase.rpc("nrr_sms_audience", { p_sms_campaign_id: id });
  if (error) return null;
  const candidates = ((rows ?? []) as AudienceRow[]).filter((r) => r.reason === "eligible" && (!c.test_mode || (c.test_numbers ?? []).includes(r.phone_e164)));
  const basis = (c.personalisation_basis ?? "first_name") as PersonalisationBasis;
  const contexts = new Map<string, VerifiedContext>();
  if (candidates.length) {
    const { data: ctxRows, error: ce } = await supabase.rpc("nrr_personalisation_contexts", { p_client_id: c.client_id, p_contact_ids: candidates.map((r) => r.contact_id), p_basis: basis });
    if (!ce) for (const x of (ctxRows ?? []) as unknown[]) { const v = parseContext(x); if (v) contexts.set(v.customer_id, v); }
  }
  const eligible: AudienceRow[] = [];
  const bodies: Record<string, string> = {};
  const excluded: PersonalisationExclusion[] = [];
  for (const r of candidates) {
    const out = renderPersonalised(c.body, contexts.get(r.contact_id.toLowerCase()) ?? null, {
      expectedClientId: c.client_id, expectedCustomerId: r.contact_id, kind: "campaign", now, extra: { next_service_due: r.next_service_due },
    });
    if (out.ok) { eligible.push(r); bodies[r.contact_id] = out.text; } else excluded.push({ contact_id: r.contact_id, reason: out.reason });
  }
  const fingerprint = approvalFingerprint({
    body: c.body, segmentId: c.segment_id, recipientIds: eligible.map((r) => r.contact_id), scheduledFor: c.scheduled_for, batchSize: c.batch_size, testMode: c.test_mode,
  });
  return { c, eligible, bodies, excluded, fingerprint, contexts };
}

export interface BatchRunResult {
  outcome: "simulated" | "accepted" | "partially_accepted" | "rejected" | "disabled" | "failed" | "uncertain" | "done";
  simulation: boolean;
  recipients: number;
  repeat: boolean;
}

export type BatchRun = { ok: true; data: BatchRunResult } | { ok: false; code: string; message: string; dbError?: { code?: string; message?: string } };

export async function latestDeviceCheck(supabase: Sb, deviceRef: string): Promise<DeviceHeartbeat | null> {
  const { data: dev } = await supabase.from("nrr_sms_devices").select("id").eq("device_ref", deviceRef).maybeSingle();
  if (!dev) return null;
  const { data: chk } = await supabase.from("nrr_sms_device_checks").select("*").eq("device_id", dev.id).order("observed_at", { ascending: false }).limit(1);
  const k = chk?.[0];
  return k ? {
    device_id: deviceRef, observed_at: k.observed_at, online: k.online, battery_percent: k.battery_percent, charging: k.charging, connectivity: k.connectivity,
    signal_bars: k.signal_bars, sending_available: k.sending_available, pending_messages: k.pending_messages, failed_last_hour: k.failed_last_hour, check_kind: k.check_kind,
  } : null;
}

export async function runBatch(supabase: Sb, id: string, opts: { scheduleId?: string; config?: SmsConfig; now?: Date } = {}): Promise<BatchRun> {
  const config = opts.config ?? readSmsConfig();
  const live = config.sendEnabled;
  const loaded = await loadForApproval(supabase, id);
  if (!loaded) return { ok: false, code: "not_found", message: "SMS campaign not found." };
  const { c, bodies, fingerprint, contexts } = loaded;
  if (!c.approved_fingerprint) return { ok: false, code: "invalid", message: "Approve the campaign first." };
  if (c.approved_fingerprint !== fingerprint) return { ok: false, code: "invalid", message: "The message, audience or settings changed since approval. Review and approve again." };
  if (!opts.scheduleId && c.scheduled_for && Date.parse(c.scheduled_for) > Date.now()) return { ok: false, code: "invalid", message: "This campaign is scheduled for later." };
  const check = checkSmsBody(c.body, c.nrr_clients?.business_name ?? "");
  if (!check.canSubmit) return { ok: false, code: "invalid", message: check.problems.find((x) => x.severity === "block")!.message };
  const now = opts.now ?? new Date();
  if (live) {
    if (inQuietHours(now, config.quietStartHour, config.quietEndHour)) return { ok: false, code: "invalid", message: `No texts are sent between ${config.quietStartHour}:00 and ${config.quietEndHour}:00 (UK time).` };
    if (!config.deviceId) return { ok: false, code: "invalid", message: "No SMS device is configured." };
    // A separate, fresh pre-send availability check is required; stale or unknown health never authorises sending.
    const fresh = freshAvailability(await latestDeviceCheck(supabase, config.deviceId), now);
    if (!fresh.ok) return { ok: false, code: "invalid", message: fresh.reason! };
  }
  const requestId = randomUUID();
  const { data: prep, error: prepErr } = await supabase.rpc("nrr_sms_prepare_batch", {
    p_sms_campaign_id: id, p_request_id: requestId, p_fingerprint: fingerprint, p_bodies: bodies,
    p_batch_size: config.batchSize, p_daily_limit: config.dailyLimit, p_device_ref: config.deviceId ?? "simulation", p_simulation: !live,
    p_schedule_id: opts.scheduleId ?? null,
  });
  if (prepErr) return { ok: false, code: "db", message: "Couldn't prepare the batch.", dbError: prepErr };
  const p = prep as { batch_id: string | null; done?: boolean; repeat?: boolean; messages?: { customer_id: string; phone_number: string; message: string }[] };
  if (!p.batch_id) return { ok: true, data: { outcome: "done", simulation: !live, recipients: 0, repeat: false } };
  // Every campaign message carries the verified facts and core text NRR 07 validates; the text itself is final.
  const messages = (p.messages ?? []).map((m) => {
    const ctx = contexts.get(m.customer_id.toLowerCase());
    return { ...m, personalisation_json: JSON.stringify(ctx ? personalisationJson(ctx) : {}), body_core: splitCore(m.message, c.nrr_clients?.business_name ?? null).core,
      kind: "campaign" as const, conversation_id: null, reference_id: requestId };
  });
  if (messages.some((m) => m.personalisation_json === "{}")) {
    await supabase.rpc("nrr_sms_record_submission", { p_batch_id: p.batch_id, p_outcome: "rejected", p_note: "local:missing_personalisation", p_accepted: 0, p_results: null });
    return { ok: false, code: "invalid", message: "A recipient's verified details couldn't be loaded, so the batch was not submitted. Review the audience." };
  }
  const built = buildNrr07Request({
    requestId, batchId: p.batch_id, clientId: c.client_id, campaignId: id, deviceId: config.deviceId ?? "simulation", approved: true,
    sendEnabled: live, messages, maxBatch: NRR07_MAX_BATCH,
  });
  if (!built.ok) {
    await supabase.rpc("nrr_sms_record_submission", { p_batch_id: p.batch_id, p_outcome: "rejected", p_note: `local:${built.reason}`, p_accepted: 0, p_results: null });
    return { ok: false, code: "invalid", message: "The batch failed a final check and was not submitted." };
  }
  const provider = providerFor(config);
  const res = await provider.submit(built.request);
  // A live answer to a simulation request, or anything unexpected, is recorded as uncertain.
  const outcome = !live && (res.outcome === "accepted" || res.outcome === "partially_accepted") ? "uncertain" : res.outcome;
  // Per-recipient results go to the database, which matches them by customer AND number — never by position.
  const results = outcome === "simulated" || outcome === "uncertain" ? null : res.perMessage.map((m) => ({
    customer_id: m.customer_id, phone_number: m.phone_number ?? null, status: m.status, provider_message_id: m.provider_message_id ?? null,
  }));
  if (res.outcome === "rejected" && res.note === "make_limit") {
    await supabase.rpc("nrr_sms_record_submission", { p_batch_id: p.batch_id, p_outcome: "rejected", p_note: "make_limit", p_accepted: 0, p_results: null });
    return { ok: false, code: "invalid", message: `NRR 07 refused the batch: it allows at most ${NRR07_MAX_BATCH} texts per request. Nothing was sent. Lower NRR_SMS_BATCH_SIZE and run the next batch.` };
  }
  const { data: rec } = await supabase.rpc("nrr_sms_record_submission", {
    p_batch_id: p.batch_id, p_outcome: outcome, p_note: res.note ?? provider.name, p_accepted: res.acceptedCount, p_results: results,
  });
  const final = ((rec as { status?: string } | null)?.status ?? outcome) as BatchRunResult["outcome"];
  return { ok: true, data: { outcome: final, simulation: !live, recipients: built.request.recipient_count, repeat: p.repeat === true } };
}
