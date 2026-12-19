/**
 * SMS gateway (Android phone) health.
 *
 * A heartbeat older than the freshness limit means the state is UNKNOWN, not
 * online. Sending needs a fresh, explicit "available" check; nothing here ever
 * resumes a paused campaign.
 */

export type DeviceState = "online" | "offline" | "unknown";
export type HealthLevel = "ok" | "warning" | "critical" | "unknown";

export interface DeviceHeartbeat {
  device_id: string;
  observed_at: string;
  online?: boolean | null;
  battery_percent?: number | null;
  charging?: boolean | null;
  connectivity?: "wifi" | "mobile" | "none" | "unknown" | null;
  signal_bars?: number | null;
  sending_available?: boolean | null;
  pending_messages?: number | null;
  failed_last_hour?: number | null;
  /** "scheduled" (NRR 09B every 12 h), "pre_send" (fresh availability check) or "manual". */
  check_kind?: "scheduled" | "pre_send" | "manual" | null;
}

export interface HealthAssessment {
  state: DeviceState;
  level: HealthLevel;
  sendingAvailable: boolean;
  warnings: string[];
  critical: string[];
  recommendPause: boolean;
  lastHeartbeatAt: string | null;
  stale: boolean;
}

/** Monitoring runs every 12 hours; a heartbeat older than this is stale. */
export const HEARTBEAT_STALE_HOURS = 13;
/** Before any live batch, a check must be at most this old. */
export const PRE_SEND_CHECK_MINUTES = 10;

export function assessDevice(h: DeviceHeartbeat | null, now: Date = new Date()): HealthAssessment {
  if (!h) {
    return { state: "unknown", level: "unknown", sendingAvailable: false, warnings: ["No health check has been received from the SMS phone."], critical: [], recommendPause: false, lastHeartbeatAt: null, stale: true };
  }
  const ageMs = now.getTime() - Date.parse(h.observed_at);
  const stale = !Number.isFinite(ageMs) || ageMs > HEARTBEAT_STALE_HOURS * 3_600_000;
  const warnings: string[] = [];
  const critical: string[] = [];
  const state: DeviceState = stale ? "unknown" : h.online === true ? "online" : h.online === false ? "offline" : "unknown";
  if (stale) warnings.push("The last health check is more than 13 hours old, so the phone's state is unknown.");
  if (state === "offline") critical.push("The SMS phone is offline.");
  if (!stale) {
    if (typeof h.battery_percent === "number") {
      if (h.battery_percent <= 10 && h.charging !== true) critical.push(`Battery critically low (${h.battery_percent}%) and not charging.`);
      else if (h.battery_percent <= 25 && h.charging !== true) warnings.push(`Battery low (${h.battery_percent}%) and not charging.`);
    } else warnings.push("Battery level not reported.");
    if (h.connectivity === "none") critical.push("The phone has no network connection.");
    else if (h.connectivity == null || h.connectivity === "unknown") warnings.push("Network connection not reported.");
    if (typeof h.signal_bars === "number" && h.signal_bars <= 1) warnings.push("Weak mobile signal.");
    if (h.sending_available === false) critical.push("The gateway reports that sending is unavailable.");
    if (typeof h.failed_last_hour === "number" && h.failed_last_hour >= 5) critical.push(`${h.failed_last_hour} messages failed in the last hour.`);
    if (typeof h.pending_messages === "number" && h.pending_messages > 50) warnings.push(`${h.pending_messages} messages are waiting on the phone.`);
  }
  const level: HealthLevel = state === "unknown" ? "unknown" : critical.length ? "critical" : warnings.length ? "warning" : "ok";
  const sendingAvailable = state === "online" && h.sending_available === true && critical.length === 0;
  return { state, level, sendingAvailable, warnings, critical, recommendPause: critical.length > 0, lastHeartbeatAt: h.observed_at, stale };
}

/**
 * Is there a fresh, explicit availability check to prepare a live batch? Only
 * a "pre_send" check from the last 10 minutes counts — the 12-hourly health
 * heartbeat never authorises sending, and stale or unknown state never does.
 */
export function freshAvailability(h: DeviceHeartbeat | null, now: Date = new Date()): { ok: boolean; reason?: string } {
  if (!h) return { ok: false, reason: "No availability check has been received from the SMS phone." };
  if (h.check_kind !== "pre_send") return { ok: false, reason: "Run a fresh availability check before sending (the routine health check doesn't count)." };
  const age = now.getTime() - Date.parse(h.observed_at);
  if (!Number.isFinite(age) || age > PRE_SEND_CHECK_MINUTES * 60_000) return { ok: false, reason: `Run a fresh availability check (the last one is older than ${PRE_SEND_CHECK_MINUTES} minutes).` };
  const a = assessDevice(h, now);
  return a.sendingAvailable ? { ok: true } : { ok: false, reason: a.critical[0] ?? a.warnings[0] ?? "The SMS phone isn't available for sending." };
}
