/**
 * The SMS phone's availability, as the database classifies it (nrr_private.sms_gateway_state).
 * One answer for SMS campaigns, individual replies and follow-ups. Only "ready" allows a send.
 */
export type GatewayStateName = "ready" | "restricted" | "offline" | "unknown";

export interface GatewayState {
  ok: boolean; state?: GatewayStateName; code?: string; reason?: string;
  checked_at?: string | null; last_seen?: string | null; evidence_at?: string | null; evidence_source?: "heartbeat" | "inbound_sms" | "delivery_report" | null;
  window_minutes?: number; offline_after_minutes?: number; heartbeat_interval_minutes?: number | null; warnings?: string[];
}

export const GATEWAY_LABEL: Record<GatewayStateName, string> = {
  ready: "Connected and ready",
  restricted: "Connected, but can't send",
  offline: "Offline",
  unknown: "Status unknown",
};

/** Codes a fresh NRR 09C check can resolve. Anything else (offline, restricted, contradictory) needs the phone or an owner, not another check. */
const RECHECKABLE = new Set(["no_check", "stale_check", "not_live_check"]);
export const needsFreshCheck = (s: GatewayState | null | undefined): boolean => !!s && !s.ok && RECHECKABLE.has(String(s.code ?? ""));

export function gatewayState(s: GatewayState | null | undefined): GatewayStateName {
  if (!s) return "unknown";
  if (s.state === "ready" || s.state === "restricted" || s.state === "offline" || s.state === "unknown") return s.ok ? s.state : s.state === "ready" ? "unknown" : s.state;
  return s.ok ? "ready" : "unknown";
}

/** One line for the dashboard: the state, then why. */
export function gatewaySummary(s: GatewayState | null | undefined): string {
  if (!s) return "Not checked.";
  const name = gatewayState(s);
  if (name === "ready") {
    const w = (s.warnings ?? []).filter(Boolean);
    return `${GATEWAY_LABEL.ready}.${s.heartbeat_interval_minutes ? ` Heartbeat every ${s.heartbeat_interval_minutes} minutes.` : ""}${w.length ? ` ${w.join(" ")}` : ""}`;
  }
  return `${GATEWAY_LABEL[name]}: ${s.reason ?? "no reason given."}`;
}
