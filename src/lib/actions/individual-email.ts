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

/** Approve the exact individual send: this template, subject, basis, sender and Reply-To, for the recipient count shown. */
export async function approveIndividualAction(input: unknown): Promise<Result<{ count: number }>> {
  const p = z.object({ campaignId: id, confirmedCount: z.number().int().min(1) }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Confirm the number of recipients.");
  const a = await admin(); if (!a.ok) return a;
  const supabase = await db();
  const { loadIndividualState } = await import("@/lib/campaigns/individual-server");
  const st = await loadIndividualState(supabase, p.data.campaignId);
  if (!st) return fail("not_found", "Campaign not found.");
  if (st.identityProblems.length) return fail("invalid", `Not approved: ${st.identityProblems.join(" ")}`);
  const { historyUseProblem } = await import("@/lib/personalisation/render");
  const hp = historyUseProblem(`${st.campaign.subject ?? ""}\n${st.campaign.email_body ?? ""}`, st.campaign.personalisation_basis);
  if (hp) return fail("invalid", `Not approved: ${hp}`);
  const { data, error } = await supabase.rpc("nrr_personal_email_approve", { p_campaign_id: st.campaign.id, p_fingerprint: st.fingerprint, p_confirmed_count: p.data.confirmedCount });
  if (error) return dbFail(error, "Couldn't approve.");
  done(); return { ok: true, data: { count: (data as { count: number }).count } };
}

export interface IndividualBatchReport {
  claimed: number; accepted: number; failed: number; uncertain: number; withdrawn: number; released: number; interrupted: number; remaining: number | null;
  campaignStatus: string | null; reasons: string[];
}

/** "2 × reason" lines, most common first. */
const summarise = (reasons: string[]) => [...reasons.reduce((m, r) => m.set(r, (m.get(r) ?? 0) + 1), new Map<string, number>())]
  .sort((x, y) => y[1] - x[1]).map(([r, n]) => (n > 1 ? `${n} × ${r}` : r)).slice(0, 6);

/**
 * Send the next batch (at most 10). Every check runs BEFORE anyone is claimed,
 * and each failure says exactly what to fix; nothing is sent when a check
 * can't run. Each recipient was re-checked by the database at claim time; each
 * email is rendered from that customer's verified facts and sent once, from
 * the client's registered sender with the campaign's tagged Reply-To. A
 * recipient who can't be rendered is withdrawn with the reason (never sent a
 * generic email). Unknown outcomes are "uncertain" and never resent. Two
 * clicks can't send twice: the database claims each recipient once.
 */
export async function sendIndividualBatchAction(input: unknown): Promise<Result<IndividualBatchReport>> {
  const p = z.object({ campaignId: id }).strict().safeParse(input);
  if (!p.success) return fail("invalid", "Invalid request.");
  const a = await admin(); if (!a.ok) return a;
  const { brevoApiKey, getMarketingOptOut, listTransactionalBlocked, listSenders } = await import("@/lib/brevo/api");
  const { unsubscribeConfig, unsubscribeUrls, listUnsubscribeHeaders } = await import("@/lib/campaigns/unsubscribe");
  const { loadIndividualState, individualServerProblems } = await import("@/lib/campaigns/individual-server");
  const unsub = unsubscribeConfig();
  const server = individualServerProblems(process.env, !!unsub, !!brevoApiKey());
  if (server.length) return fail("disabled", `Nothing was sent. ${server.join(" ")}`);
  const supabase = await db();
  const st = await loadIndividualState(supabase, p.data.campaignId);
  if (!st) return fail("not_found", "Campaign not found.");
  const c = st.campaign;
  if (c.delivery_mode !== "individual_personalised") return fail("invalid", "This campaign isn't set to individually personalised emails. Nothing was sent.");
  if (!st.identity) return fail("invalid", `Nothing was sent. ${st.identityProblems.join(" ")}`);
  const identity = st.identity;
  const { renderIndividualEmail, INDIVIDUAL_BATCH } = await import("@/lib/campaigns/individual-email");
  const { historyUseProblem } = await import("@/lib/personalisation/render");
  const hp = historyUseProblem(`${c.subject ?? ""}\n${c.email_body ?? ""}`, c.personalisation_basis);
  if (hp) return fail("invalid", `Nothing was sent. ${hp}`);
  // Brevo: the registered sender must be an active sender (the same rule as Brevo campaigns), and existing opt-outs
  // held in Brevo are honoured (NRR's own suppressions are enforced by the claim). If Brevo can't be checked, nothing is sent.
  const senders = await listSenders();
  if (!senders.ok) return fail("unavailable", `Couldn't check the sender in Brevo (${senders.message}). Nothing was sent.`);
  const sender = senders.data.find((x) => x.email === identity.senderEmail);
  if (!sender) return fail("invalid", `${identity.senderEmail} isn't a sender in Brevo. Add and verify it in Brevo (Senders, domains & dedicated IPs), then try again. Nothing was sent.`);
  if (!sender.active) return fail("invalid", `${identity.senderEmail} isn't verified (active) in Brevo yet. Nothing was sent.`);
  const blocked = await listTransactionalBlocked();
  if (!blocked.ok) return fail("unavailable", `Couldn't check Brevo's transactional blocklist (${blocked.message}). Nothing was sent.`);
  const { data: claim, error } = await supabase.rpc("nrr_personal_email_claim", { p_campaign_id: c.id, p_fingerprint: st.fingerprint, p_limit: INDIVIDUAL_BATCH });
  if (error) {
    const msg = error.details === "not_approved" || /changed since approval/.test(error.message ?? "")
      ? "The campaign, its sender or its reply address changed since it was approved. Check the preview and approve again. Nothing was sent."
      : `${(error.message ?? "Couldn't start the batch.").slice(0, 200)} Nothing was sent.`;
    return fail("db", msg);
  }
  const rows = (claim?.claimed ?? []) as { send_id: string; request_id: string; contact_id: string; email: string }[];
  const rep: IndividualBatchReport = { claimed: rows.length, accepted: 0, failed: 0, uncertain: 0, withdrawn: 0, released: 0, interrupted: Number(claim?.interrupted ?? 0),
    remaining: typeof claim?.remaining === "number" ? claim.remaining : null, campaignStatus: null, reasons: [] };
  if (!rows.length) { done(); return { ok: true, data: rep }; }
  const { parseContext } = await import("@/lib/personalisation/render");
  const { data: ctxRows } = await supabase.rpc("nrr_personalisation_contexts", { p_client_id: c.client_id, p_contact_ids: rows.map((r) => r.contact_id), p_basis: c.personalisation_basis });
  const contexts = new Map<string, ReturnType<typeof parseContext>>();
  for (const x of (ctxRows ?? []) as unknown[]) { const v = parseContext(x); if (v) contexts.set(v.customer_id, v); }
  const { sendTransactional } = await import("@/lib/live/brevo-transactional");
  const now = new Date();
  const finish = async (r: { send_id: string }, outcome: "accepted" | "failed" | "uncertain" | "withdrawn" | "released", e: string | null, extra: { id?: string | null; sha?: string | null; source?: string | null } = {}) => {
    const { data: f } = await supabase.rpc("nrr_personal_email_finish", { p_send_id: r.send_id, p_outcome: outcome, p_provider_message_id: extra.id ?? null,
      p_rendered_sha256: extra.sha ?? null, p_source_id: extra.source ?? null, p_error: e });
    if (f?.campaign_status) rep.campaignStatus = f.campaign_status;
  };
  for (const r of rows) {
    try {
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
        await finish(r, "withdrawn", "Not sent: unsubscribed from Brevo marketing (account-wide opt-out).");
        rep.withdrawn++; rep.reasons.push("Unsubscribed in Brevo"); continue;
      }
      const links = unsubscribeUrls(unsub!, "campaign", r.send_id);
      const ctx = contexts.get(r.contact_id.toLowerCase()) ?? null;
      const out = renderIndividualEmail({ subject: c.subject ?? "", template: c.email_body ?? "", ctx, clientId: c.client_id, contactId: r.contact_id, now, unsubscribeUrl: links.page });
      if (!out.ok) { await finish(r, "withdrawn", `Not sent: ${out.reason}`); rep.withdrawn++; rep.reasons.push(out.reason); continue; }
      const sent = await sendTransactional({ requestId: r.request_id, to: r.email, toName: ctx!.first_name, senderEmail: identity.senderEmail, senderName: identity.senderName,
        replyTo: identity.replyTo, subject: out.subject, text: out.text, html: out.html, tags: ["nrr-campaign", "nrr-individual"], headers: listUnsubscribeHeaders(links.oneClick, identity.replyTo) });
      await finish(r, sent.outcome, sent.outcome === "accepted" ? null : sent.error,
        { id: sent.outcome === "accepted" ? sent.messageId : null, sha: out.sha256, source: out.sourceId });
      if (sent.outcome === "accepted") rep.accepted++;
      else { if (sent.outcome === "failed") rep.failed++; else rep.uncertain++; rep.reasons.push(sent.error); }
    } catch {
      // Something failed between claim and record: it may have gone, so it is never resent (uncertain).
      await finish(r, "uncertain", "An unexpected error happened while sending; this email may or may not have gone. Check Brevo's logs, then reconcile.").catch(() => undefined);
      rep.uncertain++; rep.reasons.push("Unexpected error while sending (check Brevo's logs)");
    }
  }
  rep.reasons = summarise(rep.reasons);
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
