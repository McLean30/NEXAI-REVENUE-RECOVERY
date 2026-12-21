"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";

/*
 * Integration Control Centre actions (owner/admin). Connection tests are
 * read-only (scenario status, sender list, VAPID presence) and never send,
 * run a provider scenario that contacts anyone, or reveal a secret.
 */
type Fail = { ok: false; code: string; message: string };
type Result<T = undefined> = { ok: true; data: T } | Fail;
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });

async function admin(): Promise<{ ok: true } | Fail> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const a = await getStaffAccess();
  if (a.status !== "staff") return fail("forbidden", "Sign in again.");
  if (a.staff.role !== "owner" && a.staff.role !== "admin") return fail("forbidden", "Only an owner or admin can do that.");
  return { ok: true };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> { return createSupabaseServerClient(); }
const KEYS = ["all", "email_replies", "sms_replies", "sms_campaigns", "campaign_email", "followups", "atlas_make", "web_push", "handover_delivery", "scheduled_jobs", "email_capture", "sms_capture"] as const;

export async function setPauseAction(input: unknown): Promise<Result> {
  const p = z.object({ key: z.enum(KEYS), paused: z.boolean(), reason: z.string().max(300).default("") }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await admin(); if (!a.ok) return a;
  const { error } = await (await db()).rpc("nrr_integration_set_pause", { p_key: p.data.key, p_paused: p.data.paused, p_reason: p.data.reason });
  if (error) return fail("invalid", error.message ?? "Couldn't change the pause.");
  revalidatePath("/settings/integrations"); return { ok: true, data: undefined };
}

export async function setProviderLimitsAction(input: unknown): Promise<Result> {
  const p = z.object({ daily: z.number().int().min(1).max(100000), period: z.number().int().min(1).max(10000000), startDay: z.number().int().min(1).max(28),
    countsIncoming: z.boolean(), note: z.string().trim().min(3).max(300) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Enter the daily and billing-period allowances from the Textbee account, the day the period starts, and where you read them.");
  const a = await admin(); if (!a.ok) return a;
  const { error } = await (await db()).rpc("nrr_provider_set_limits", { p_provider: "textbee", p_daily: p.data.daily, p_period: p.data.period, p_start_day: p.data.startDay,
    p_counts_incoming: p.data.countsIncoming, p_note: p.data.note });
  if (error) return fail("invalid", error.message ?? "Couldn't save the limits.");
  revalidatePath("/settings/integrations"); return { ok: true, data: undefined };
}

export async function setHandoverDestinationAction(input: unknown): Promise<Result> {
  const p = z.object({ clientId: z.string().refine(isUuid), email: z.string().trim().email().max(254), verify: z.boolean() }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Enter a valid email address.");
  const a = await admin(); if (!a.ok) return a;
  const { error } = await (await db()).rpc("nrr_client_set_handover_destination", { p_client_id: p.data.clientId, p_email: p.data.email, p_verify: p.data.verify });
  if (error) return fail("invalid", error.message ?? "Couldn't save.");
  revalidatePath("/settings/integrations"); return { ok: true, data: undefined };
}

/** Safe, read-only connection tests. The result is recorded in the check history. */
export async function runConnectionTestAction(input: unknown): Promise<Result<{ ok: boolean; detail: string }>> {
  const p = z.object({ integration: z.enum(["supabase", "make_nrr10", "make_nrr13", "make_nrr09c", "brevo", "web_push"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Unknown test.");
  const a = await admin(); if (!a.ok) return a;
  const { connectionTest } = await import("@/lib/live/connection-tests");
  const r = await connectionTest(p.data.integration, await db());
  await (await db()).rpc("nrr_integration_record_check", { p_integration: p.data.integration, p_ok: r.ok, p_detail: r.detail });
  revalidatePath("/settings/integrations");
  return { ok: true, data: r };
}
