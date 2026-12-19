"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canDeleteClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isMissingSchema } from "@/lib/data/segments";
import { buildNrr07Body, callNrr07, getNrr07WebhookUrl } from "@/lib/integrations/nrr07-brevo-cleanup";
import {
  brevoAssetsFrom, brevoItemReports, summaryFromRpc, type ClientDeletionReport, type ClientDeletionSummary,
} from "@/lib/clients/deletion";

/*
 * Permanent client deletion (LIVE mode, owner/admin only).
 *  1. The summary shows what would be removed (counts, totals, Brevo items).
 *  2. Deletion runs in ONE database transaction (nrr_delete_client): either
 *     every record of that client is removed or nothing changes. The database
 *     re-checks the role and the typed business name.
 *  3. Only after that succeeds, and only if the owner asked and the Brevo clean-up scenario is
 *     configured, Make.com is asked to remove the NRR-created Brevo lists and
 *     unsent drafts. Each Brevo item is reported exactly as Make.com confirms it.
 */

export type DeletionActionResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

async function authorise() {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (!canDeleteClients(access.staff.role)) return fail("forbidden", "Only the owner or an admin can delete a client.");
  return { ok: true as const };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string) {
  if (isMissingSchema(error)) return fail("not_ready", "Client deletion needs a database update that hasn't been applied yet. Nothing was deleted.");
  if (error?.code === "42501") return fail("forbidden", "Only the owner or an admin can delete a client.");
  if (error?.code === "P0002") return fail("not_found", "This client no longer exists. It may already have been deleted.");
  if (error?.code === "22023") return fail("name_mismatch", "The business name doesn't match, so nothing was deleted.");
  if (error?.code === "P0001" && error.message) return fail("refused", error.message);
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** What deleting this client would remove. Owner/admin only. */
export async function getClientDeletionSummaryAction(clientId: unknown): Promise<DeletionActionResult<ClientDeletionSummary>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof clientId !== "string" || !isUuid(clientId)) return fail("not_found", "That client wasn't found.");
  const supabase = (await createSupabaseServerClient()) as Db;
  const { data, error } = await supabase.rpc("nrr_client_deletion_summary", { p_client_id: clientId });
  if (error) return dbFail(error, "Couldn't load what would be deleted. Nothing was changed.");
  const summary = summaryFromRpc(data, getNrr07WebhookUrl() !== null);
  if (!summary) return fail("not_found", "This client no longer exists. It may already have been deleted.");
  return { ok: true, data: summary };
}

const deleteSchema = z.object({
  clientId: z.string().refine(isUuid),
  confirmName: z.string().max(300),
  cleanupBrevo: z.boolean(),
}).strict();

/** Permanently delete the client and all of its NRR records. Owner/admin only. */
export async function deleteClientAction(input: unknown): Promise<DeletionActionResult<ClientDeletionReport>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = deleteSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Type the business name to confirm. Nothing was deleted.");
  const { clientId, confirmName, cleanupBrevo } = parsed.data;
  const supabase = (await createSupabaseServerClient()) as Db;
  const { data, error } = await supabase.rpc("nrr_delete_client", { p_client_id: clientId, p_confirm_name: confirmName });
  if (error) return dbFail(error, "The client couldn't be deleted. Nothing was changed.");

  // From here the NRR data is gone: refresh every page that showed it.
  revalidatePath("/", "layout");
  const result = (data ?? {}) as Record<string, unknown>;
  const businessName = String(result.business_name ?? "");
  const assets = brevoAssetsFrom(result.brevo, businessName);
  const deleted = Object.fromEntries(Object.entries((result.counts ?? {}) as Record<string, unknown>).map(([k, v]) => [k, Number(v) || 0]));
  const hasBrevo = assets.lists.length + assets.drafts.length > 0;

  let cleanup: ClientDeletionReport["brevo"]["cleanup"] = !hasBrevo ? "none_needed" : !cleanupBrevo ? "not_requested" : getNrr07WebhookUrl() ? "requested" : "not_configured";
  let confirmed: Parameters<typeof brevoItemReports>[1] = null;
  if (cleanup === "requested") {
    const call = await callNrr07(buildNrr07Body({
      cleanupId: crypto.randomUUID(), folderName: assets.folderName,
      listIds: assets.lists.map((l) => l.listId), draftIds: assets.drafts.map((d) => d.brevoCampaignId),
    }));
    if (call.ok) confirmed = call.data;
    else cleanup = "failed";
  }
  return {
    ok: true,
    data: { businessName, deleted, brevo: { cleanup, folderName: assets.folderName, items: brevoItemReports(assets, confirmed) } },
  };
}
