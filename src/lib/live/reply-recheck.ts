import "server-only";
/**
 * Read-only late confirmation of UNCERTAIN Microsoft 365 replies (NRR 13).
 *
 * For each uncertain reply the database says is due (bounded: at most six
 * checks, backing off from 5 minutes to 24 hours; none while email replies are
 * paused), we READ the ORIGINAL Make execution again with
 * GET /scenarios/{id}/executions/{executionId}. We never call the run endpoint,
 * never start a new execution and never resend.
 *
 * A reply becomes "accepted" only when that execution's output has the same
 * request_id, status "sent", simulation false, sent_count exactly 1, and both
 * outgoing identifiers (provider_message_id and internet_message_id). The
 * database then checks those identifiers aren't the customer's incoming email
 * or another reply's, and never changes a reply an owner has reconciled.
 * Everything else leaves the reply uncertain for an owner.
 *
 * Limitation: an execution that already FINISHED with pending_verification will
 * answer the same on every read. Only an execution that was still running at
 * the first timeout can produce new information this way. See
 * docs/pilot-corrections.md for the optional read-only NRR 13V verification.
 */
import { randomUUID } from "node:crypto";
import { getExecution, makeApiConfig, type ExecutionOutcome } from "@/lib/integrations/make-api";
import { liveConfig } from "./config";
import { outputObject } from "./make-run";
import type { ServiceDb } from "./service-db";

export type LateResult =
  | { outcome: "confirmed"; providerMessageId: string; internetMessageId: string; detail: string }
  | { outcome: "still_unknown" | "not_sent_reported"; detail: string };

const NOT_SENT = new Set(["simulated", "original_not_found", "not_approved", "live_disabled", "live_locked", "validation_failed", "sender_mismatch", "conversation_mismatch", "recipient_mismatch", "missing_fields"]);

/** Strict reading of a re-read execution. Anything short of full proof is "still_unknown". */
export function interpretLateExecution(ex: ExecutionOutcome, requestId: string): LateResult {
  if (ex.kind === "running") return { outcome: "still_unknown", detail: "The original execution is still running." };
  if (ex.kind === "unavailable") return { outcome: "still_unknown", detail: "Make's execution record couldn't be read just now." };
  if (ex.kind === "not_found") return { outcome: "still_unknown", detail: "Make no longer has the execution record." };
  if (ex.kind === "failed") return { outcome: "still_unknown", detail: `The execution ended with an error (${ex.error.message.slice(0, 120)}): it may have sent before failing.` };
  const o = outputObject(ex.outputs, "nrr13_response");
  if (!o) return { outcome: "still_unknown", detail: "The execution has no readable NRR 13 output." };
  if (o.request_id !== requestId) return { outcome: "still_unknown", detail: "The execution's request_id doesn't match this reply." };
  const status = String(o.status ?? "").toLowerCase();
  const sentCount = typeof o.sent_count === "number" ? o.sent_count : typeof o.sent_count === "string" && /^\d+$/.test(o.sent_count) ? Number(o.sent_count) : null;
  const simulated = o.simulation === true || o.simulation === "true";
  const pid = typeof o.provider_message_id === "string" ? o.provider_message_id.trim() : "";
  const imid = typeof o.internet_message_id === "string" ? o.internet_message_id.trim() : "";
  if (status === "sent" && !simulated && o.simulation !== undefined && sentCount === 1 && pid && imid) {
    return { outcome: "confirmed", providerMessageId: pid.slice(0, 300), internetMessageId: imid.slice(0, 300), detail: "Original execution: sent, sent_count 1, both identifiers." };
  }
  if (NOT_SENT.has(status) && sentCount === 0) return { outcome: "not_sent_reported", detail: `Original execution reports ${status} with sent_count 0.` };
  return { outcome: "still_unknown", detail: `Original execution: status ${status || "none"}, sent_count ${sentCount ?? "missing"}${pid ? "" : ", no provider_message_id"}${imid ? "" : ", no internet_message_id"}.` };
}

export interface RecheckReport { acquired: boolean; checked: number; confirmed: number; stillUnknown: number; notSentReported: number; errors: string[] }

/**
 * One bounded pass. With dispatchId, checks that one reply now (an owner's
 * "Recheck now"); it still counts towards the bound and is still read-only.
 */
export async function runReplyRecheck(db: ServiceDb, opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; dispatchId?: string; trigger?: "schedule" | "manual" } = {}): Promise<RecheckReport> {
  const env = opts.env ?? process.env;
  const cfg = liveConfig(env);
  const make = makeApiConfig(env);
  const rep: RecheckReport = { acquired: false, checked: 0, confirmed: 0, stillUnknown: 0, notSentReported: 0, errors: [] };
  if (!cfg.secret || !make || !cfg.email.scenarioId) { rep.errors.push("Late confirmation needs NRR_INTEGRATION_DB_SECRET and the Make API."); return rep; }
  const holder = randomUUID();
  const { data: lease, error } = await db.rpc("nrr_worker_begin", { p_secret: cfg.secret, p_worker: "reply_recheck", p_holder: holder, p_trigger: opts.trigger ?? "manual", p_ttl_seconds: 120 });
  if (error || !lease?.acquired) { if (error) rep.errors.push(error.message?.slice(0, 200) ?? "lease"); return rep; }
  rep.acquired = true;
  let status = "succeeded";
  try {
    const { data: due, error: de } = await db.rpc("nrr_reply_recheck_due", { p_secret: cfg.secret, p_limit: 20, p_dispatch_id: opts.dispatchId ?? null });
    if (de) throw new Error(de.message);
    for (const r of (due ?? []) as { dispatch_id: string; request_id: string; execution_id: string }[]) {
      const ex = await getExecution(make, cfg.email.scenarioId, r.execution_id, { fetchImpl: opts.fetchImpl });
      const res = interpretLateExecution(ex, r.request_id);
      const { error: re } = await db.rpc("nrr_reply_recheck_result", {
        p_secret: cfg.secret, p_dispatch_id: r.dispatch_id, p_request_id: r.request_id, p_outcome: res.outcome,
        p_provider_message_id: res.outcome === "confirmed" ? res.providerMessageId : null, p_internet_message_id: res.outcome === "confirmed" ? res.internetMessageId : null, p_detail: res.detail,
      });
      rep.checked++;
      if (re) rep.errors.push(re.message?.slice(0, 200) ?? "record");
      else if (res.outcome === "confirmed") rep.confirmed++; else if (res.outcome === "not_sent_reported") rep.notSentReported++; else rep.stillUnknown++;
    }
    if (rep.errors.length) status = "partial";
  } catch (e) {
    status = "failed"; rep.errors.push(e instanceof Error ? e.message.slice(0, 200) : "recheck error");
  } finally {
    await db.rpc("nrr_worker_end", { p_secret: cfg.secret, p_worker: "reply_recheck", p_holder: holder, p_run_id: lease.run_id, p_status: status, p_result: { ...rep, errors: undefined }, p_error: rep.errors[0] ?? null });
  }
  return rep;
}
