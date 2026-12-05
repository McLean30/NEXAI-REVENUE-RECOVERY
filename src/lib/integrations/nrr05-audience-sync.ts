import "server-only";
/**
 * NRR 05 – Brevo Audience Sync (server only).
 *
 * After the owner reviews a segment campaign and confirms, the dashboard sends
 * that campaign's reviewed recipients (verified eligible, not excluded, not
 * suppressed, one per email address) to a Make.com scenario that puts them in
 * the campaign's OWN Brevo contact list (one folder per client, one list per
 * campaign).
 *
 * - This is the only NRR call that carries contact details. It never goes to
 *   an AI module; NRR 01 and NRR 02 remain aggregate-only.
 * - The scenario must never send or schedule anything and must never change a
 *   Brevo campaign; the body says so explicitly.
 * - The webhook URL comes from MAKE_NRR05_WEBHOOK_URL (https://*.make.com only)
 *   and the optional MAKE_WEBHOOK_API_KEY header, as for NRR 01–04.
 * Contract: docs/nrr05-audience-sync-contract.md.
 */

import { callMakeWebhook, getMakeWebhookUrl, MAKE_TIMEOUT_MS, type MakeCallResult, type ParseOutcome } from "./make-webhook";
import type { AudienceRow } from "@/lib/segmentation/audience";

export const NRR05_ENV = "MAKE_NRR05_WEBHOOK_URL";
/** Upper bound per sync; matches the segmentation loader. */
export const MAX_SYNC_RECIPIENTS = 10_000;

export const getNrr05WebhookUrl = (env: Record<string, string | undefined> = process.env) => getMakeWebhookUrl(NRR05_ENV, env);

export interface Nrr05Body {
  contract: "nrr05.audience_sync.v1";
  sync_id: string;
  /** "create_list" the first time; "replace_list" to make an existing list match exactly. */
  list_action: "create_list" | "replace_list";
  brevo_list_id: number | null;
  list_name: string;
  folder_name: string;
  client_id: string;
  campaign_id: string;
  segment_id: string;
  contact_count: number;
  /** Shaped for Brevo's contact import (jsonBody). */
  contacts: { email: string; attributes: { FIRSTNAME: string; LASTNAME: string } }[];
  /** Fixed safety instructions for the scenario. */
  send_emails: false;
  schedule_emails: false;
  modify_campaigns: false;
}

export function buildNrr05Body(p: {
  syncId: string; brevoListId: number | null; listName: string; folderName: string;
  clientId: string; campaignId: string; segmentId: string; recipients: readonly AudienceRow[];
}): Nrr05Body {
  return {
    contract: "nrr05.audience_sync.v1",
    sync_id: p.syncId,
    list_action: p.brevoListId ? "replace_list" : "create_list",
    brevo_list_id: p.brevoListId,
    list_name: p.listName,
    folder_name: p.folderName,
    client_id: p.clientId,
    campaign_id: p.campaignId,
    segment_id: p.segmentId,
    contact_count: p.recipients.length,
    contacts: p.recipients.map((r) => ({ email: r.email, attributes: { FIRSTNAME: r.first_name ?? "", LASTNAME: r.last_name ?? "" } })),
    send_emails: false,
    schedule_emails: false,
    modify_campaigns: false,
  };
}

export interface Nrr05Result { brevoListId: number; listName: string | null; contactsReceived: number | null }

/** Make.com must answer with the list it used. Anything else is treated as a failure. */
export function parseNrr05Response(text: string, expected: { syncId: string; brevoListId: number | null }): ParseOutcome<Nrr05Result> {
  if (!text.trim()) return { ok: false, code: "empty_response" };
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { ok: false, code: "invalid_json" }; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ok: false, code: "invalid_json" };
  const o = j as Record<string, unknown>;
  const missing: string[] = [];
  const id = typeof o.brevo_list_id === "string" && /^\d{1,12}$/.test(o.brevo_list_id) ? Number(o.brevo_list_id) : o.brevo_list_id;
  if (o.ok !== true) missing.push("ok");
  if (!Number.isSafeInteger(id) || (id as number) <= 0) missing.push("brevo_list_id");
  if (o.sync_id !== undefined && o.sync_id !== expected.syncId) missing.push("sync_id (does not match this request)");
  if (missing.length) return { ok: false, code: "missing_fields", missing };
  // Re-syncing must reuse the campaign's own list, never another one.
  if (expected.brevoListId && id !== expected.brevoListId) return { ok: false, code: "missing_fields", missing: ["brevo_list_id (a different list was used)"] };
  const received = typeof o.contacts_received === "number" && Number.isSafeInteger(o.contacts_received) && o.contacts_received >= 0 ? o.contacts_received : null;
  const name = typeof o.list_name === "string" && o.list_name.trim() ? o.list_name.trim().slice(0, 200) : null;
  return { ok: true, value: { brevoListId: id as number, listName: name, contactsReceived: received } };
}

export async function callNrr05(body: Nrr05Body, opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<MakeCallResult<Nrr05Result>> {
  const url = getNrr05WebhookUrl(opts.env);
  if (!url) return { ok: false, code: "not_configured", durationMs: 0 };
  return callMakeWebhook(body, {
    url, env: opts.env, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs ?? MAKE_TIMEOUT_MS,
    parse: (t) => parseNrr05Response(t, { syncId: body.sync_id, brevoListId: body.brevo_list_id }),
  });
}
