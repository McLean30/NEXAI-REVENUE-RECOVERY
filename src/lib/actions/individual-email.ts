"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/*
 * Individually personalised campaign emails (owner/admin). Everything is off
 * by default: the server switch NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED, the
 * database switch nrr_private.personal_email_config.enabled, and the
 * campaign_email pause all have to allow it before anything is sent.
 */
type Fail = { ok: false; code: string; message: string };
type Result<T = undefined> = { ok: true; data: T } | Fail;
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });
const id = z.string().uuid();

async function admin(): Promise<{ ok: true } | Fail> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const a = await getStaffAccess();
  if (a.status !== "staff") return fail("forbidden", "Sign in again.");
  if (a.staff.role !== "owner" && a.staff.role !== "admin") return fail("forbidden", "Only an owner or admin can do that.");
  return { ok: true };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> { return createSupabaseServerClient(); }
const dbFail = (e: { message?: string } | null, m: string) => fail("db", (e?.message ?? m).slice(0, 200));
const done = () => revalidatePath("/campaign-studio", "layout");

export async function setDeliveryModeAction(input: unknown): Promise<Result<{ changed: boolean }>> {
  const p = z.object({ campaignId: id, mode: z.enum(["brevo_campaign", "individual_personalised"]) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await admin(); if (!a.ok) return a;
  const { data, error } = await (await db()).rpc("nrr_set_delivery_mode", { p_campaign_id: p.data.campaignId, p_mode: p.data.mode });
  if (error) return dbFail(error, "Couldn't change the delivery mode.");
  done(); return { ok: true, data: { changed: !!data?.changed } };
}

/** Approve the exact individual send: this template, subject and basis, for the recipient count shown. */
export async function approveIndividualAction(input: unknown): Promise<Result<{ count: number }>> {
  const p = z.object({ campaignId: id, confirmedCount: z.number().int().min(1) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Confirm the number of recipients.");
  const a = await admin(); if (!a.ok) return a;
  const supabase = await db();
  const { data: c } = await supabase.from("nrr_campaigns").select("id, subject, email_body, personalisation_basis").eq("id", p.data.campaignId).maybeSingle();
  if (!c) return fail("not_found", "Campaign not found.");
  const { individualFingerprint } = await import("@/lib/campaigns/individual-email");
  const fp = individualFingerprint({ id: c.id, subject: c.subject ?? "", template: c.email_body ?? "", basis: c.personalisation_basis });
  const { data, error } = await supabase.rpc("nrr_personal_email_approve", { p_campaign_id: c.id, p_fingerprint: fp, p_confirmed_count: p.data.confirmedCount });
  if (error) return dbFail(error, "Couldn't approve.");
  done(); return { ok: true, data: { count: (data as { count: number }).count } };
}

export interface IndividualBatchReport { claimed: number; accepted: number; failed: number; uncertain: number; withdrawn: number; released: number; reasons: string[] }

/**
 * Send the next batch (at most 10). Each recipient was re-checked by the
 * database at claim time; each email is rendered from that customer's verified
 * facts and sent once. A recipient who can't be rendered is withdrawn with the
 * reason (never sent a generic email). Unknown outcomes are "uncertain" and
 * never resent.
 */
export async function sendIndividualBatchAction(input: unknown): Promise<Result<IndividualBatchReport>> {
  const p = z.object({ campaignId: id }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await admin(); if (!a.ok) return a;
  if (process.env.NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED !== "true") {
    return fail("disabled", "Individually personalised emails are switched off on this server (NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED). Nothing was sent.");
  }
  const { brevoApiKey, getMarketingOptOut, listTransactionalBlocked } = await import("@/lib/brevo/api");
  if (!brevoApiKey()) return fail("disabled", "BREVO_API_KEY isn't configured. Nothing was sent.");
  const { unsubscribeConfig, unsubscribeUrls, listUnsubscribeHeaders } = await import("@/lib/campaigns/unsubscribe");
  const unsub = unsubscribeConfig();
  if (!unsub) return fail("disabled", "Unsubscribe links aren't configured (NRR_PUBLIC_BASE_URL and NRR_UNSUBSCRIBE_SECRET). Promotional email is never sent without one. Nothing was sent.");
  const supabase = await db();
  const { data: c } = await supabase.from("nrr_campaigns").select("id, client_id, subject, email_body, personalisation_basis, sender_email, reply_to, nrr_clients(business_name)").eq("id", p.data.campaignId).maybeSingle();
  if (!c) return fail("not_found", "Campaign not found.");
  if (!c.sender_email || !c.reply_to) return fail("invalid", "The campaign has no verified sender and reply-to address yet.");
  const { individualFingerprint, renderIndividualEmail, INDIVIDUAL_BATCH } = await import("@/lib/campaigns/individual-email");
  const fp = individualFingerprint({ id: c.id, subject: c.subject ?? "", template: c.email_body ?? "", basis: c.personalisation_basis });
  // Existing opt-outs held in Brevo are honoured too (NRR's own suppressions are enforced by the claim):
  // the transactional blocklist is read before anything is claimed; if Brevo can't be checked, nothing is sent.
  const blocked = await listTransactionalBlocked();
  if (!blocked.ok) return fail("unavailable", `Couldn't check Brevo's transactional blocklist (${blocked.message}). Nothing was sent.`);
  const { data: claim, error } = await supabase.rpc("nrr_personal_email_claim", { p_campaign_id: c.id, p_fingerprint: fp, p_limit: INDIVIDUAL_BATCH });
  if (error) return dbFail(error, "Couldn't start the batch.");
  const rows = (claim?.claimed ?? []) as { send_id: string; request_id: string; contact_id: string; email: string }[];
  const rep: IndividualBatchReport = { claimed: rows.length, accepted: 0, failed: 0, uncertain: 0, withdrawn: 0, released: 0, reasons: [] };
  if (!rows.length) { done(); return { ok: true, data: rep }; }
  const { parseContext } = await import("@/lib/personalisation/render");
  const { data: ctxRows } = await supabase.rpc("nrr_personalisation_contexts", { p_client_id: c.client_id, p_contact_ids: rows.map((r) => r.contact_id), p_basis: c.personalisation_basis });
  const contexts = new Map<string, ReturnType<typeof parseContext>>();
  for (const x of (ctxRows ?? []) as unknown[]) { const v = parseContext(x); if (v) contexts.set(v.customer_id, v); }
  const { sendTransactional } = await import("@/lib/live/brevo-transactional");
  const now = new Date();
  const finish = (r: { send_id: string }, outcome: "withdrawn" | "released", error: string) =>
    supabase.rpc("nrr_personal_email_finish", { p_send_id: r.send_id, p_outcome: outcome, p_provider_message_id: null, p_rendered_sha256: null, p_source_id: null, p_error: error });
  for (const r of rows) {
    // Brevo-held opt-outs: transactional blocklist, then the account-wide marketing unsubscribe flag.
    if (blocked.data.has(r.email.toLowerCase())) {
      await finish(r, "withdrawn", "Not sent: on Brevo's transactional blocklist (an existing opt-out, bounce or complaint).");
      rep.withdrawn++; rep.reasons.push("On Brevo's transactional blocklist"); continue;
    }
    const mk = await getMarketingOptOut(r.email);
    if (!mk.ok) {
      await finish(r, "released", `Brevo opt-out check unavailable (${mk.message}); returned to the queue, not sent.`);
      rep.released++; rep.reasons.push("Brevo opt-out check unavailable: returned to the queue"); continue;
    }
    if (mk.data.blacklisted) {
      await finish(r, "withdrawn", "Not sent: unsubscribed from Nexai's Brevo marketing (account-wide opt-out).");
      rep.withdrawn++; rep.reasons.push("Unsubscribed in Brevo"); continue;
    }
    const links = unsubscribeUrls(unsub, "campaign", r.send_id);
    const out = renderIndividualEmail({ subject: c.subject ?? "", template: c.email_body ?? "", ctx: contexts.get(r.contact_id.toLowerCase()) ?? null, clientId: c.client_id, contactId: r.contact_id, now, unsubscribeUrl: links.page });
    if (!out.ok) {
      await supabase.rpc("nrr_personal_email_finish", { p_send_id: r.send_id, p_outcome: "withdrawn", p_provider_message_id: null, p_rendered_sha256: null, p_source_id: null, p_error: `Not sent: ${out.reason}` });
      rep.withdrawn++; rep.reasons.push(out.reason); continue;
    }
    const ctx = contexts.get(r.contact_id.toLowerCase())!;
    const sent = await sendTransactional({ requestId: r.request_id, to: r.email, toName: ctx.first_name, senderEmail: c.sender_email, senderName: c.nrr_clients?.business_name ?? ctx.business_name ?? "",
      replyTo: c.reply_to, subject: out.subject, text: out.text, html: out.html, tags: ["nrr-campaign", "nrr-individual"], headers: listUnsubscribeHeaders(links.oneClick, c.reply_to) });
    await supabase.rpc("nrr_personal_email_finish", { p_send_id: r.send_id, p_outcome: sent.outcome, p_provider_message_id: sent.outcome === "accepted" ? sent.messageId : null,
      p_rendered_sha256: out.sha256, p_source_id: out.sourceId, p_error: sent.outcome === "accepted" ? null : sent.error });
    if (sent.outcome === "accepted") rep.accepted++; else if (sent.outcome === "failed") rep.failed++; else rep.uncertain++;
  }
  done(); return { ok: true, data: rep };
}

export async function reconcileIndividualAction(input: unknown): Promise<Result> {
  const p = z.object({ sendId: id, result: z.enum(["sent", "not_sent"]), note: z.string().trim().min(5).max(400) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Choose sent or not sent and say how you checked.");
  const a = await admin(); if (!a.ok) return a;
  const { error } = await (await db()).rpc("nrr_personal_email_reconcile", { p_send_id: p.data.sendId, p_result: p.data.result, p_note: p.data.note });
  if (error) return dbFail(error, "Couldn't reconcile.");
  done(); return { ok: true, data: undefined };
}
