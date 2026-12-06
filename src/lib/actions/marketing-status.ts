"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import {
  ELIGIBLE_REASONS, MARKETING_STATUSES, STATUS_ACTIONS, SUPPRESS_REASONS, type StatusChangeResult,
} from "@/lib/contacts/marketing-status";

/*
 * Simple marketing eligibility (LIVE mode, owner/admin only).
 * One call changes one or many customers of one client. The database function
 * re-checks the role, never overrides a suppression, opt-out or stop on
 * follow-ups, and records who, when, why and any note. Nothing is sent.
 */

export type StatusActionResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });
const MAX = 5000;

const uuid = z.string().refine(isUuid);
const schema = z.object({
  clientId: uuid,
  selection: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("ids"), ids: z.array(uuid).min(1).max(MAX) }).strict(),
    z.object({ mode: z.literal("all"), status: z.enum(MARKETING_STATUSES).nullable(), search: z.string().max(100) }).strict(),
  ]),
  action: z.enum(STATUS_ACTIONS),
  reason: z.union([z.enum(ELIGIBLE_REASONS), z.enum(SUPPRESS_REASONS)]).nullable(),
  note: z.string().max(500).nullable(),
}).strict();

export async function setMarketingStatusAction(input: unknown): Promise<StatusActionResult<StatusChangeResult & { selected: number }>> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (access.staff.role !== "owner" && access.staff.role !== "admin") return fail("forbidden", "Only the owner or an admin can change marketing eligibility.");
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Choose customers and complete the change. Nothing was saved.");
  const { clientId, selection, action, reason, note } = parsed.data;
  if (action === "eligible" && !(ELIGIBLE_REASONS as readonly string[]).includes(reason ?? "")) return fail("invalid", "Choose why these customers are eligible.");
  if (action === "note" && !note?.trim()) return fail("invalid", "Write the note to add.");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  let ids: string[];
  if (selection.mode === "ids") ids = [...new Set(selection.ids)];
  else {
    // "Select all": everything currently matching the same filter, resolved on the server.
    const { data, error } = await supabase
      .rpc("nrr_marketing_status_list", { p_client_id: clientId, p_status: selection.status, p_search: selection.search.trim() || null })
      .select("id").range(0, MAX);
    if (error) return fail("error", "Couldn't find the selected customers. Nothing was saved.");
    ids = ((data ?? []) as { id: string }[]).map((r) => r.id);
    if (ids.length > MAX) return fail("invalid", `More than ${MAX.toLocaleString("en-GB")} customers match. Narrow the filter first.`);
  }
  if (ids.length === 0) return fail("invalid", "No customers are selected.");

  const { data, error } = await supabase.rpc("nrr_set_marketing_status", {
    p_client_id: clientId, p_contact_ids: ids, p_action: action,
    p_reason: action === "eligible" || action === "suppress" ? reason : null, p_note: note?.trim() || null,
  });
  if (error) {
    if (error.code === "42501") return fail("forbidden", "Only the owner or an admin can change marketing eligibility.");
    if (error.code === "22023" && error.message) return fail("invalid", error.message);
    if (["PGRST202", "42883"].includes(error.code)) return fail("not_ready", "This needs a database update that hasn't been applied yet. Nothing was saved.");
    return fail("error", "The change couldn't be saved. Nothing was changed.");
  }
  // Counts, segments, audiences and Brevo sync figures are all calculated live: refresh every page.
  revalidatePath("/", "layout");
  return { ok: true, data: { ...(data as StatusChangeResult), selected: ids.length } };
}
