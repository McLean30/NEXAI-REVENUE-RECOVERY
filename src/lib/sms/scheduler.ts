import "server-only";
/**
 * Scheduled SMS jobs. Each claim runs at most ONE batch through the normal
 * path (runBatch), which re-checks eligibility, suppression, device health,
 * both daily limits, quiet hours and the controls immediately before
 * execution. The database skips a job whose approval changed since it was
 * scheduled, and allows one live job per campaign.
 *
 * AUTOMATIC EXECUTION IS NOT ENABLED: there is no cron route. A job runs only
 * when an owner/admin presses "Run due job now" (their session and
 * permissions apply). Unattended execution needs a dedicated service identity
 * for the database functions, which is deliberately not built yet.
 */

import { runBatch, type BatchRunResult } from "./run-batch";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

export type ScheduleRun =
  | { ran: false; reason: string }
  | { ran: true; outcome: BatchRunResult["outcome"]; next: "completed" | "scheduled" | "failed"; message?: string };

export async function runDueSchedule(supabase: Sb, scheduleId: string): Promise<ScheduleRun> {
  const { data: claim, error } = await supabase.rpc("nrr_sms_claim_schedule", { p_schedule_id: scheduleId });
  if (error) return { ran: false, reason: error.message ?? "claim_failed" };
  const c = claim as { claimed: boolean; reason?: string; sms_campaign_id?: string };
  if (!c.claimed) return { ran: false, reason: c.reason ?? "not_claimed" };
  let next: "completed" | "scheduled" | "failed";
  let outcome: BatchRunResult["outcome"] = "failed";
  let message: string | undefined;
  try {
    const r = await runBatch(supabase, c.sms_campaign_id!, { scheduleId });
    if (!r.ok) { next = "failed"; message = r.dbError?.message ?? r.message; }
    else {
      outcome = r.data.outcome;
      next = outcome === "done" ? "completed" : outcome === "uncertain" || outcome === "failed" || outcome === "rejected" || outcome === "disabled" ? "failed" : "scheduled";
    }
  } catch {
    next = "failed";
    message = "unexpected_error";
  }
  await supabase.rpc("nrr_sms_finish_schedule", { p_schedule_id: scheduleId, p_status: next, p_result: { outcome, ...(message ? { message: message.slice(0, 200) } : {}) } });
  return { ran: true, outcome, next, ...(message ? { message } : {}) };
}
