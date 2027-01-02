import "server-only";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import { readSmsConfig } from "@/lib/sms/config";
import { assessDevice, type DeviceHeartbeat, type HealthAssessment } from "@/lib/sms/device-health";
import type { GatewayState } from "@/lib/sms/gateway-state";
import { summariseDelivery, type DeliveryCounts, type SmsDeliveryStatus } from "@/lib/sms/delivery";
import type { SmsState } from "@/lib/sms/workflow";

/*
 * Server-side reads for SMS. Runs as the signed-in user (Row Level Security
 * decides). Returns "not_ready" when the SMS migration hasn't been applied to
 * this database, so pages can explain instead of failing.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  await requireStaff();
  return createSupabaseServerClient();
}

const missing = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "42883" || e?.code === "PGRST202";

export interface SmsCampaignSummary {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  state: SmsState;
  testMode: boolean;
  updatedAt: string;
  linkedCampaignId: string | null;
}

export interface SmsSwitches {
  enabled: boolean;
  makeEnabled: boolean;
  sendEnabled: boolean;
  simulation: boolean;
  deviceConfigured: boolean;
  batchSize: number;
  dailyLimit: number;
  quietStartHour: number;
  quietEndHour: number;
}

export function smsSwitches(): SmsSwitches {
  const c = readSmsConfig();
  return {
    enabled: c.enabled, makeEnabled: c.makeEnabled, sendEnabled: c.sendEnabled, simulation: c.simulation, deviceConfigured: c.deviceId !== null,
    batchSize: c.batchSize, dailyLimit: c.dailyLimit, quietStartHour: c.quietStartHour, quietEndHour: c.quietEndHour,
  };
}

export async function listSmsCampaigns(): Promise<SmsCampaignSummary[] | "not_ready"> {
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_sms_campaigns")
    .select("id, client_id, name, state, test_mode, updated_at, campaign_id, nrr_clients(business_name)")
    .order("updated_at", { ascending: false })
    .limit(200);
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load SMS campaigns.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => ({
    id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "", name: r.name, state: r.state, testMode: r.test_mode,
    updatedAt: r.updated_at, linkedCampaignId: r.campaign_id,
  }));
}

export interface SmsBatchRow {
  id: string;
  batchNo: number;
  status: string;
  simulation: boolean;
  recipientCount: number;
  acceptedCount: number | null;
  note: string | null;
  preparedAt: string;
}

export interface SmsCampaignDetail {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  body: string;
  state: SmsState;
  testMode: boolean;
  testNumbers: string[];
  segmentId: string | null;
  scheduledFor: string | null;
  batchSize: number;
  approvedAt: string | null;
  approvedCount: number | null;
  approved: boolean;
  pausedReason: string | null;
  linkedCampaignId: string | null;
  audience: { total: number; eligible: number; excluded: Record<string, number> };
  segments: { id: string; name: string }[];
  batches: SmsBatchRow[];
  delivery: DeliveryCounts;
  canManage: boolean;
  isAdmin: boolean;
  sampleRecipient: { first_name: string | null; previous_service: string | null; next_service_due: string | null } | null;
  schedules: { id: string; runAt: string; status: string; lastResult: Record<string, unknown> | null; due: boolean }[];
  /** Recipients of uncertain batches (masked numbers), for owner/admin reconciliation. */
  uncertain: { batchId: string; messageId: string; firstName: string | null; phoneMasked: string }[];
}

/** "+447700900123" → "+44 7700 9•• •23" style masking: enough to compare with the phone, not to copy. */
export function maskPhone(e164: string): string {
  return e164.length > 7 ? `${e164.slice(0, e164.length - 6)}••••${e164.slice(-2)}` : "••••";
}

export async function getSmsCampaign(id: string): Promise<SmsCampaignDetail | null | "not_ready"> {
  if (!isUuid(id)) return null;
  const staff = await requireStaff();
  const supabase = await db();
  const { data: c, error } = await supabase.from("nrr_sms_campaigns").select("*, nrr_clients(business_name)").eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load this SMS campaign.");
  if (!c) return null;
  const [counts, segs, batches, msgs, sample, schedules, uncertain] = await Promise.all([
    supabase.rpc("nrr_sms_audience_counts", { p_sms_campaign_id: id }),
    supabase.from("nrr_segments").select("id, name").eq("client_id", c.client_id).order("name").limit(100),
    supabase.from("nrr_sms_batches").select("id, batch_no, status, simulation, recipient_count, accepted_count, response_note, prepared_at").eq("sms_campaign_id", id).order("batch_no", { ascending: false }).limit(50),
    supabase.from("nrr_sms_messages").select("status").eq("sms_campaign_id", id).limit(5000),
    supabase.rpc("nrr_sms_audience", { p_sms_campaign_id: id }).eq("reason", "eligible").limit(1),
    supabase.from("nrr_sms_schedules").select("id, run_at, status, last_result").eq("sms_campaign_id", id).order("created_at", { ascending: false }).limit(10),
    supabase.from("nrr_sms_messages").select("id, batch_id, phone_e164, nrr_contacts(first_name)").eq("sms_campaign_id", id).eq("status", "uncertain").limit(100),
  ]);
  const a = (counts.data ?? {}) as { total?: number; eligible?: number; excluded?: Record<string, number> };
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  return {
    id: c.id, clientId: c.client_id, clientName: c.nrr_clients?.business_name ?? "", name: c.name, body: c.body, state: c.state,
    testMode: c.test_mode, testNumbers: c.test_numbers ?? [], segmentId: c.segment_id, scheduledFor: c.scheduled_for, batchSize: c.batch_size,
    approvedAt: c.approved_at, approvedCount: c.approved_count, approved: Boolean(c.approved_fingerprint), pausedReason: c.paused_reason,
    linkedCampaignId: c.campaign_id,
    audience: { total: a.total ?? 0, eligible: a.eligible ?? 0, excluded: a.excluded ?? {} },
    segments: segs.data ?? [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    batches: (batches.data ?? []).map((b: any) => ({ id: b.id, batchNo: b.batch_no, status: b.status, simulation: b.simulation, recipientCount: b.recipient_count, acceptedCount: b.accepted_count, note: b.response_note, preparedAt: b.prepared_at })),
    delivery: summariseDelivery(((msgs.data ?? []) as { status: string }[]).map((m) => (m.status === "simulated" ? "queued" : m.status) as SmsDeliveryStatus)),
    // Writes are re-checked by Row Level Security (manage access to this client).
    canManage: canEditClients(staff.role),
    isAdmin,
    sampleRecipient: sample.data?.[0] ? { first_name: sample.data[0].first_name, previous_service: sample.data[0].previous_service, next_service_due: sample.data[0].next_service_due } : null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    schedules: (schedules.data ?? []).map((x: any) => ({ id: x.id, runAt: x.run_at, status: x.status, lastResult: x.last_result, due: Date.parse(x.run_at) <= Date.now() })),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    uncertain: (uncertain.data ?? []).map((m: any) => ({ batchId: m.batch_id, messageId: m.id, firstName: m.nrr_contacts?.first_name ?? null, phoneMasked: maskPhone(m.phone_e164) })),
  };
}

export interface DeviceHealthView {
  id: string;
  label: string;
  deviceRef: string;
  authorised: boolean;
  paused: boolean;
  pausedReason: string | null;
  dailyLimit: number;
  /** Today's live messages through this phone, including reserved and uncertain ones. */
  usedToday: number;
  latest: DeviceHeartbeat | null;
  /** Latest pre-send availability check (sending needs one from the last 10 minutes). */
  lastAvailability: { observedAt: string; available: boolean } | null;
  /** The shared answer for campaigns, replies and follow-ups: ready, restricted, offline or unknown. */
  gateway: GatewayState | null;
  assessment: HealthAssessment;
  history: { observedAt: string; level: HealthAssessment["level"]; state: HealthAssessment["state"]; summary: string }[];
}

/** Owner/admin only (RLS returns nothing to others). */
export async function getSmsHealth(): Promise<DeviceHealthView[] | "not_ready"> {
  const supabase = await db();
  const { data: devices, error } = await supabase.from("nrr_sms_devices").select("*").order("created_at");
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load SMS devices.");
  const out: DeviceHealthView[] = [];
  for (const d of devices ?? []) {
    const { data: checks } = await supabase.from("nrr_sms_device_checks").select("*").eq("device_id", d.id).order("observed_at", { ascending: false }).limit(20);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hb = (checks ?? []).map((k: any): DeviceHeartbeat => ({
      device_id: d.device_ref, observed_at: k.observed_at, online: k.online, battery_percent: k.battery_percent, charging: k.charging,
      connectivity: k.connectivity, signal_bars: k.signal_bars, sending_available: k.sending_available, pending_messages: k.pending_messages, failed_last_hour: k.failed_last_hour,
      check_kind: k.check_kind,
    }));
    const now = new Date();
    const dayStart = londonDayStart(now);
    const { data: used } = await supabase.from("nrr_sms_messages").select("id, nrr_sms_batches!inner(device_id, simulation, status, prepared_at)")
      .eq("nrr_sms_batches.device_id", d.id).eq("nrr_sms_batches.simulation", false).gte("nrr_sms_batches.prepared_at", dayStart.toISOString())
      .in("nrr_sms_batches.status", ["prepared", "submitted", "accepted", "partially_accepted", "uncertain"]).limit(5000);
    const pre = hb.find((h: DeviceHeartbeat) => h.check_kind === "pre_send");
    const { data: gateway } = await supabase.rpc("nrr_sms_presend_state", { p_device_ref: d.device_ref });
    out.push({
      id: d.id, label: d.label, deviceRef: d.device_ref, authorised: d.authorised, paused: d.paused, pausedReason: d.paused_reason,
      dailyLimit: d.daily_limit ?? 200, usedToday: (used ?? []).length,
      lastAvailability: pre ? { observedAt: pre.observed_at, available: pre.online === true && pre.sending_available === true } : null,
      gateway: (gateway as GatewayState | null) ?? null,
      latest: hb[0] ?? null,
      assessment: assessDevice(hb[0] ?? null, now),
      history: hb.map((h: DeviceHeartbeat) => {
        const a = assessDevice(h, new Date(Date.parse(h.observed_at) + 60_000));
        return { observedAt: h.observed_at, level: a.level, state: a.state, summary: a.critical[0] ?? a.warnings[0] ?? "Healthy" };
      }),
    });
  }
  return out;
}

/** Midnight in Europe/London for the given instant (as a UTC Date). */
export function londonDayStart(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const sinceMidnightMs = ((get("hour") % 24) * 60 + get("minute")) * 60_000 + now.getUTCSeconds() * 1000 + now.getUTCMilliseconds();
  return new Date(now.getTime() - sinceMidnightMs);
}

export interface SmsControlsView {
  sendingPaused: boolean;
  pausedReason: string | null;
  emergencyShutdown: boolean;
  shutdownReason: string | null;
  shutdownAt: string | null;
}

export interface ClientSmsSettingsView {
  clientId: string;
  clientName: string;
  smsEnabled: boolean;
  dailyLimit: number;
  batchSize: number;
  quietStartHour: number;
  quietEndHour: number;
  senderLabel: string | null;
  /** true when no settings row exists yet (defaults shown). */
  isDefault: boolean;
}

/** Global controls and per-client settings (owner/admin page). */
export async function getSmsControlsAndSettings(): Promise<{ controls: SmsControlsView; clients: ClientSmsSettingsView[] } | "not_ready"> {
  const supabase = await db();
  const { data: ctl, error } = await supabase.from("nrr_sms_controls").select("*").eq("id", 1).maybeSingle();
  if (missing(error)) return "not_ready";
  const [{ data: clients }, { data: settings }] = await Promise.all([
    supabase.from("nrr_clients").select("id, business_name").neq("status", "archived").order("business_name"),
    supabase.from("nrr_sms_settings").select("*"),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byClient = new Map<string, any>((settings ?? []).map((x: any) => [x.client_id, x]));
  return {
    controls: {
      sendingPaused: ctl?.sending_paused === true, pausedReason: ctl?.paused_reason ?? null,
      emergencyShutdown: ctl?.emergency_shutdown === true, shutdownReason: ctl?.shutdown_reason ?? null, shutdownAt: ctl?.shutdown_at ?? null,
    },
    clients: ((clients ?? []) as { id: string; business_name: string }[]).map((c) => {
      const x = byClient.get(c.id);
      return {
        clientId: c.id, clientName: c.business_name, smsEnabled: x?.sms_enabled === true, dailyLimit: x?.daily_limit ?? 100, batchSize: x?.batch_size ?? 20,
        quietStartHour: x?.quiet_start_hour ?? 20, quietEndHour: x?.quiet_end_hour ?? 9, senderLabel: x?.sender_label ?? null, isDefault: !x,
      };
    }),
  };
}

export interface UnmatchedSms {
  id: string;
  sender: string;
  body: string;
  receivedAt: string;
  optOut: "clear" | "ambiguous" | "none";
  safetyEmergency: boolean;
  candidates: { id: string; name: string }[];
}

/** SMS replies that more than one client could own (owners/admins only; RLS returns nothing to others). */
export async function listUnmatchedSms(): Promise<UnmatchedSms[] | "not_ready"> {
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_inbound_sms")
    .select("id, sender_e164, body, received_at, opt_out, safety_emergency, candidate_client_ids")
    .is("client_id", null)
    .is("reviewed_at", null)
    .order("received_at", { ascending: false })
    .limit(50);
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load unmatched SMS.");
  const ids = [...new Set((data ?? []).flatMap((r: { candidate_client_ids: string[] }) => r.candidate_client_ids))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: cl } = await supabase.from("nrr_clients").select("id, business_name").in("id", ids);
    for (const c of cl ?? []) names.set(c.id, c.business_name);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => ({
    id: r.id, sender: r.sender_e164, body: r.body, receivedAt: r.received_at, optOut: r.opt_out, safetyEmergency: r.safety_emergency,
    candidates: (r.candidate_client_ids as string[]).map((id) => ({ id, name: names.get(id) ?? "Unknown client" })),
  }));
}
