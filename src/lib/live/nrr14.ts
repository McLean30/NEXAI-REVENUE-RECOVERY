/**
 * NRR 14 — Personalised Message Drafts (Make 9340655, on-demand, review-only).
 *
 * Inputs (scenario inputs, as the scenario has them now):
 *   client_id, customer_id, personalisation_json (JSON TEXT), channel (email|sms),
 *   kind (campaign|follow_up|reply), body (the core message)
 * Output: result_json (JSON text or object)
 *   { status: "draft_for_review", requires_human_review: true, draft, source_id }
 *   { status: "needs_review", reason, draft: "", requires_human_review: true }
 *
 * The dashboard stays authoritative: personalisation_json is built only from the
 * database's verified context ("verified" is our decision), a customer without
 * verified facts never costs a Make run, and every NRR 14 draft is re-checked
 * here (identity, source id, placeholders, quote vs completed work, prices,
 * dates, bookings, duplicate greetings/signatures). A draft is never sent: it
 * goes into the normal draft → human approval flow.
 */
import type { MakeApiConfig } from "@/lib/integrations/make-api";
import { aiDraftProblems, composeDraft, personalisationJson, type DraftInput, type DraftResult, type VerifiedContext } from "@/lib/personalisation/render";
import { outputObject, runAndWait, type RunResult } from "./make-run";

export const NRR14_SCENARIO_ID = 9340655;

export interface Nrr14Request {
  client_id: string;
  customer_id: string;
  personalisation_json: string;
  channel: "email" | "sms";
  kind: "campaign" | "follow_up" | "reply";
  body: string;
}

export function buildNrr14Request(ctx: VerifiedContext, channel: Nrr14Request["channel"], kind: Nrr14Request["kind"], body: string): Nrr14Request {
  return { client_id: ctx.client_id, customer_id: ctx.customer_id, personalisation_json: JSON.stringify(personalisationJson(ctx)), channel, kind, body: body.trim().slice(0, 4000) };
}

const needs = (reason: string): DraftResult => ({ status: "needs_review", requires_human_review: true, reason: reason.slice(0, 300), draft: "", provider: "nrr14" });

/** Read NRR 14's answer and re-check it against the verified context. */
export function interpretNrr14(run: RunResult, ctx: VerifiedContext, core: string): DraftResult {
  if (run.kind !== "finished") return needs(run.kind === "not_started" ? "NRR 14 couldn't be started." : "NRR 14 didn't finish cleanly; no draft was used.");
  const o = outputObject(run.outputs, "result_json");
  if (!o) return needs("NRR 14 returned no readable result_json.");
  const status = String(o.status ?? "");
  if (status === "needs_review") return needs(typeof o.reason === "string" && o.reason.trim() ? `NRR 14: ${o.reason.trim()}` : "NRR 14 asked for review.");
  if (status !== "draft_for_review") return needs(`NRR 14 returned an unknown status "${status.slice(0, 40)}".`);
  if (o.requires_human_review !== true) return needs("NRR 14's draft wasn't marked for human review.");
  const draft = typeof o.draft === "string" ? o.draft.trim() : "";
  if (!draft || draft.length > 4000) return needs("NRR 14 returned an empty or oversized draft.");
  const expectedSource = ctx.history?.source_id ?? ctx.source_id;
  if (o.source_id !== expectedSource) return needs("NRR 14's draft cites a different source record.");
  const p = aiDraftProblems(draft, ctx, core);
  if (p) return needs(`NRR 14's draft failed a check: ${p}`);
  return { status: "draft_for_review", requires_human_review: true, draft, source_id: expectedSource, provider: "nrr14" };
}

/**
 * Personalised draft for review. Deterministic by default (no Make credits);
 * NRR 14 only when enabled AND the customer's facts are verified.
 */
export async function personalisedDraft(input: DraftInput, nrr14: { cfg: MakeApiConfig; scenarioId: number } | null,
  opts: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; waitMs?: number } = {}): Promise<DraftResult> {
  const local = composeDraft(input);
  if (!nrr14 || local.status !== "draft_for_review" || !input.ctx) return local;
  const run = await runAndWait(nrr14.cfg, nrr14.scenarioId, buildNrr14Request(input.ctx, input.channel, input.kind, input.core) as unknown as Record<string, unknown>,
    { fetchImpl: opts.fetchImpl, sleep: opts.sleep, waitMs: opts.waitMs ?? 30_000 });
  const r = interpretNrr14(run, input.ctx, input.core);
  // An NRR 14 problem never blocks the person: the checked deterministic draft is offered instead, labelled.
  return r.status === "draft_for_review" ? r : { ...local, provider: "deterministic" };
}
