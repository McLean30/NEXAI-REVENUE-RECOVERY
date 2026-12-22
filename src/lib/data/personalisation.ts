import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseContext, renderPersonalised, type PersonalisationBasis } from "@/lib/personalisation/render";

export type PreviewKind = "email_campaign" | "sms_campaign" | "followup_sequence";
export interface RenderedSample { customerId: string; label: string; ok: boolean; text: string | null; reason: string | null; sourceId: string | null; historyType: string | null }
export interface PersonalisationPreview {
  kind: PreviewKind; id: string; name: string; clientId: string; basis: PersonalisationBasis; editable: boolean;
  template: string; subject: string | null; total: number; ready: number; excluded: number;
  samples: RenderedSample[]; exclusions: { customerId: string; label: string; reason: string; missing: string[] }[];
  missingCounts: Record<string, number>; backHref: string;
}

/**
 * Rendered messages for real (fictional in the demo) recipients, exactly as the
 * send path renders them, plus everyone excluded and why. Read-only.
 */
export async function getPersonalisationPreview(kind: PreviewKind, id: string, now: Date): Promise<PersonalisationPreview | null | "not_ready"> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createSupabaseServerClient();
  let name = "", template = "", subject: string | null = null, editable = false, backHref = "/campaign-studio";
  if (kind === "email_campaign") {
    const { data } = await db.from("nrr_campaigns").select("name, subject, email_body, send_status").eq("id", id).maybeSingle();
    if (!data) return null;
    name = data.name; template = data.email_body ?? ""; subject = data.subject ?? null; editable = !data.send_status; backHref = `/campaign-studio?campaign=${id}`;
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
    const r = renderPersonalised(template, ctx, { expectedClientId: p.client_id, expectedCustomerId: ctx.customer_id, kind: kind === "followup_sequence" ? "follow_up" : "campaign", now });
    samples.push({ customerId: ctx.customer_id, label: `${ctx.first_name ?? ""}`.trim() || "Customer", ok: r.ok, text: r.ok ? r.text : null, reason: r.ok ? null : r.reason,
      sourceId: r.ok ? r.sourceId : null, historyType: ctx.history?.type ?? null });
  }
  return {
    kind, id, name, clientId: p.client_id, basis: p.basis, editable: editable && kind !== "followup_sequence", template, subject,
    total: p.total ?? 0, ready: p.ready ?? 0, excluded: p.excluded ?? 0, samples,
    exclusions: ((p.exclusions ?? []) as { customer_id: string; label: string; reason: string; missing: string[] }[]).map((e) => ({ customerId: e.customer_id, label: e.label, reason: e.reason, missing: e.missing ?? [] })),
    missingCounts: p.missing_counts ?? {}, backHref,
  };
}
