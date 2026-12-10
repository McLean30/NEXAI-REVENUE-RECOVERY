"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { approveSend, buildDeliveryView, loadDeliveryContext, refreshStatus, revokeApproval } from "@/lib/campaigns/delivery-server";
import type { DeliveryView } from "@/lib/campaigns/delivery";

/*
 * Live campaign delivery: the dashboard view and the quick owner/admin steps
 * (final approval, withdrawing it, checking Brevo, the client's sender).
 * Creating the Brevo draft and sending are API routes (they wait for Make/Brevo).
 * Nothing here sends anything.
 */

export type DeliveryActionResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string; detail?: string[] };
const fail = (code: string, message: string, detail?: string[]) => ({ ok: false as const, code, message, ...(detail?.length ? { detail } : {}) });

async function staff(level: "read" | "manage") {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  const canManage = access.staff.role === "owner" || access.staff.role === "admin";
  if (level === "manage" && !canManage) return fail("forbidden", "Only an owner or admin can prepare, approve or send live campaigns.");
  // Untyped handle: the delivery functions aren't in the generated database types (same as the other actions).
  return { ok: true as const, canManage, db: (await createSupabaseServerClient()) as Db };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
const uuid = z.string().refine(isUuid);

export async function getCampaignDeliveryAction(campaignId: unknown): Promise<DeliveryActionResult<DeliveryView>> {
  const s = await staff("read");
  if (!s.ok) return s;
  if (!uuid.safeParse(campaignId).success) return fail("invalid", "Invalid campaign.");
  try {
    const ctx = await loadDeliveryContext(s.db, campaignId as string);
    if (!ctx) return fail("not_found", "That campaign wasn't found.");
    return { ok: true, data: buildDeliveryView(ctx, { canManage: s.canManage }) };
  } catch (e) {
    return (e as Error).message === "not_ready"
      ? fail("not_ready", "Live sending needs the campaign delivery database update, which hasn't been applied yet.")
      : fail("error", "Couldn't load the campaign's delivery status.");
  }
}

const approveSchema = z.object({
  campaignId: uuid, fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  reviewed: z.object({ content: z.literal(true), audience: z.literal(true), sender: z.literal(true), replyTo: z.literal(true) }).strict(),
}).strict();

export async function approveCampaignSendAction(input: unknown): Promise<DeliveryActionResult> {
  const s = await staff("manage");
  if (!s.ok) return s;
  const p = approveSchema.safeParse(input);
  if (!p.success) return fail("invalid", "Confirm the content, audience, sender and Reply-To before approving.");
  const r = await approveSend(s.db, p.data.campaignId, p.data.fingerprint);
  if (!r.ok) return fail(r.code, r.message, r.detail);
  revalidatePath("/campaign-studio");
  return { ok: true, data: undefined };
}

export async function revokeCampaignApprovalAction(campaignId: unknown): Promise<DeliveryActionResult> {
  const s = await staff("manage");
  if (!s.ok) return s;
  if (!uuid.safeParse(campaignId).success) return fail("invalid", "Invalid campaign.");
  const r = await revokeApproval(s.db, campaignId as string);
  if (!r.ok) return fail(r.code, r.message);
  revalidatePath("/campaign-studio");
  return { ok: true, data: undefined };
}

export async function refreshCampaignStatusAction(campaignId: unknown): Promise<DeliveryActionResult<{ brevoStatus: string; sendStatus: string | null }>> {
  const s = await staff("manage");
  if (!s.ok) return s;
  if (!uuid.safeParse(campaignId).success) return fail("invalid", "Invalid campaign.");
  const r = await refreshStatus(s.db, campaignId as string);
  if (!r.ok) return fail(r.code, r.message, r.detail);
  revalidatePath("/campaign-studio");
  return { ok: true, data: { brevoStatus: r.brevoStatus, sendStatus: r.sendStatus } };
}

const senderSchema = z.object({
  clientId: uuid,
  name: z.string().trim().max(70),
  email: z.string().trim().toLowerCase().max(254),
}).strict();

export async function setClientSenderAction(input: unknown): Promise<DeliveryActionResult<{ name: string | null; email: string | null }>> {
  const s = await staff("manage");
  if (!s.ok) return s;
  const p = senderSchema.safeParse(input);
  if (!p.success) return fail("invalid", "Enter a sender name (up to 70 characters) and email address.");
  const { name, email } = p.data;
  if ((name === "") !== (email === "")) return fail("invalid", "Give both a sender name and email, or clear both.");
  if (email && !/^[^@\s<>",;+]+@[^@\s<>",;]+\.[^@\s<>",;]+$/.test(email)) return fail("invalid", "Enter a valid sender email address (without a + tag).");
  const { data, error } = await s.db.rpc("nrr_set_client_sender", { p_client_id: p.data.clientId, p_sender_name: name || null, p_sender_email: email || null });
  if (error) {
    if (error.code === "23505") return fail("in_use", "That sender address is already registered to another client.");
    if (error.code === "42501") return fail("forbidden", "Only an owner or admin can set a client's sender.");
    if (error.code === "PGRST202" || error.code === "42883") return fail("not_ready", "This needs the campaign delivery database update, which hasn't been applied yet.");
    return fail("error", "Couldn't save the sender.");
  }
  revalidatePath(`/clients/${p.data.clientId}`);
  revalidatePath("/campaign-studio");
  const d = (data ?? {}) as { sender_name?: string | null; sender_email?: string | null };
  return { ok: true, data: { name: d.sender_name ?? null, email: d.sender_email ?? null } };
}
