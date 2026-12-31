"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { CLASSIFICATIONS, HANDOVER, PRIORITIES, QUALIFICATION, STAGES } from "@/lib/replies/triage";

/*
 * Lead triage in the unified inbox. Runs as the signed-in user; the database
 * applies the rules (opt-out suppression, safety flags that can't be removed,
 * automation never allowed for sensitive replies, assignees must see the
 * client). Nothing here contacts the customer.
 */

type Result = { ok: true } | { ok: false; code: string; message: string };
const fail = (code: string, message: string): Result => ({ ok: false, code, message });

const schema = z
  .object({
    classification: z.enum(CLASSIFICATIONS).nullable().optional(),
    priority: z.enum(PRIORITIES).optional(),
    qualification: z.enum(QUALIFICATION).optional(),
    stage: z.enum(STAGES).optional(),
    handover: z.enum(HANDOVER).optional(),
    followUpRequired: z.boolean().optional(),
    followUpDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    read: z.boolean().optional(),
    assign: z.enum(["me", "none"]).optional(),
  })
  .strict();

export async function updateLeadTriageAction(replyId: unknown, input: unknown): Promise<Result> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (typeof replyId !== "string" || !isUuid(replyId)) return fail("invalid", "Invalid reply.");
  const p = schema.safeParse(input);
  if (!p.success) return fail("invalid", "Invalid change.");
  const d = p.data;
  // Marking as read is allowed for every role that can see the reply; other changes need edit rights.
  const onlyRead = Object.keys(d).every((k) => k === "read");
  if (!onlyRead && !canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  const patch: Record<string, unknown> = {};
  if (d.classification !== undefined) patch.classification = d.classification;
  if (d.priority !== undefined) patch.priority = d.priority;
  if (d.qualification !== undefined) patch.qualification_status = d.qualification;
  if (d.stage !== undefined) patch.conversation_stage = d.stage;
  if (d.handover !== undefined) patch.handover_status = d.handover;
  if (d.followUpRequired !== undefined) patch.follow_up_required = d.followUpRequired;
  if (d.followUpDue !== undefined) patch.follow_up_due = d.followUpDue;
  if (d.read !== undefined) patch.read_at = d.read ? new Date().toISOString() : null;
  if (d.assign !== undefined) patch.assigned_to = d.assign === "me" ? access.staff.userId : null;
  if (Object.keys(patch).length === 0) return { ok: true };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data, error } = await supabase.from("nrr_replies").update(patch).eq("id", replyId).select("id");
  if (error) {
    if (error.code === "42703" || error.code === "PGRST204") return fail("not_ready", "The inbox update hasn't been applied to this database yet.");
    if (error.code === "P0001" && error.message) return fail("invalid", error.message);
    if (error.code === "42501") return fail("forbidden", "You don't have permission to change this lead.");
    return fail("error", "Couldn't save the change.");
  }
  if (!data?.length) return fail("not_found", "This reply no longer exists or you can't change it.");
  revalidatePath("/replies-leads", "layout");
  revalidatePath("/");
  return { ok: true };
}
