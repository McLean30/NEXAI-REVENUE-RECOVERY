/**
 * NRR 09C — on-demand pre-send device check (Make scenario 9339212).
 * Input:  { request_id, device_id, check_kind: "pre_send" }
 * Output fields: health_json, check_kind, health_status, device_id, checked_at,
 *   last_seen, online, sending_available, simulation_mode — and, so the check
 *   can follow the phone's own heartbeat, Textbee's device fields, either as flat
 *   outputs (heartbeat_interval_minutes, heartbeat_enabled, gateway_enabled,
 *   sms_permission, delivery_mode, account_connected, provider_offline,
 *   power_save, battery_percent, charging, connectivity) or as the raw Textbee
 *   device (GET /gateway/devices/:id, with or without its { data } wrapper) in
 *   health_json.
 * The 12-hour NRR 09B heartbeat is separate and never authorises a live send.
 * The database (nrr_private.sms_gateway_state) decides: ready, restricted,
 * offline or unknown. See docs/sms-gateway-availability-2027-01.md.
 */
import type { RunResult } from "./make-run";

export interface PresendResult {
  device_id: string | null; check_kind: string | null; health_status: string | null; checked_at: string | null; last_seen: string | null;
  online: boolean | null; sending_available: boolean | null; simulation_mode: boolean | null;
  heartbeat_interval_minutes?: number; heartbeat_enabled?: boolean; gateway_enabled?: boolean; sms_permission?: boolean;
  delivery_mode?: "push" | "poll" | "none"; account_connected?: boolean; provider_offline?: boolean; power_save?: boolean;
  battery_percent?: number; charging?: boolean; connectivity?: "wifi" | "mobile" | "none";
}

type Obj = Record<string, unknown>;
const bool = (v: unknown): boolean | null => (v === true || v === "true" ? true : v === false || v === "false" ? false : null);
const str = (v: unknown, max = 100): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const num = (v: unknown, min: number, max: number): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const opt = (v: boolean | null): boolean | undefined => (v === null ? undefined : v);
const isoOrNull = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : v instanceof Date ? v.toISOString() : "";
  return s && !Number.isNaN(Date.parse(s)) ? s.slice(0, 40) : null;
};

/** The raw Textbee device, if NRR 09C passed it through (health_json, health_json.data, or health_json.device). */
function textbeeDevice(h: Obj): Obj | null {
  for (const c of [h, obj(h.data), obj(h.device), obj(obj(h.data)?.data)]) {
    if (c && ("lastHeartbeat" in c || "heartbeatIntervalMinutes" in c || "batteryInfo" in c || "appStateInfo" in c)) return c;
  }
  return null;
}

/** Read the scenario outputs. Top-level fields win; health_json (object or text) fills gaps; Textbee's raw fields fill the rest. */
export function parseNrr09c(outputs: Record<string, unknown> | null): PresendResult | null {
  if (!outputs) return null;
  let h: Obj = {};
  const raw = outputs.health_json;
  if (typeof raw === "string") { try { const p = JSON.parse(raw); if (obj(p)) h = p; } catch { /* ignore */ } }
  else if (obj(raw)) h = raw as Obj;
  const pick = (k: string) => (outputs[k] !== undefined && outputs[k] !== null && outputs[k] !== "" ? outputs[k] : h[k]);
  const tb = textbeeDevice(h) ?? {};
  const battery = obj(tb.batteryInfo) ?? {};
  const network = obj(tb.networkInfo) ?? {};
  const app = obj(tb.appStateInfo) ?? {};
  const power = obj(tb.powerInfo) ?? {};
  const netType = str(pick("connectivity"), 20) ?? str(network.networkType, 20);
  const connectivity = netType === "wifi" ? "wifi" : netType === "mobile" || netType === "cellular" ? "mobile" : netType === "none" ? "none" : undefined;
  const mode = str(pick("delivery_mode"), 10) ?? str(tb.deliveryMode, 10);
  // Textbee: the key is revoked, or the account turned the phone off ("disconnected"); an open offline alert means "offline".
  const accountConnected = bool(pick("account_connected")) ?? (tb.apiKeyRevoked === true || tb.disconnectedAt ? false : null);
  const providerOffline = bool(pick("provider_offline")) ?? (obj(tb.offlineAlert) ? true : null);
  const r: PresendResult = {
    device_id: str(pick("device_id")), check_kind: str(pick("check_kind"), 40), health_status: str(pick("health_status"), 40)?.toLowerCase() ?? null,
    checked_at: str(pick("checked_at"), 40), last_seen: str(pick("last_seen"), 40) ?? isoOrNull(tb.lastHeartbeat),
    online: bool(pick("online")), sending_available: bool(pick("sending_available")), simulation_mode: bool(pick("simulation_mode")),
    heartbeat_interval_minutes: num(pick("heartbeat_interval_minutes") ?? tb.heartbeatIntervalMinutes, 1, 1440),
    heartbeat_enabled: opt(bool(pick("heartbeat_enabled")) ?? bool(tb.heartbeatEnabled)),
    gateway_enabled: opt(bool(pick("gateway_enabled")) ?? bool(tb.enabled)),
    sms_permission: opt(bool(pick("sms_permission")) ?? bool(app.hasSendSmsPermission)),
    delivery_mode: mode === "push" || mode === "poll" || mode === "none" ? mode : undefined,
    account_connected: opt(accountConnected), provider_offline: opt(providerOffline),
    power_save: opt(bool(pick("power_save")) ?? bool(power.isPowerSaveMode)),
    battery_percent: num(pick("battery_percent") ?? battery.percentage, 0, 100),
    charging: opt(bool(pick("charging")) ?? bool(battery.isCharging)),
    connectivity,
  };
  // Optional fields are sent only when known (the database never guesses a missing one).
  for (const k of Object.keys(r) as (keyof PresendResult)[]) if (r[k] === undefined) delete r[k];
  return r.device_id || r.checked_at ? r : null;
}

export function presendFromRun(run: RunResult): { ok: true; result: PresendResult } | { ok: false; reason: string } {
  if (run.kind === "not_started") return { ok: false, reason: run.reason === "already_running" ? "A device check is already running. Try again in a minute." : `NRR 09C didn't start (${run.reason}).` };
  if (run.kind === "uncertain" || run.kind === "pending") return { ok: false, reason: "NRR 09C didn't answer in time. Run the check again." };
  if (run.kind === "failed") return { ok: false, reason: "NRR 09C reported an error." };
  const r = parseNrr09c(run.outputs);
  return r ? { ok: true, result: r } : { ok: false, reason: "NRR 09C's answer couldn't be read." };
}
