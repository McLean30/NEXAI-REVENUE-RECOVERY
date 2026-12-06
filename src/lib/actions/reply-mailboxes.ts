"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canDeleteClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";

/*
 * Register and manage a client's campaign reply mailboxes (owner/admin only).
 * The database functions re-check the role and generate the secret route token.
 * Nothing here contacts a mailbox, Make.com or Brevo.
 */

export type MailboxActionResult = { ok: true } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

async function authorise() {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (!canDeleteClients(access.staff.role)) return fail("forbidden", "Only the owner or an admin can manage reply mailboxes.");
  return { ok: true as const };
}

function dbFail(error: { code?: string; message?: string }, fallback: string): MailboxActionResult {
  if (error.code === "42501") return fail("forbidden", "Only the owner or an admin can manage reply mailboxes.");
  if (error.code === "23505") return fail("invalid", "That mailbox address is already registered.");
  if (error.code === "23514") return fail("invalid", "Enter a valid mailbox address and a label.");
  if ((error.code === "P0001" || error.code === "P0002") && error.message) return fail("invalid", error.message);
  if (["PGRST202", "42883"].includes(error.code ?? "")) return fail("not_ready", "Reply tracking needs a database update that hasn't been applied yet.");
  return fail("error", fallback);
}

const registerSchema = z.object({
  clientId: z.string().refine(isUuid),
  label: z.string().trim().min(1).max(100),
  // No "+tag" in the registered address (tags in incoming recipients are ignored when matching it).
  replyAddress: z.string().trim().toLowerCase().max(254).regex(/^[^@\s<>",;+]+@[^@\s<>",;]+\.[^@\s<>",;]+$/),
}).strict();

export async function registerReplyMailboxAction(input: unknown): Promise<MailboxActionResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Enter a label and the client's reply mailbox address without a + tag (e.g. replies@theirdomain.co.uk).");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { error } = await supabase.rpc("nrr_register_reply_mailbox", { p_client_id: parsed.data.clientId, p_label: parsed.data.label, p_reply_address: parsed.data.replyAddress });
  if (error) return dbFail(error, "The mailbox couldn't be registered.");
  revalidatePath(`/clients/${parsed.data.clientId}`);
  return { ok: true };
}

const changeSchema = z.object({ clientId: z.string().refine(isUuid), mailboxId: z.string().refine(isUuid), change: z.enum(["active", "paused", "retired", "rotate"]) }).strict();

/** Pause, resume, retire, or issue a new forwarding address (the old one stops routing). */
export async function changeReplyMailboxAction(input: unknown): Promise<MailboxActionResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Invalid mailbox change.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { change, mailboxId } = parsed.data;
  const { error } = change === "rotate"
    ? await supabase.rpc("nrr_rotate_reply_mailbox", { p_mailbox_id: mailboxId })
    : await supabase.rpc("nrr_set_reply_mailbox_status", { p_mailbox_id: mailboxId, p_status: change });
  if (error) return dbFail(error, "The mailbox couldn't be changed.");
  revalidatePath(`/clients/${parsed.data.clientId}`);
  return { ok: true };
}
