/**
 * LOCAL follow-up worker (simulation only). For each ACTIVE sequence the
 * signed-in operator can manage it evaluates enrolments, then claims each due
 * step with a fresh claim key. The database rechecks every protection at claim
 * and records one attempt per step, so running this twice, or alongside a
 * person clicking, never duplicates anything. Real dispatch is refused by the
 * database (followup_config.dispatch_enabled = false); this worker never asks
 * for it. There is no scheduler: run it by hand (or from a disabled cron entry,
 * see docs/conversations-and-followups.md).
 */
import { randomUUID } from "node:crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface WorkerReport { sequences: number; evaluated: number; claimed: number; notSent: { enrolmentId: string; reason: string }[]; errors: string[] }

export async function runFollowupWorker(db: Db, opts: { clientId?: string; maxClaims?: number } = {}): Promise<WorkerReport> {
  const report: WorkerReport = { sequences: 0, evaluated: 0, claimed: 0, notSent: [], errors: [] };
  let q = db.from("nrr_followup_sequences").select("id").eq("status", "active");
  if (opts.clientId) q = q.eq("client_id", opts.clientId);
  const { data: seqs, error } = await q;
  if (error) { report.errors.push(error.message ?? "Couldn't list sequences"); return report; }
  for (const s of (seqs ?? []) as { id: string }[]) {
    report.sequences++;
    const { data: ev, error: ee } = await db.rpc("nrr_followup_evaluate", { p_sequence_id: s.id, p_dry_run: false });
    if (ee) { report.errors.push(ee.message ?? "Evaluation failed"); continue; }
    const due = ((ev?.items ?? []) as { enrolment_id: string; step: number; to: string }[]).filter((i) => i.to === "due");
    report.evaluated += (ev?.items ?? []).length;
    for (const item of due) {
      if (opts.maxClaims !== undefined && report.claimed >= opts.maxClaims) return report;
      const { data: c, error: ce } = await db.rpc("nrr_followup_claim", { p_enrolment_id: item.enrolment_id, p_step_no: item.step, p_claim_key: `worker-${randomUUID()}`, p_simulate: true });
      if (ce) { report.errors.push(ce.message ?? "Claim failed"); continue; }
      if (c?.status === "simulated") report.claimed++;
      else report.notSent.push({ enrolmentId: item.enrolment_id, reason: String(c?.reason ?? c?.status ?? "not sent") });
    }
  }
  return report;
}
