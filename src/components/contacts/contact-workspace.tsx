"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import {
  BadgeCheck, Ban, Building2, FileSpreadsheet, History, MessageSquareText, NotebookPen, Pencil, ShieldOff, UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { EligibilityBadge } from "./eligibility-badge";
import {
  ELIGIBILITY_LABELS, ELIGIBILITY_STATUSES, LAWFUL_BASES, LAWFUL_BASIS_LABELS, PERMISSION_BASES, PERMISSION_BASIS_LABELS,
  SUBSCRIBER_TYPES, SUBSCRIBER_TYPE_LABELS, SUPPRESSION_REASONS, SUPPRESSION_REASON_LABELS, verificationProblems,
  type EffectiveEligibility, type EligibilityStatus, type LawfulBasis, type PermissionBasis, type SubscriberType, type SuppressionReason,
} from "@/lib/contacts/eligibility";
import { BULK_ACTION_LABELS, ROUTE_INFO, type BulkAction, type Route } from "@/lib/contacts/bulk-review";
import {
  addContactEmailAction, addSuppressionAction, liftSuppressionAction, recordContactHistoryAction, updateContactDetailsAction,
  updateEligibilityAction, updateFollowupsAction, type ActionResult,
} from "@/lib/actions/contacts";
import type { ContactEvent, ContactRecord, EligibilityBatchRecord, SuppressionRecord } from "@/lib/contacts/types";
import { formatDate, formatDateTime } from "@/lib/format";

interface Props {
  contact: ContactRecord;
  clientName: string;
  suppressions: SuppressionRecord[];
  activeSuppression: SuppressionRecord | null;
  events: ContactEvent[];
  importFileName: string | null;
  batches: Record<string, EligibilityBatchRecord>;
  canEdit: boolean;
  isAdmin: boolean;
}

const tri = (v: boolean | null) => (v === true ? "yes" : v === false ? "no" : "");
const fromTri = (v: string) => (v === "yes" ? true : v === "no" ? false : null);
const TRI_LABEL = (v: boolean | null) => (v === true ? "Yes" : v === false ? "No" : "Not recorded");

export function ContactWorkspace(props: Props) {
  const { contact: c, activeSuppression, canEdit, isAdmin } = props;
  const router = useRouter();
  const { toast } = useToast();
  const effective: EffectiveEligibility = activeSuppression
    ? activeSuppression.reason === "unsubscribed" ? "unsubscribed" : "suppressed"
    : c.eligibility_status;
  const name = [c.first_name, c.last_name].filter(Boolean).join(" ");

  async function run(action: Promise<ActionResult>, success: string): Promise<boolean> {
    const res = await action;
    if (!res.ok) {
      toast({ tone: "error", title: "Not saved", description: res.message });
      if (res.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return false;
    }
    toast({ tone: "success", title: success });
    router.refresh();
    return true;
  }

  return (
    <>
      <header className="mb-6 flex flex-col gap-4 sm:mb-8 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold text-navy sm:text-[28px]">{name || c.email || c.phone || "Name not recorded"}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted">
            <EligibilityBadge value={effective} />
            <span className="break-all">{c.email ?? (c.phone ? `${c.phone} · no email address` : "No email address")}</span>
            <span aria-hidden>·</span>
            <Link href={`/clients/${c.client_id}`} className="inline-flex items-center gap-1 font-semibold text-brand hover:underline">
              <Building2 className="size-3.5" aria-hidden /> {props.clientName}
            </Link>
          </div>
        </div>
      </header>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-6 xl:col-span-2">
          <DetailsCard contact={c} canEdit={canEdit} onSave={(d) => run(updateContactDetailsAction(c.id, d), "Customer details saved")} />
          {!c.email && canEdit && <AddEmailCard onSave={(email) => run(addContactEmailAction(c.id, email), "Email address added")} />}
          <EligibilityCard
            contact={c}
            latest={latestEligibility(props.events)}
            batches={props.batches}
            suppressed={Boolean(activeSuppression)}
            canEdit={canEdit}
            isAdmin={isAdmin}
            onSave={(e) => run(updateEligibilityAction(c.id, e), "Eligibility review saved")}
          />
          <HistoryCard
            contact={c}
            canEdit={canEdit}
            onFollowups={(f) => run(updateFollowupsAction(c.id, f), "Follow-up settings saved")}
            onRecord={(h) => run(recordContactHistoryAction(c.id, h), "History entry recorded")}
          />
          <Timeline events={props.events} batches={props.batches} />
        </div>
        <div className="min-w-0 space-y-6">
          <SuppressionCard
            {...props}
            onSuppress={(s) => run(addSuppressionAction(c.id, s), "Contact suppressed")}
            onLift={(id, reason) => run(liftSuppressionAction(id, reason), "Suppression lifted")}
          />
          <Card>
            <CardHeader title="Import source" icon={<FileSpreadsheet className="size-[18px]" />} />
            <CardBody className="space-y-2 text-sm">
              {c.first_import_id ? (
                <p>
                  Added by import of <strong className="text-navy">{props.importFileName ?? "a file"}</strong>
                  {c.first_import_row ? <> (row {c.first_import_row})</> : null}.{" "}
                  <Link href={`/customer-databases/imports/${c.first_import_id}`} className="font-semibold text-brand hover:underline">View import</Link>
                </p>
              ) : (
                <p className="text-muted">Added manually.</p>
              )}
              <p className="text-xs text-muted">Created {formatDateTime(c.created_at)} · Updated {formatDateTime(c.updated_at)}</p>
              {Object.keys(c.additional_fields ?? {}).length > 0 && (
                <>
                  <h3 className="pt-2 text-xs font-semibold tracking-wide text-muted uppercase">Additional information</h3>
                  <dl className="space-y-1.5">
                    {Object.entries(c.additional_fields).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="text-right break-all text-navy">{v}</dd></div>
                    ))}
                  </dl>
                </>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}

/* --------------------------------------------------------------- details */

function DetailsCard({ contact: c, canEdit, onSave }: { contact: ContactRecord; canEdit: boolean; onSave: (d: Record<string, string | null>) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const fields: [keyof ContactRecord, string, number][] = [
    ["first_name", "First name", 100], ["last_name", "Last name", 100], ["customer_reference", "Customer reference", 100],
    ["phone", "Telephone", 40], ["previous_service", "Previous service or product", 200], ["previous_category", "Purchase category", 120],
    ["customer_type", "Customer type", 60],
  ];
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const data: Record<string, string | null> = {};
    for (const [k] of fields) data[k] = String(fd.get(k) ?? "");
    data.last_purchase_date = String(fd.get("last_purchase_date") ?? "") || null;
    data.notes = String(fd.get("notes") ?? "");
    setBusy(true);
    const ok = await onSave(data);
    setBusy(false);
    if (ok) setEditing(false);
  }
  return (
    <Card>
      <CardHeader
        title="Customer information"
        icon={<UserRound className="size-[18px]" />}
        action={canEdit && !editing ? <Button size="sm" variant="secondary" onClick={() => setEditing(true)} icon={<Pencil className="size-4" aria-hidden />}>Edit</Button> : undefined}
      />
      <CardBody>
        {editing ? (
          <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
            <p className="text-xs text-muted md:col-span-2">The email address and client can&apos;t be changed here. To use a different email, add a new contact.</p>
            {fields.map(([k, label, max]) => (
              <Field key={k} id={`${id}-${k}`} label={label}>
                <Input id={`${id}-${k}`} name={k} defaultValue={(c[k] as string | null) ?? ""} maxLength={max} />
              </Field>
            ))}
            <Field id={`${id}-lpd`} label="Last purchase date" hint="Leave blank if unknown — never estimate.">
              <Input id={`${id}-lpd`} name="last_purchase_date" type="date" defaultValue={c.last_purchase_date ?? ""} max={new Date().toISOString().slice(0, 10)} />
            </Field>
            <Field id={`${id}-notes`} label="Customer notes" className="md:col-span-2">
              <Textarea id={`${id}-notes`} name="notes" defaultValue={c.notes ?? ""} maxLength={2000} rows={3} />
            </Field>
            <div className="flex gap-2 md:col-span-2">
              <Button type="submit" loading={busy}>Save details</Button>
              <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
            </div>
          </form>
        ) : (
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Item label="Email" value={c.email} />
            <Item label="Telephone" value={c.phone} />
            <Item label="Customer reference" value={c.customer_reference} />
            <Item label="Customer type" value={c.customer_type} />
            <Item label="Previous service or product" value={c.previous_service} />
            <Item label="Purchase category" value={c.previous_category} />
            <Item label="Last purchase date" value={c.last_purchase_date ? formatDate(c.last_purchase_date) : null} empty="Unknown" />
            <div className="sm:col-span-2"><Item label="Notes" value={c.notes} empty="No notes" /></div>
          </dl>
        )}
      </CardBody>
    </Card>
  );
}

function AddEmailCard({ onSave }: { onSave: (email: string) => Promise<boolean> }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader title="No email address" description="This customer was imported with a telephone number only" icon={<Ban className="size-[18px]" />} />
      <CardBody>
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const ok = await onSave(email);
            setBusy(false);
            if (ok) setEmail("");
          }}
        >
          <Field id={`${id}-email`} label="Add an email address" hint="Once added it can't be changed, so check it carefully. Adding one doesn't make the contact eligible." className="flex-1">
            <Input id={`${id}-email`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} autoComplete="off" required />
          </Field>
          <Button type="submit" loading={busy}>Add email</Button>
        </form>
      </CardBody>
    </Card>
  );
}

/* ----------------------------------------------------------- eligibility */

function latestEligibility(events: ContactEvent[]): ContactEvent | null {
  return events.find((e) => e.event_type === "eligibility_changed") ?? null;
}

function EligibilityCard({ contact: c, latest, batches, suppressed, canEdit, isAdmin, onSave }: {
  contact: ContactRecord; latest: ContactEvent | null; batches: Record<string, EligibilityBatchRecord>; suppressed: boolean; canEdit: boolean;
  isAdmin: boolean; onSave: (e: Record<string, unknown>) => Promise<boolean>;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    eligibility_status: c.eligibility_status as EligibilityStatus,
    permission_basis: c.permission_basis as PermissionBasis,
    consent_date: c.consent_date ?? "",
    consent_source: c.consent_source ?? "",
    evidence_reference: c.evidence_reference ?? "",
    marketing_preference: c.marketing_preference ?? "",
    opt_out_offered: tri(c.opt_out_offered),
    opt_out_exercised: tri(c.opt_out_exercised),
    similar_products: tri(c.similar_products),
    eligibility_notes: c.eligibility_notes ?? "",
    subscriber_type: (c.subscriber_type ?? "unknown") as SubscriberType,
    lawful_basis: (c.lawful_basis ?? "not_recorded") as LawfulBasis,
    evidence_date: c.evidence_date ?? "",
    permission_scope: c.permission_scope ?? "",
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const evidence = {
    eligibility_status: form.eligibility_status,
    permission_basis: form.permission_basis,
    consent_date: form.consent_date || null,
    consent_source: form.consent_source || null,
    evidence_reference: form.evidence_reference || null,
    marketing_preference: form.marketing_preference || null,
    opt_out_offered: fromTri(form.opt_out_offered),
    opt_out_exercised: fromTri(form.opt_out_exercised),
    similar_products: fromTri(form.similar_products),
    eligibility_notes: form.eligibility_notes || null,
    subscriber_type: form.subscriber_type,
    lawful_basis: form.lawful_basis,
    evidence_date: form.evidence_date || null,
    permission_scope: form.permission_scope || null,
  };
  const problems = verificationProblems(evidence, { suppressed, isAdmin, hasEmail: Boolean(c.email) });
  const batch = latest?.details?.batch_id ? batches[String(latest.details.batch_id)] : undefined;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problems.length) return;
    setBusy(true);
    const ok = await onSave(evidence);
    setBusy(false);
    if (ok) setEditing(false);
  }

  return (
    <Card>
      <CardHeader
        title="Marketing eligibility"
        description="Operational evidence record — not a legal conclusion"
        icon={<BadgeCheck className="size-[18px]" />}
        action={canEdit && !editing ? <Button size="sm" variant="secondary" onClick={() => setEditing(true)} icon={<Pencil className="size-4" aria-hidden />}>Review</Button> : undefined}
      />
      <CardBody>
        {suppressed && (
          <p className="mb-4 rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-3 text-sm text-[#912018]">
            This contact is suppressed. Suppression always overrides eligibility, so they are excluded from campaign-ready audiences.
          </p>
        )}
        {editing ? (
          <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
            <Field id={`${id}-st`} label="Eligibility status" required>
              <Select id={`${id}-st`} value={form.eligibility_status} onChange={set("eligibility_status")}>
                {ELIGIBILITY_STATUSES.map((s) => (
                  <option key={s} value={s} disabled={s === "verified_eligible" && (!isAdmin || suppressed)}>
                    {ELIGIBILITY_LABELS[s]}{s === "verified_eligible" && !isAdmin ? " (owner/admin only)" : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id={`${id}-pb`} label="Permission basis" required>
              <Select id={`${id}-pb`} value={form.permission_basis} onChange={set("permission_basis")}>
                {PERMISSION_BASES.map((b) => <option key={b} value={b}>{PERMISSION_BASIS_LABELS[b]}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-sub`} label="Subscriber type (PECR)" hint="If unsure, leave as not known: they are treated as an individual.">
              <Select id={`${id}-sub`} value={form.subscriber_type} onChange={set("subscriber_type")}>
                {SUBSCRIBER_TYPES.map((t) => <option key={t} value={t}>{SUBSCRIBER_TYPE_LABELS[t]}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-lb`} label="Lawful basis (UK GDPR)">
              <Select id={`${id}-lb`} value={form.lawful_basis} onChange={set("lawful_basis")}>
                {LAWFUL_BASES.map((b) => <option key={b} value={b}>{LAWFUL_BASIS_LABELS[b]}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-cd`} label="Consent date">
              <Input id={`${id}-cd`} type="date" value={form.consent_date} onChange={set("consent_date")} max={new Date().toISOString().slice(0, 10)} />
            </Field>
            <Field id={`${id}-cs`} label="Consent / collection source">
              <Input id={`${id}-cs`} value={form.consent_source} onChange={set("consent_source")} maxLength={300} placeholder="e.g. Online booking form" />
            </Field>
            <Field id={`${id}-er`} label="Evidence reference">
              <Input id={`${id}-er`} value={form.evidence_reference} onChange={set("evidence_reference")} maxLength={300} placeholder="e.g. Form export 2024-03, invoice INV-1042" />
            </Field>
            <Field id={`${id}-ed`} label="Date of the evidence">
              <Input id={`${id}-ed`} type="date" value={form.evidence_date} onChange={set("evidence_date")} max={new Date().toISOString().slice(0, 10)} />
            </Field>
            <Field id={`${id}-ps`} label="What the permission covers">
              <Input id={`${id}-ps`} value={form.permission_scope} onChange={set("permission_scope")} maxLength={500} placeholder="e.g. Emails about boiler servicing" />
            </Field>
            <Field id={`${id}-mp`} label="Marketing preference">
              <Input id={`${id}-mp`} value={form.marketing_preference} onChange={set("marketing_preference")} maxLength={300} />
            </Field>
            <TriSelect id={`${id}-oo`} label="Opt-out offered when details were collected?" value={form.opt_out_offered} onChange={set("opt_out_offered")} />
            <TriSelect id={`${id}-oe`} label="Did the customer opt out?" value={form.opt_out_exercised} onChange={set("opt_out_exercised")} />
            <TriSelect id={`${id}-sp`} label="Campaigns limited to similar products/services?" value={form.similar_products} onChange={set("similar_products")} />
            <Field id={`${id}-en`} label="Review notes" className="md:col-span-2">
              <Textarea id={`${id}-en`} value={form.eligibility_notes} onChange={set("eligibility_notes")} maxLength={2000} rows={3} />
            </Field>
            {problems.length > 0 && (
              <ul role="alert" className="list-disc space-y-1 rounded-xl border border-[#f1d9a6] bg-[#fff8ea] p-3 pl-7 text-sm text-[#6b3d00] md:col-span-2">
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
            <p className="text-xs text-muted md:col-span-2">
              Saving records you as the reviewer with today&apos;s date. A soft opt-in is not the same as consent under the email provider&apos;s
              policy; a separate provider-policy check will happen before any sending.
            </p>
            <div className="flex gap-2 md:col-span-2">
              <Button type="submit" loading={busy} disabled={problems.length > 0}>Save review</Button>
              <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
            </div>
          </form>
        ) : (
          <>
          {latest && (
            <div className="mb-4 rounded-xl border border-line bg-canvas p-3.5 text-sm">
              <p className="font-semibold text-navy">
                {latest.details?.mode === "batch" ? "Set by a bulk review" : "Set individually"} · {latest.actor_name ?? "System"} · {formatDateTime(latest.occurred_at)}
              </p>
              <p className="mt-0.5 text-muted">{latest.summary}</p>
              {batch && (
                <p className="mt-1 text-xs text-muted">
                  {BULK_ACTION_LABELS[batch.action as BulkAction]?.title ?? batch.action}
                  {batch.route ? ` · ${ROUTE_INFO[batch.route as Route]?.title ?? batch.route}` : ""} · {batch.applied_count} contacts in the same review.{" "}
                  <Link href={`/customer-databases/review?client=${c.client_id}`} className="font-semibold text-brand hover:underline">Review history</Link>
                </p>
              )}
            </div>
          )}
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Item label="Status" value={ELIGIBILITY_LABELS[c.eligibility_status]} />
            <Item label="Permission basis" value={PERMISSION_BASIS_LABELS[c.permission_basis]} />
            <Item label="Subscriber type" value={SUBSCRIBER_TYPE_LABELS[c.subscriber_type ?? "unknown"]} />
            <Item label="Lawful basis" value={LAWFUL_BASIS_LABELS[c.lawful_basis ?? "not_recorded"]} />
            <Item label="Evidence date" value={c.evidence_date ? formatDate(c.evidence_date) : null} />
            <Item label="Permission covers" value={c.permission_scope} />
            <Item label="Consent date" value={c.consent_date ? formatDate(c.consent_date) : null} />
            <Item label="Consent / collection source" value={c.consent_source} />
            <Item label="Evidence reference" value={c.evidence_reference} />
            <Item label="Marketing preference" value={c.marketing_preference} />
            <Item label="Opt-out offered at collection" value={TRI_LABEL(c.opt_out_offered)} />
            <Item label="Opt-out exercised" value={TRI_LABEL(c.opt_out_exercised)} />
            <Item label="Similar products/services only" value={TRI_LABEL(c.similar_products)} />
            <Item label="Last reviewed" value={c.eligibility_reviewed_at ? formatDateTime(c.eligibility_reviewed_at) : null} empty="Not reviewed" />
            <Item label="Provider-policy check" value={c.provider_policy_verified_at ? formatDateTime(c.provider_policy_verified_at) : null} empty="Not yet performed (required before any sending)" />
            <div className="sm:col-span-2"><Item label="Review notes" value={c.eligibility_notes} empty="None" /></div>
          </dl>
          </>
        )}
      </CardBody>
    </Card>
  );
}

function TriSelect({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (e: { target: { value: string } }) => void }) {
  return (
    <Field id={id} label={label}>
      <Select id={id} value={value} onChange={onChange}>
        <option value="">Not recorded</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </Select>
    </Field>
  );
}

/* ------------------------------------------------------------ suppression */

function SuppressionCard(props: Props & { onSuppress: (s: { reason: SuppressionReason; notes: string | null }) => Promise<boolean>; onLift: (id: string, reason: string) => Promise<boolean> }) {
  const { activeSuppression, suppressions, canEdit, isAdmin } = props;
  const id = useId();
  const [reason, setReason] = useState<SuppressionReason>("manual");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [liftOpen, setLiftOpen] = useState(false);
  const [liftReason, setLiftReason] = useState("");
  return (
    <Card>
      <CardHeader title="Suppression" icon={<ShieldOff className="size-[18px]" />} />
      <CardBody className="space-y-4 text-sm">
        {activeSuppression ? (
          <div className="rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-3.5 text-[#912018]">
            <p className="font-semibold">Suppressed — {SUPPRESSION_REASON_LABELS[activeSuppression.reason]}</p>
            <p className="mt-0.5 text-xs">Since {formatDateTime(activeSuppression.created_at)} · {activeSuppression.source === "import" ? "from an import" : "added manually"}</p>
            {activeSuppression.notes && <p className="mt-1 text-xs">{activeSuppression.notes}</p>}
          </div>
        ) : (
          <p className="text-muted">Not suppressed.</p>
        )}

        {!props.contact.email && (
          <p className="text-muted">Suppressions work by email address. This contact has no email, so can never be emailed or added to an audience.</p>
        )}
        {canEdit && !activeSuppression && props.contact.email && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              await props.onSuppress({ reason, notes: notes.trim() || null });
              setBusy(false);
            }}
          >
            <Field id={`${id}-r`} label="Suppress this contact" required>
              <Select id={`${id}-r`} value={reason} onChange={(e) => setReason(e.target.value as SuppressionReason)}>
                {SUPPRESSION_REASONS.map((r) => <option key={r} value={r}>{SUPPRESSION_REASON_LABELS[r]}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-n`} label="Notes">
              <Input id={`${id}-n`} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
            </Field>
            <Button type="submit" variant="danger" loading={busy} icon={<Ban className="size-4" aria-hidden />}>Suppress contact</Button>
          </form>
        )}

        {activeSuppression && isAdmin && (
          <div className="space-y-2 border-t border-line pt-4">
            <p className="text-xs text-muted">Lifting a suppression is an administrator action that requires a written reason and is permanently audited. There is no automatic resubscription.</p>
            <Field id={`${id}-lr`} label="Reason for lifting" hint="At least 10 characters, e.g. written evidence of renewed consent.">
              <Textarea id={`${id}-lr`} value={liftReason} onChange={(e) => setLiftReason(e.target.value)} rows={2} maxLength={1000} />
            </Field>
            <Button variant="secondary" disabled={liftReason.trim().length < 10} onClick={() => setLiftOpen(true)}>Lift suppression…</Button>
            <ConfirmDialog
              open={liftOpen}
              title="Lift this suppression?"
              description="The contact's eligibility evidence will still need review before they can be marketed to. This action is recorded in the audit log."
              confirmLabel="Lift suppression"
              loading={busy}
              onCancel={() => setLiftOpen(false)}
              onConfirm={async () => {
                setBusy(true);
                const ok = await props.onLift(activeSuppression.id, liftReason.trim());
                setBusy(false);
                setLiftOpen(false);
                if (ok) setLiftReason("");
              }}
            />
          </div>
        )}

        {suppressions.length > 0 && (
          <details className="border-t border-line pt-3">
            <summary className="cursor-pointer text-xs font-semibold text-muted">Suppression history ({suppressions.length})</summary>
            <ul className="mt-2 space-y-2">
              {suppressions.map((s) => (
                <li key={s.id} className="rounded-lg bg-canvas p-2.5 text-xs">
                  <p className="font-semibold text-navy">{SUPPRESSION_REASON_LABELS[s.reason]} · {formatDate(s.created_at)}</p>
                  {s.lifted_at ? <p className="text-muted">Lifted {formatDate(s.lifted_at)}: {s.lift_reason}</p> : <p className="text-muted">Active</p>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardBody>
    </Card>
  );
}

/* --------------------------------------------------------------- history */

function HistoryCard({ contact: c, canEdit, onFollowups, onRecord }: {
  contact: ContactRecord; canEdit: boolean;
  onFollowups: (f: { followups_stopped: boolean; followups_stopped_reason: string | null; engagement_status: string }) => Promise<boolean>;
  onRecord: (h: { kind: string; date: string | null; campaign_reference: string | null; summary: string }) => Promise<boolean>;
}) {
  const id = useId();
  const [stopped, setStopped] = useState(c.followups_stopped);
  const [stopReason, setStopReason] = useState(c.followups_stopped_reason ?? "");
  const [engagement, setEngagement] = useState(c.engagement_status);
  const [kind, setKind] = useState("marketing_contact_recorded");
  const [date, setDate] = useState("");
  const [ref, setRef] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState<"f" | "h" | null>(null);
  return (
    <Card>
      <CardHeader title="Contact frequency & follow-ups" description="Known history only — nothing here is estimated" icon={<MessageSquareText className="size-[18px]" />} />
      <CardBody className="space-y-5 text-sm">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Item label="Last marketing email" value={c.last_marketing_contact_at ? formatDate(c.last_marketing_contact_at) : null} empty="None recorded" />
          <Item label="Last campaign reference" value={c.last_campaign_reference} empty="None recorded" />
          <Item label="Last reply" value={c.last_reply_at ? formatDate(c.last_reply_at) : null} empty="None recorded" />
          <Item label="Follow-ups" value={c.followups_stopped ? `Stopped${c.followups_stopped_at ? ` on ${formatDate(c.followups_stopped_at)}` : ""}` : "Allowed"} />
        </dl>
        {canEdit && (
          <>
            <form
              className="grid gap-3 border-t border-line pt-4 md:grid-cols-2"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy("f");
                await onFollowups({ followups_stopped: stopped, followups_stopped_reason: stopped ? stopReason.trim() || null : null, engagement_status: engagement });
                setBusy(null);
              }}
            >
              <label className="flex min-h-11 items-center gap-3 md:col-span-2">
                <input type="checkbox" className="size-5 accent-brand" checked={stopped} onChange={(e) => setStopped(e.target.checked)} />
                <span className="font-semibold text-navy">Stop all follow-ups to this customer</span>
              </label>
              {stopped && (
                <Field id={`${id}-sr`} label="Reason" className="md:col-span-2">
                  <Input id={`${id}-sr`} value={stopReason} onChange={(e) => setStopReason(e.target.value)} maxLength={500} />
                </Field>
              )}
              <Field id={`${id}-eng`} label="Engagement status">
                <Select id={`${id}-eng`} value={engagement} onChange={(e) => setEngagement(e.target.value as typeof engagement)}>
                  <option value="unknown">Unknown</option>
                  <option value="engaged">Engaged</option>
                  <option value="not_engaged">Not engaged</option>
                </Select>
              </Field>
              <div className="flex items-end"><Button type="submit" variant="secondary" loading={busy === "f"}>Save follow-up settings</Button></div>
            </form>
            <form
              className="grid gap-3 border-t border-line pt-4 md:grid-cols-2"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy("h");
                const ok = await onRecord({ kind, date: date || null, campaign_reference: ref.trim() || null, summary: summary.trim() });
                setBusy(null);
                if (ok) { setDate(""); setRef(""); setSummary(""); }
              }}
            >
              <p className="text-xs text-muted md:col-span-2">Record a past contact or reply only when the client has told you it happened.</p>
              <Field id={`${id}-k`} label="Entry type">
                <Select id={`${id}-k`} value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="marketing_contact_recorded">Past marketing email (known)</option>
                  <option value="reply_recorded">Customer reply (known)</option>
                  <option value="note">Note</option>
                </Select>
              </Field>
              <Field id={`${id}-d`} label="Date">
                <Input id={`${id}-d`} type="date" value={date} onChange={(e) => setDate(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
              </Field>
              <Field id={`${id}-cr`} label="Campaign reference">
                <Input id={`${id}-cr`} value={ref} onChange={(e) => setRef(e.target.value)} maxLength={200} />
              </Field>
              <Field id={`${id}-s`} label="Summary" required>
                <Input id={`${id}-s`} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={500} />
              </Field>
              <div><Button type="submit" variant="secondary" loading={busy === "h"} disabled={summary.trim().length < 3}>Add to history</Button></div>
            </form>
          </>
        )}
      </CardBody>
    </Card>
  );
}

const EVIDENCE_LABELS: Record<string, string> = {
  basis: "Permission basis", lawful_basis: "Lawful basis", subscriber_type: "Subscriber type", source: "Evidence held at",
  reference: "Evidence reference", consent_date: "Consent date", evidence_date: "Evidence date", scope: "Permission covers", notes: "Notes",
};

function EvidenceList({ value }: { value: unknown }) {
  if (!value || typeof value !== "object") return null;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== null && v !== "" && v !== undefined);
  if (!entries.length) return <p className="text-xs text-muted">Nothing recorded.</p>;
  return (
    <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
      {entries.map(([k, v]) => (
        <div key={k} className="min-w-0"><dt className="inline text-muted">{EVIDENCE_LABELS[k] ?? k}: </dt><dd className="inline break-words text-navy">{String(v).replaceAll("_", " ")}</dd></div>
      ))}
    </dl>
  );
}

function Timeline({ events, batches }: { events: ContactEvent[]; batches: Record<string, EligibilityBatchRecord> }) {
  return (
    <Card>
      <CardHeader title="Contact history" description="Every change to this record is logged" icon={<History className="size-[18px]" />} />
      {events.length === 0 ? (
        <p className="px-5 py-6 text-sm text-muted sm:px-6">No history yet.</p>
      ) : (
        <ol className="divide-y divide-line">
          {events.map((e) => (
            <li key={e.id} className="flex gap-3 px-5 py-3 sm:px-6">
              <NotebookPen className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
              <div className="min-w-0 text-sm">
                <p className="text-navy">
                  {e.summary}{e.campaign_reference ? ` · ${e.campaign_reference}` : ""}
                  {e.details?.mode === "batch" && <span className="ml-2 rounded bg-brand-50 px-1.5 py-0.5 text-xs font-semibold text-brand-700">Bulk review</span>}
                </p>
                <p className="text-xs text-muted">{e.actor_name ?? "System"} · {formatDateTime(e.occurred_at)} · {e.source}</p>
                {e.event_type === "eligibility_changed" && e.details?.evidence ? (
                  <details className="mt-1.5">
                    <summary className="min-h-8 cursor-pointer py-1 text-xs font-medium text-brand-700">Evidence at the time</summary>
                    <div className="space-y-2 rounded-lg bg-canvas p-2.5">
                      <EvidenceList value={e.details.evidence} />
                      {e.details.batch_id && batches[String(e.details.batch_id)]?.limitations ? (
                        <p className="text-xs text-muted">Known limitations: {batches[String(e.details.batch_id)].limitations}</p>
                      ) : null}
                      {e.details.previous ? (
                        <details>
                          <summary className="cursor-pointer text-xs text-muted">Before this change</summary>
                          <EvidenceList value={e.details.previous} />
                        </details>
                      ) : null}
                    </div>
                  </details>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function Item({ label, value, empty = "Not recorded" }: { label: string; value: ReactNode; empty?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="break-words text-navy">{value || <span className="text-muted">{empty}</span>}</dd>
    </div>
  );
}
