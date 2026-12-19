import "server-only";
/**
 * Brevo Clean-up (server only, optional). Formerly labelled "NRR 07"; NRR 07 is now
 * the Make SMS Campaign Sender, so this scenario has no NRR number.
 *
 * After a client has been permanently deleted from NRR, the owner may ask a
 * Make.com scenario to remove the Brevo assets NRR created for that client:
 * the campaign lists recorded by NRR 05 and the unsent drafts recorded by
 * NRR 03. Nothing else: never contacts (they are shared across the Brevo
 * account), never sent or scheduled campaigns, never another client's lists.
 *
 * Results are reported per item exactly as Make.com confirms them; anything it
 * doesn't confirm is shown as unconfirmed, to be checked in Brevo by hand.
 * Unset MAKE_BREVO_CLEANUP_WEBHOOK_URL (or the legacy MAKE_NRR07_WEBHOOK_URL) = manual clean-up only.
 * Contract: docs/brevo-cleanup-contract.md.
 */

import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeCallResult, type ParseOutcome } from "./make-webhook";

export const BREVO_CLEANUP_ENV = "MAKE_BREVO_CLEANUP_WEBHOOK_URL";
/** Legacy name, still read so an existing setting keeps working. */
export const NRR07_ENV = "MAKE_NRR07_WEBHOOK_URL";
export const getNrr07WebhookUrl = (env: Record<string, string | undefined> = process.env) =>
  getMakeWebhookUrl(BREVO_CLEANUP_ENV, env) ?? getMakeWebhookUrl(NRR07_ENV, env);

export type CleanupOutcome = "deleted" | "not_found" | "skipped" | "failed";
export interface CleanupItemResult { type: "list" | "draft_campaign"; id: string; outcome: CleanupOutcome; detail: string | null }

export interface Nrr07Body {
  contract: "nrr07.brevo_cleanup.v1";
  cleanup_id: string;
  folder_name: string;
  lists: { list_id: string }[];
  draft_campaigns: { brevo_campaign_id: string }[];
  /** Fixed safety instructions for the scenario. */
  delete_contacts: false;
  delete_sent_or_scheduled_campaigns: false;
  delete_folder_only_if_empty: true;
}

export function buildNrr07Body(p: { cleanupId: string; folderName: string; listIds: string[]; draftIds: string[] }): Nrr07Body {
  return {
    contract: "nrr07.brevo_cleanup.v1",
    cleanup_id: p.cleanupId,
    folder_name: p.folderName,
    lists: p.listIds.map((list_id) => ({ list_id })),
    draft_campaigns: p.draftIds.map((brevo_campaign_id) => ({ brevo_campaign_id })),
    delete_contacts: false,
    delete_sent_or_scheduled_campaigns: false,
    delete_folder_only_if_empty: true,
  };
}

const OUTCOMES: CleanupOutcome[] = ["deleted", "not_found", "skipped", "failed"];

export function parseNrr07Response(text: string, cleanupId: string): ParseOutcome<CleanupItemResult[]> {
  if (!text.trim()) return { ok: false, code: "empty_response" };
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { ok: false, code: "invalid_json" }; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ok: false, code: "invalid_json" };
  const o = j as Record<string, unknown>;
  if (o.ok !== true || !Array.isArray(o.results)) return { ok: false, code: "missing_fields", missing: ["ok", "results"].filter((k) => k === "ok" ? o.ok !== true : !Array.isArray(o.results)) };
  if (o.cleanup_id !== undefined && o.cleanup_id !== cleanupId) return { ok: false, code: "missing_fields", missing: ["cleanup_id (does not match this request)"] };
  const results: CleanupItemResult[] = [];
  for (const r of o.results.slice(0, 500)) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const type = x.type === "list" || x.type === "draft_campaign" ? x.type : null;
    const id = typeof x.id === "string" || typeof x.id === "number" ? String(x.id) : null;
    const outcome = OUTCOMES.includes(x.outcome as CleanupOutcome) ? (x.outcome as CleanupOutcome) : null;
    if (!type || !id || !outcome) continue;
    results.push({ type, id, outcome, detail: typeof x.detail === "string" ? x.detail.slice(0, 200) : null });
  }
  return { ok: true, value: results };
}

export async function callNrr07(body: Nrr07Body, opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {}): Promise<MakeCallResult<CleanupItemResult[]>> {
  const url = getNrr07WebhookUrl(opts.env);
  if (!url) return { ok: false, code: "not_configured", durationMs: 0 };
  return callMakeWebhook(body, {
    url, env: opts.env, fetchImpl: opts.fetchImpl, timeoutMs: MAKE_TIMEOUT_MS,
    parse: (t) => parseNrr07Response(t, body.cleanup_id),
  });
}
