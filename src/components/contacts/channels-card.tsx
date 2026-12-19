"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { Ban, MessageSquare, Pencil, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { setSmsEligibilityAction, suppressSmsAction, updateChannelDetailsAction } from "@/lib/actions/contact-channels";
import { smsNumberFor } from "@/lib/contacts/normalise";
import { SUPPRESSION_REASONS, SUPPRESSION_REASON_LABELS, type SuppressionReason } from "@/lib/contacts/eligibility";
import type { ContactRecord, SmsEligibilityStatus, SuppressionRecord } from "@/lib/contacts/types";
import { formatDate, formatDateTime, formatPence } from "@/lib/format";

export const SMS_STATUS_LABELS: Record<SmsEligibilityStatus, string> = {
  unknown: "Not known",
  pending_review: "Needs review",
  consent_recorded: "Consent recorded (needs review)",
  verified_eligible: "Eligible for SMS marketing",
  ineligible: "Not eligible for SMS",
};

const CHANNEL_LABELS: Record<string, string> = { email: "Email", sms: "SMS", phone: "Telephone call", none: "No marketing" };

export interface QuotationSummary {
  id: string;
  reference: string;
  amount_pence: number | null;
  status: string;
  expires_on: string | null;
}

type Result = { ok: true } | { ok: false; code: string; message: string };

/** Money that may be unknown: never shown as £0 when it isn't known. */
export function moneyOrUnknown(pence: number | null | undefined): string {
  return pence === null || pence === undefined ? "Unknown" : formatPence(pence);
}

export function ChannelsCard({
  contact: c, smsSuppressions, quotations, canEdit, isAdmin,
}: {
  contact: ContactRecord;
  smsSuppressions: SuppressionRecord[];
  quotations: QuotationSummary[];
  canEdit: boolean;
  isAdmin: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const smsNumber = smsNumberFor(c);
  const activeSms = smsSuppressions.find((s) => !s.lifted_at) ?? null;
  const status: SmsEligibilityStatus = activeSms ? "ineligible" : (c.sms_eligibility_status ?? "unknown");
  const [smsStatus, setSmsStatus] = useState<"pending_review" | "verified_eligible" | "ineligible">("pending_review");
  const [stopReason, setStopReason] = useState<SuppressionReason>("unsubscribed");

  async function run(p: Promise<Result>, success: string) {
    setBusy(true);
    const res = await p;
    setBusy(false);
    if (!res.ok) {
      toast({ tone: "error", title: "Not saved", description: res.message });
      if (res.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return false;
    }
    toast({ tone: "success", title: success });
    router.refresh();
    return true;
  }

  async function saveDetails(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await run(updateChannelDetailsAction(c.id, {
      mobile: String(f.get("mobile") ?? ""),
      preferredChannel: String(f.get("preferred") ?? "") as "",
      postcode: String(f.get("postcode") ?? ""),
      nextServiceDue: String(f.get("due") ?? ""),
      lastCompletedService: String(f.get("service") ?? ""),
      historicalValue: String(f.get("value") ?? ""),
    }), "Channel details saved");
    if (ok) setEditing(false);
  }

  async function saveSms(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await run(setSmsEligibilityAction(c.id, {
      status: smsStatus,
      consentDate: String(f.get("sms_date") ?? ""),
      consentSource: String(f.get("sms_source") ?? ""),
      evidenceReference: String(f.get("sms_ref") ?? ""),
    }), "SMS status saved");
  }

  return (
    <Card>
      <CardHeader
        title="Channels & SMS"
        description="Email and SMS permissions are separate. A mobile number never means SMS marketing is allowed."
        icon={<MessageSquare className="size-[18px]" />}
        action={canEdit && !editing ? <Button size="sm" variant="secondary" onClick={() => setEditing(true)} icon={<Pencil className="size-4" aria-hidden />}>Edit</Button> : undefined}
      />
      <CardBody className="space-y-5 text-sm">
        {editing ? (
          <form onSubmit={saveDetails} className="grid gap-4 md:grid-cols-2">
            <Field id={`${id}-m`} label="Mobile number (SMS)" hint="UK or international. Landlines belong in Telephone.">
              <Input id={`${id}-m`} name="mobile" inputMode="tel" autoComplete="off" defaultValue={c.mobile_e164 ?? ""} maxLength={40} />
            </Field>
            <Field id={`${id}-p`} label="Preferred channel">
              <Select id={`${id}-p`} name="preferred" defaultValue={c.preferred_channel ?? ""}>
                <option value="">Not recorded</option>
                {Object.entries(CHANNEL_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-pc`} label="Postcode">
              <Input id={`${id}-pc`} name="postcode" defaultValue={c.postcode ?? ""} maxLength={12} autoComplete="off" />
            </Field>
            <Field id={`${id}-d`} label="Next service due">
              <Input id={`${id}-d`} name="due" type="date" defaultValue={c.next_service_due ?? ""} />
            </Field>
            <Field id={`${id}-s`} label="Last completed service">
              <Input id={`${id}-s`} name="service" defaultValue={c.last_completed_service ?? ""} maxLength={200} />
            </Field>
            <Field id={`${id}-v`} label="Historical customer value (£)" hint="Leave blank if unknown — it will show as Unknown, not £0.">
              <Input id={`${id}-v`} name="value" inputMode="decimal" defaultValue={c.historical_value_pence == null ? "" : (c.historical_value_pence / 100).toFixed(2)} maxLength={20} />
            </Field>
            <div className="flex flex-wrap gap-2 md:col-span-2">
              <Button type="submit" loading={busy}>Save</Button>
              <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
            </div>
          </form>
        ) : (
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            <Item label="SMS number" value={smsNumber ? `${smsNumber}${c.mobile_e164 ? "" : " (from telephone)"}` : null} empty="No mobile number" />
            <Item label="SMS marketing" value={SMS_STATUS_LABELS[status]} />
            <Item label="Preferred channel" value={c.preferred_channel ? CHANNEL_LABELS[c.preferred_channel] : null} empty="Not recorded" />
            <Item label="Postcode" value={c.postcode ?? null} empty="Not recorded" />
            <Item label="Last emailed" value={c.last_email_contact_at ? formatDateTime(c.last_email_contact_at) : null} empty="Not recorded" />
            <Item label="Last texted" value={c.last_sms_contact_at ? formatDateTime(c.last_sms_contact_at) : null} empty="Not recorded" />
            <Item label="Last email response" value={c.last_email_response_at ? formatDateTime(c.last_email_response_at) : null} empty="None recorded" />
            <Item label="Last SMS response" value={c.last_sms_response_at ? formatDateTime(c.last_sms_response_at) : null} empty="None recorded" />
            <Item label="Last completed service" value={c.last_completed_service ?? null} empty="Not recorded" />
            <Item label="Next service due" value={c.next_service_due ? formatDate(c.next_service_due) : null} empty="Not recorded" />
            <Item label="Historical customer value" value={moneyOrUnknown(c.historical_value_pence)} />
            {(c.sms_consent_date || c.sms_consent_source || c.sms_evidence_reference) && (
              <div className="sm:col-span-2">
                <Item
                  label="SMS consent evidence"
                  value={[c.sms_consent_date ? `Given ${formatDate(c.sms_consent_date)}` : null, c.sms_consent_source, c.sms_evidence_reference ? `Ref ${c.sms_evidence_reference}` : null].filter(Boolean).join(" · ")}
                />
              </div>
            )}
          </dl>
        )}

        {activeSms && (
          <div className="rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-3.5 text-[#912018]">
            <p className="font-semibold">Opted out of SMS — {SUPPRESSION_REASON_LABELS[activeSms.reason]}</p>
            <p className="mt-0.5 text-xs">Since {formatDateTime(activeSms.created_at)}. Email permission is separate and unchanged. Only an owner or admin can lift an opt-out.</p>
          </div>
        )}

        {canEdit && smsNumber && !activeSms && (
          <div className="grid gap-4 border-t border-line pt-4 lg:grid-cols-2">
            <form onSubmit={saveSms} className="space-y-3">
              <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">SMS marketing status</h3>
              <Field id={`${id}-ss`} label="Status">
                <Select id={`${id}-ss`} value={smsStatus} onChange={(e) => setSmsStatus(e.target.value as typeof smsStatus)}>
                  <option value="pending_review">Needs review</option>
                  {isAdmin && <option value="verified_eligible">Eligible for SMS marketing (evidence required)</option>}
                  <option value="ineligible">Not eligible for SMS</option>
                </Select>
              </Field>
              {smsStatus === "verified_eligible" && (
                <>
                  <Field id={`${id}-sd`} label="SMS consent date">
                    <Input id={`${id}-sd`} name="sms_date" type="date" defaultValue={c.sms_consent_date ?? ""} max={new Date().toISOString().slice(0, 10)} />
                  </Field>
                  <Field id={`${id}-so`} label="Where consent was given">
                    <Input id={`${id}-so`} name="sms_source" defaultValue={c.sms_consent_source ?? ""} maxLength={300} />
                  </Field>
                  <Field id={`${id}-sr`} label="Evidence reference">
                    <Input id={`${id}-sr`} name="sms_ref" defaultValue={c.sms_evidence_reference ?? ""} maxLength={300} />
                  </Field>
                </>
              )}
              <Button type="submit" variant="secondary" loading={busy}>Save SMS status</Button>
            </form>
            <form
              className="space-y-3"
              onSubmit={async (e) => { e.preventDefault(); await run(suppressSmsAction(c.id, { reason: stopReason }), "SMS opt-out recorded"); }}
            >
              <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">SMS opt-out</h3>
              <Field id={`${id}-st`} label="Reason">
                <Select id={`${id}-st`} value={stopReason} onChange={(e) => setStopReason(e.target.value as SuppressionReason)}>
                  {SUPPRESSION_REASONS.map((r) => <option key={r} value={r}>{SUPPRESSION_REASON_LABELS[r]}</option>)}
                </Select>
              </Field>
              <Button type="submit" variant="danger" loading={busy} icon={<Ban className="size-4" aria-hidden />}>Stop all SMS to this mobile</Button>
            </form>
          </div>
        )}

        <div className="border-t border-line pt-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><Receipt className="size-3.5" aria-hidden /> Quotations</h3>
          {quotations.length === 0 && !(c.outstanding_quote_refs ?? []).length ? (
            <p className="text-muted">No quotations recorded.</p>
          ) : (
            <ul className="space-y-1.5">
              {quotations.map((q) => (
                <li key={q.id} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium text-navy">{q.reference}</span>
                  <span className="text-muted">{moneyOrUnknown(q.amount_pence)} · {q.status}{q.expires_on ? ` · expires ${formatDate(q.expires_on)}` : ""}</span>
                </li>
              ))}
              {(c.outstanding_quote_refs ?? []).filter((r) => !quotations.some((q) => q.reference === r)).map((r) => (
                <li key={r} className="flex justify-between gap-2"><span className="font-medium text-navy">{r}</span><span className="text-muted">Value unknown</span></li>
              ))}
            </ul>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

function Item({ label, value, empty = "Not recorded" }: { label: string; value: string | null; empty?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-muted">{label}</dt>
      <dd className={value ? "break-words text-navy" : "text-muted"}>{value || empty}</dd>
    </div>
  );
}
