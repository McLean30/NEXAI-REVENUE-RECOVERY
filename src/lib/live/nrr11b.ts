/**
 * NRR 11B — Personalised Follow-up Review (Make 9340728): ADVISORY drafts only.
 *
 * The dashboard is the scheduler and the authority for eligibility, state,
 * approval, claims, limits, channel permission, dispatch and cancellation.
 * NRR 11B (which asks NRR 11 for eligibility) is used, if at all, ON DEMAND to
 * suggest draft text for customers the dashboard already considers due. It is
 * never scheduled and never dispatches.
 *
 * Request (request_json, JSON text):
 *   { request_id, client_id, sequence_id, step_no, channel, kind: "follow_up", body,
 *     customers: [{ customer_id, personalisation_json }] }   ← dashboard-eligible only
 * Response (result_json, JSON text or object):
 *   { request_id, results: [{ customer_id, status, draft?, reason?, source_id? }] }
 *   status: draft_for_review | needs_review | stopped_reply_received | suppressed | not_due | duplicate
 *
 * reconcileNrr11b() merges the answer with the dashboard's own state, which
 * always wins; disagreements are shown, never acted on.
 */
import { aiDraftProblems, personalisationJson, type VerifiedContext } from "@/lib/personalisation/render";
import { outputObject, type RunResult } from "./make-run";

export const NRR11B_STATUSES = ["draft_for_review", "needs_review", "stopped_reply_received", "suppressed", "not_due", "duplicate"] as const;
export type Nrr11bStatus = (typeof NRR11B_STATUSES)[number];
export interface Nrr11bItem { customer_id: string; status: Nrr11bStatus; draft: string | null; reason: string | null; source_id: string | null }

export function buildNrr11bRequest(i: { requestId: string; clientId: string; sequenceId: string; stepNo: number; channel: "email" | "sms"; body: string; due: VerifiedContext[] }) {
  const customers = i.due.filter((c) => c.ok && c.client_id === i.clientId.toLowerCase()).map((c) => ({ customer_id: c.customer_id, personalisation_json: JSON.stringify(personalisationJson(c)) }));
  return { request_json: JSON.stringify({ request_id: i.requestId, client_id: i.clientId, sequence_id: i.sequenceId, step_no: i.stepNo, channel: i.channel, kind: "follow_up", body: i.body, customers }) };
}

/** Parse result_json; malformed entries are dropped (and counted). */
export function parseNrr11b(run: RunResult, requestId: string): { ok: true; items: Nrr11bItem[]; dropped: number } | { ok: false; reason: string } {
  if (run.kind !== "finished") return { ok: false, reason: "NRR 11B didn't finish; no drafts were used." };
  const o = outputObject(run.outputs, "result_json");
  if (!o) return { ok: false, reason: "NRR 11B returned no readable result_json." };
  if (o.request_id !== requestId) return { ok: false, reason: "NRR 11B answered for a different request." };
  const list = Array.isArray(o.results) ? o.results : [];
  const items: Nrr11bItem[] = []; let dropped = 0;
  for (const r of list.slice(0, 500)) {
    const x = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
    const status = x.status as Nrr11bStatus;
    if (typeof x.customer_id !== "string" || !(NRR11B_STATUSES as readonly string[]).includes(String(status))) { dropped++; continue; }
    items.push({ customer_id: x.customer_id.toLowerCase(), status, draft: typeof x.draft === "string" && x.draft.trim() ? x.draft.trim().slice(0, 4000) : null,
      reason: typeof x.reason === "string" ? x.reason.slice(0, 300) : null, source_id: typeof x.source_id === "string" ? x.source_id.slice(0, 120) : null });
  }
  return { ok: true, items, dropped };
}

export type FollowupDisplay = "awaiting_review" | "held" | "cancelled" | "rejected" | "not_due" | "duplicate";
export interface DashboardFollowupState { eligible: boolean; reason: string | null; ctx: VerifiedContext | null }
export interface ReconciledFollowup { customer_id: string; display: FollowupDisplay; reason: string; draft: string | null; decidedBy: "dashboard" | "nrr11b" }

const CANCEL = /respond|repl(y|ied)|stopped|opt|book|declin|complain|emergenc|cancel/i;

/** The dashboard's state always wins; NRR 11B can only add a checked draft or a reason to look closer. */
export function reconcileNrr11b(items: Nrr11bItem[], dashboard: Map<string, DashboardFollowupState>, core: string): ReconciledFollowup[] {
  const out: ReconciledFollowup[] = [];
  for (const it of items) {
    const d = dashboard.get(it.customer_id);
    if (!d) { out.push({ customer_id: it.customer_id, display: "rejected", reason: "Not in this sequence's audience: ignored.", draft: null, decidedBy: "dashboard" }); continue; }
    if (!d.eligible) {
      out.push({ customer_id: it.customer_id, display: d.reason && CANCEL.test(d.reason) ? "cancelled" : "held", reason: d.reason ?? "Not eligible now.", draft: null, decidedBy: "dashboard" });
      continue;
    }
    switch (it.status) {
      case "stopped_reply_received":
      case "suppressed":
        out.push({ customer_id: it.customer_id, display: "held", draft: null, decidedBy: "nrr11b",
          reason: `NRR 11B reported "${it.status.replace(/_/g, " ")}" but the dashboard has no record of it: check the conversation before approving.` });
        break;
      case "not_due": out.push({ customer_id: it.customer_id, display: "not_due", reason: it.reason ?? "NRR 11B says this step isn't due.", draft: null, decidedBy: "nrr11b" }); break;
      case "duplicate": out.push({ customer_id: it.customer_id, display: "duplicate", reason: it.reason ?? "NRR 11B saw a duplicate request.", draft: null, decidedBy: "nrr11b" }); break;
      case "needs_review": out.push({ customer_id: it.customer_id, display: "held", reason: it.reason ?? "NRR 11B asked for review.", draft: null, decidedBy: "nrr11b" }); break;
      case "draft_for_review": {
        const ctx = d.ctx;
        const expected = ctx?.history?.source_id ?? ctx?.source_id;
        const problem = !ctx || !ctx.ok ? "The customer's facts aren't verified." : !it.draft ? "No draft text." : it.source_id !== expected ? "The draft cites a different source record." : aiDraftProblems(it.draft, ctx, core);
        out.push(problem ? { customer_id: it.customer_id, display: "rejected", reason: `NRR 11B draft rejected: ${problem}`, draft: null, decidedBy: "dashboard" }
          : { customer_id: it.customer_id, display: "awaiting_review", reason: "Draft ready for a person to approve.", draft: it.draft, decidedBy: "nrr11b" });
        break;
      }
    }
  }
  return out;
}
