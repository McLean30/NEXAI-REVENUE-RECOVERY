"use server";

import { revalidatePath } from "next/cache";
import { getStaffAccess, canEditClients } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { clientFromRow, clientInputToRow } from "@/lib/data/client-mapper";
import { isUuid } from "@/lib/data/supabase-clients";
import { parseClientInput } from "@/lib/validation/client";
import { IS_LIVE_MODE } from "@/lib/config";
import { ACTION_MESSAGES, type ActionErrorCode, type ClientActionResult } from "./result";

/*
 * Server Actions for client management (LIVE mode only).
 *
 * Each action independently:
 *   1. verifies the Supabase session and active nrr_staff membership;
 *   2. re-validates the input on the server;
 *   3. runs as the signed-in user, so Row Level Security has the final say —
 *      a client id sent from the browser can never grant access.
 */

const fail = (code: ActionErrorCode, message = ACTION_MESSAGES[code]): ClientActionResult => ({ ok: false, code, message });

async function authorise(): Promise<{ ok: true } | ClientActionResult> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (!canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only, so you can't change clients.");
  return { ok: true };
}

function isPermissionError(error: { code?: string } | null): boolean {
  return error?.code === "42501";
}

function done(client: ClientActionResult): ClientActionResult {
  // Refresh every route that shows client data (list, overview, detail).
  revalidatePath("/", "layout");
  return client;
}

export async function createClientAction(input: unknown): Promise<ClientActionResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = parseClientInput(input);
  if (!parsed.success) return fail("invalid", parsed.message);

  const supabase = await createSupabaseServerClient();
  // The id is generated here and the row read back in a second statement:
  // an operator's access to a new client is granted by a trigger and only
  // becomes visible from the next statement.
  const id = crypto.randomUUID();
  const status = parsed.data.status === "archived" ? "prospect" : parsed.data.status;
  const { error } = await supabase.from("nrr_clients").insert({ id, ...clientInputToRow(parsed.data), status });
  if (error) return fail(isPermissionError(error) ? "forbidden" : "error");

  const { data, error: readError } = await supabase.from("nrr_clients").select("*").eq("id", id).maybeSingle();
  if (readError || !data) return fail("error", "The client was saved but could not be reloaded. Refresh the page.");
  return done({ ok: true, client: clientFromRow(data) });
}

export async function updateClientAction(id: unknown, input: unknown): Promise<ClientActionResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("not_found");
  const parsed = parseClientInput(input);
  if (!parsed.success) return fail("invalid", parsed.message);

  const supabase = await createSupabaseServerClient();
  const { data: existing, error: readError } = await supabase.from("nrr_clients").select("status").eq("id", id).maybeSingle();
  if (readError) return fail("error");
  if (!existing) return fail("not_found");

  // Archiving/restoring only happens through the dedicated actions.
  const changeStatus = existing.status !== "archived" && parsed.data.status !== "archived";
  const { data, error } = await supabase
    .from("nrr_clients")
    .update({
      ...clientInputToRow(parsed.data),
      ...(changeStatus ? { status: parsed.data.status } : {}),
    })
    .eq("id", id)
    .select("*");
  if (error) return fail(isPermissionError(error) ? "forbidden" : "error");
  if (!data || data.length === 0) return fail("forbidden");
  return done({ ok: true, client: clientFromRow(data[0]) });
}

async function setArchived(id: unknown, archive: boolean): Promise<ClientActionResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof id !== "string" || !isUuid(id)) return fail("not_found");

  const supabase = await createSupabaseServerClient();
  const { data: existing, error: readError } = await supabase
    .from("nrr_clients")
    .select("status, status_before_archive")
    .eq("id", id)
    .maybeSingle();
  if (readError) return fail("error");
  if (!existing) return fail("not_found");

  const target = archive ? "archived" : (existing.status_before_archive ?? "paused");
  if ((existing.status === "archived") === archive) {
    const { data } = await supabase.from("nrr_clients").select("*").eq("id", id).single();
    return { ok: true, client: clientFromRow(data!) };
  }
  const { data, error } = await supabase.from("nrr_clients").update({ status: target }).eq("id", id).select("*");
  if (error) return fail(isPermissionError(error) ? "forbidden" : "error");
  if (!data || data.length === 0) return fail("forbidden");
  return done({ ok: true, client: clientFromRow(data[0]) });
}

export async function archiveClientAction(id: unknown): Promise<ClientActionResult> {
  return setArchived(id, true);
}

export async function restoreClientAction(id: unknown): Promise<ClientActionResult> {
  return setArchived(id, false);
}
