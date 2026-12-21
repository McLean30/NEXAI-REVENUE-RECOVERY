/**
 * NRR 09C — on-demand pre-send device check (Make scenario 9339212).
 * Input:  { request_id, device_id, check_kind: "pre_send" }
 * Output fields (as currently returned): health_json, check_kind, health_status,
 *   device_id, checked_at, last_seen, online, sending_available, simulation_mode.
 * The 12-hour NRR 09B heartbeat is separate and never authorises a live send.
 * The database (nrr_sms_record_presend / presend_state) applies the rule:
 * fresh within 10 minutes, same device, pre_send, online, sending available,
 * healthy, not simulated, and a phone heartbeat (last_seen) within 10 minutes.
 */
import type { RunResult } from "./make-run";

export interface PresendResult {
  device_id: string | null; check_kind: string | null; health_status: string | null; checked_at: string | null; last_seen: string | null;
  online: boolean | null; sending_available: boolean | null; simulation_mode: boolean | null;
}

const bool = (v: unknown): boolean | null => (v === true || v === "true" ? true : v === false || v === "false" ? false : null);
const str = (v: unknown, max = 100): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** Read the scenario outputs. Top-level fields win; health_json (object or text) fills gaps. */
export function parseNrr09c(outputs: Record<string, unknown> | null): PresendResult | null {
  if (!outputs) return null;
  let h: Record<string, unknown> = {};
  const raw = outputs.health_json;
  if (typeof raw === "string") { try { const p = JSON.parse(raw); if (p && typeof p === "object") h = p; } catch { /* ignore */ } }
  else if (raw && typeof raw === "object") h = raw as Record<string, unknown>;
  const pick = (k: string) => (outputs[k] !== undefined && outputs[k] !== null && outputs[k] !== "" ? outputs[k] : h[k]);
  const r: PresendResult = {
    device_id: str(pick("device_id")), check_kind: str(pick("check_kind"), 40), health_status: str(pick("health_status"), 40)?.toLowerCase() ?? null,
    checked_at: str(pick("checked_at"), 40), last_seen: str(pick("last_seen"), 40), online: bool(pick("online")), sending_available: bool(pick("sending_available")),
    simulation_mode: bool(pick("simulation_mode")),
  };
  return r.device_id || r.checked_at ? r : null;
}

export function presendFromRun(run: RunResult): { ok: true; result: PresendResult } | { ok: false; reason: string } {
  if (run.kind === "not_started") return { ok: false, reason: run.reason === "already_running" ? "A device check is already running. Try again in a minute." : `NRR 09C didn't start (${run.reason}).` };
  if (run.kind === "uncertain" || run.kind === "pending") return { ok: false, reason: "NRR 09C didn't answer in time. Run the check again." };
  if (run.kind === "failed") return { ok: false, reason: "NRR 09C reported an error." };
  const r = parseNrr09c(run.outputs);
  return r ? { ok: true, result: r } : { ok: false, reason: "NRR 09C's answer couldn't be read." };
}
