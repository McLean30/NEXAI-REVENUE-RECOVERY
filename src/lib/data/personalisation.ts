import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { historyUseProblem, parseContext, renderPersonalised, type PersonalisationBasis } from "@/lib/personalisation/render";
import { renderIndividualEmail } from "@/lib/campaigns/individual-email";
import { individualServerProblems, loadIndividualState } from "@/lib/campaigns/individual-server";
import { unsubscribeConfig } from "@/lib/campaigns/unsubscribe";

export type PreviewKind = "email_campaign" | "sms_campaign" | "followup_sequence";
export interface RenderedSample { customerId: string; label: string; ok: boolean; text: string | null; reason: string | null; sourceId: string | null; historyType: string | null }
export interface PersonalisationPreview {
  kind: PreviewKind; id: string; name: string; clientId: string; basis: PersonalisationBasis; editable: boolean;
  template: string; subject: string | null; total: number; ready: number; excluded: number;
  samples: RenderedSample[]; exclusions: { customerId: string; label: string; reason: string; missing: string[] }[];
  missingCounts: Record<string, number>; backHref: string;
  /** The message itself can't be sent as written (e.g. a history-based campaign whose text doesn't use the history). */
  templateProblem: string | null;
  /** Email campaigns: how they would be delivered, and the individual-send state. */
  delivery: {
    mode: "brevo_campaign" | "individual_personalised"; summary: Record<string, unknown> | null; fingerprint: string | null;
    /** Individual mode: who it comes from and where replies go (resolved from the client's registrations). */
    sender: { email: string; name: string } | null; replyTo: string | null;
    /** Everything that stops "Send next batch" right now, in plain words. Empty = ready. */
    blockers: string[];
    /** Recipients that have an outcome (not just approved), newest first. Addresses are masked. */
    recipients: { id: string; label: string; status: string; error: string | null; finishedAt: string | null; providerMessageId: boolean }[];
    campaignStatus: string | null;
  } | null;
}

const mask = (email: string) => { const [l, d] = email.split("@"); return `${l.slice(0, 1)}${"•".repeat(Math.max(1, Math.min(4, l.length - 1)))}@${d ?? ""}`; };

/**
 * Rendered messages for real (fictional in the demo) recipients, exactly as the
 * send path renders them, plus everyone excluded and why. Read-only.
 */
export async function getPersonalisationPreview(kind: PreviewKind, id: string, now: Date): Promise<PersonalisationPreview | null | "not_ready"> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createSupabaseServerClient();
  let name = "", template = "", subject: string | null = null, editable = false, backHref = "/campaign-studio";
  let mode: "brevo_campaign" | "individual_personalised" = "brevo_campaign"; let fingerprint: string | null = null;
  let indiv: Awaited<ReturnType<typeof loadIndividualState>> = null;
  if (kind === "email_campaign") {
    const { data } = await db.from("nrr_campaigns").select("name, subject, email_body, send_status, delivery_mode, personalisation_basis").eq("id", id).maybeSingle();
    if (!data) return null;
    name = data.name; template = data.email_body ?? ""; subject = data.subject ?? null; editable = !data.send_status; backHref = `/campaign-studio?campaign=${id}`;
    mode = data.delivery_mode ?? "brevo_campaign";
    if (mode === "individual_personalised") { indiv = await loadIndividualState(db, id); fingerprint = indiv?.fingerprint ?? null; }
  } else if (kind === "sms_campaign") {
    const { data } = await db.from("nrr_sms_campaigns").select("name, body, state").eq("id", id).maybeSingle();
    if (!data) return null;
    name = data.name; template = data.body ?? ""; editable = ["draft", "audience", "review"].includes(data.state); backHref = `/campaign-studio/sms/${id}`;
  } else {
    const { data } = await db.from("nrr_followup_sequences").select("name, nrr_followup_steps(step_no, body, subject)").eq("id", id).maybeSingle();
    if (!data) return null;
    const first = ((data.nrr_followup_steps ?? []) as { step_no: number; body: string; subject: string | null }[]).sort((a, b) => a.step_no - b.step_no)[0];
    name = data.name; template = first?.body ?? ""; subject = first?.subject ?? null; backHref = `/campaign-studio/follow-ups/${id}`;
  }
  const { data: p, error } = await db.rpc("nrr_personalisation_preview", { p_kind: kind, p_id: id, p_limit: 6 });
  if (error) return error.code === "PGRST202" || error.code === "42883" ? "not_ready" : null;
  const samples: RenderedSample[] = [];
  for (const raw of (p.samples ?? []) as unknown[]) {
    const ctx = parseContext(raw);
    if (!ctx) continue;
    // Individual emails are previewed with the SAME function that sends them (subject, body and unsubscribe footer).
    if (mode === "individual_personalised") {
      const r = renderIndividualEmail({ subject: subject ?? "", template, ctx, clientId: p.client_id, contactId: ctx.customer_id, now });
      samples.push({ customerId: ctx.customer_id, label: `${ctx.first_name ?? ""}`.trim() || "Customer", ok: r.ok, text: r.ok ? `Subject: ${r.subject}\n\n${r.text}` : null,
        reason: r.ok ? null : r.reason, sourceId: r.ok ? r.sourceId : null, historyType: ctx.history?.type ?? null });
      continue;
    }
    const r = renderPersonalised(template, ctx, { expectedClientId: p.client_id, expectedCustomerId: ctx.customer_id, kind: kind === "followup_sequence" ? "follow_up" : "campaign", now });
    samples.push({ customerId: ctx.customer_id, label: `${ctx.first_name ?? ""}`.trim() || "Customer", ok: r.ok, text: r.ok ? r.text : null, reason: r.ok ? null : r.reason,
      sourceId: r.ok ? r.sourceId : null, historyType: ctx.history?.type ?? null });
  }
  const templateProblem = historyUseProblem(`${subject ?? ""}\n${template}`, p.basis);
  let delivery: PersonalisationPreview["delivery"] = null;
  if (kind === "email_campaign") {
    const summary = (await db.rpc("nrr_personal_email_summary", { p_campaign_id: id })).data ?? null;
    const blockers: string[] = [];
    let recipients: NonNullable<PersonalisationPreview["delivery"]>["recipients"] = [];
    if (mode === "individual_personalised") {
      const { brevoApiKey } = await import("@/lib/brevo/api");
      blockers.push(...individualServerProblems(process.env, !!unsubscribeConfig(), !!brevoApiKey()));
      if (summary && !summary.enabled) blockers.push("The database switch (personal_email_config) is off.");
      if (summary?.paused) blockers.push("Campaign email is paused (emergency stop).");
      blockers.push(...(indiv?.identityProblems ?? []));
      if (templateProblem) blockers.push(templateProblem);
      if (!summary?.approved_at || summary?.approved_fingerprint !== fingerprint) blockers.push("Not approved as it is now: approve the exact message, sender and Reply-To below.");
      const { data: rows } = await db.from("nrr_campaign_recipient_sends").select("id, email, status, error, finished_at, provider_message_id").eq("campaign_id", id)
        .neq("status", "approved").order("finished_at", { ascending: false, nullsFirst: true }).limit(50);
      recipients = ((rows ?? []) as { id: string; email: string; status: string; error: string | null; finished_at: string | null; provider_message_id: string | null }[])
        .map((r) => ({ id: r.id, label: mask(r.email), status: r.status, error: r.error, finishedAt: r.finished_at, providerMessageId: !!r.provider_message_id }));
    }
    delivery = { mode, fingerprint, summary, sender: indiv?.identity ? { email: indiv.identity.senderEmail, name: indiv.identity.senderName } : null,
      replyTo: indiv?.identity?.replyTo ?? null, blockers, recipients, campaignStatus: indiv?.campaign.send_status ?? null };
  }
  return {
    kind, id, name, clientId: p.client_id, basis: p.basis, editable: editable && kind !== "followup_sequence", template, subject, templateProblem,
    total: p.total ?? 0, ready: p.ready ?? 0, excluded: p.excluded ?? 0, samples,
    exclusions: ((p.exclusions ?? []) as { customer_id: string; label: string; reason: string; missing: string[] }[]).map((e) => ({ customerId: e.customer_id, label: e.label, reason: e.reason, missing: e.missing ?? [] })),
    missingCounts: p.missing_counts ?? {}, backHref, delivery,
  };
}
