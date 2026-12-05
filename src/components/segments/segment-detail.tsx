"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Ban, PenLine, Search, Undo2 } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BASIS_LABELS, BUCKET_LABELS, BUCKETS, type Bucket, type SegmentBasis, type SegmentRule } from "@/lib/segmentation/engine";
import type { MemberRow } from "@/lib/data/segments";
import { setMemberExclusionAction, updateSegmentAction } from "@/lib/actions/segments";

export const BUCKET_TONES: Record<Bucket, Tone> = { eligible: "teal", unverified: "amber", ineligible: "slate", suppressed: "rose" };

export function BucketBadge({ bucket }: { bucket: Bucket }) {
  return <Badge tone={BUCKET_TONES[bucket]}>{BUCKET_LABELS[bucket]}</Badge>;
}

/** Search, filter and tab controls for the member list (they change the URL so the server re-queries). */
export function MemberFilters({ search, bucket, excluded, excludedCount }: { search: string; bucket: Bucket | null; excluded: boolean; excludedCount: number }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const id = useId();
  const [q, setQ] = useState(search);
  const [pending, start] = useTransition();
  const go = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) { if (v) p.set(k, v); else p.delete(k); }
    p.delete("page");
    start(() => router.push(`${path}?${p.toString()}`));
  };
  const tab = "inline-flex min-h-10 items-center rounded-full border px-3.5 text-sm font-medium transition-colors";
  return (
    <div className="space-y-3 px-4 pt-1 pb-3 sm:px-5" aria-busy={pending}>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Members or excluded records">
        <button type="button" role="tab" aria-selected={!excluded} onClick={() => go({ excluded: null })} className={cn(tab, !excluded ? "border-navy bg-navy text-white" : "border-line bg-surface text-navy")}>Members</button>
        <button type="button" role="tab" aria-selected={excluded} onClick={() => go({ excluded: "1" })} className={cn(tab, excluded ? "border-navy bg-navy text-white" : "border-line bg-surface text-navy")}>Excluded ({formatNumber(excludedCount)})</button>
      </div>
      <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); go({ q: q.trim() || null }); }}>
        <Field id={`${id}-q`} label="Search name, email, reference or value">
          <Input id={`${id}-q`} value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} type="search" />
        </Field>
        <Field id={`${id}-b`} label="Eligibility">
          <Select id={`${id}-b`} value={bucket ?? ""} onChange={(e) => go({ bucket: e.target.value || null })}>
            <option value="">All</option>
            {BUCKETS.map((b) => <option key={b} value={b}>{BUCKET_LABELS[b]}</option>)}
          </Select>
        </Field>
        <Button type="submit" variant="secondary" icon={<Search className="size-4" aria-hidden />}>Search</Button>
      </form>
    </div>
  );
}

export function MemberList({ segmentId, members, canEdit, excluded }: { segmentId: string; members: MemberRow[]; canEdit: boolean; excluded: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [target, setTarget] = useState<MemberRow | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function apply(row: MemberRow, exclude: boolean, why?: string) {
    setBusy(true);
    const r = await setMemberExclusionAction({ segmentId, contactId: row.contactId, exclude, ...(exclude ? { reason: why } : {}) });
    setBusy(false);
    if (!r.ok) return toast({ tone: "error", title: "Not changed", description: r.message });
    toast({ tone: "success", title: exclude ? "Record excluded" : "Record included again", description: row.name });
    setTarget(null);
    setReason("");
    router.refresh();
  }

  if (members.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted sm:px-5">{excluded ? "No records have been excluded from this segment." : "No members match these filters."}</p>;
  }
  return (
    <>
      <ul className="divide-y divide-line border-t border-line" data-testid="segment-members">
        {members.map((m) => (
          <li key={m.contactId} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="min-w-0">
              <Link href={`/customer-databases/contacts/${m.contactId}`} className="font-semibold text-navy hover:text-brand hover:underline">{m.name}</Link>
              <p className="truncate text-sm text-muted">{m.email ?? "No email address"}{m.reference ? ` · ${m.reference}` : ""}</p>
              <p className="text-xs text-muted">
                {m.matchedValues.length ? `Matched: ${m.matchedValues.join(", ")}` : `Recorded: ${m.service ?? "nothing"}`}
                {" · "}Last purchase {m.lastPurchaseDate ? formatDate(m.lastPurchaseDate) : "not recorded"}
              </p>
              {m.exclusionReason && <p className="text-xs text-[#8a4b00]">Excluded: {m.exclusionReason}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <BucketBadge bucket={m.bucket} />
              {canEdit && (excluded ? (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => apply(m, false)} icon={<Undo2 className="size-3.5" aria-hidden />}>Include again</Button>
              ) : (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setTarget(m)} icon={<Ban className="size-3.5" aria-hidden />}>Exclude</Button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={target !== null}
        title={`Exclude ${target?.name ?? "this record"}?`}
        description="The record stays in the customer database and keeps its eligibility. It is left out of this segment, its counts and any campaign audience for it, and stays excluded when the segment is recalculated."
        confirmLabel="Exclude record"
        loading={busy}
        onCancel={() => { setTarget(null); setReason(""); }}
        onConfirm={() => { if (target && reason.trim().length >= 3) void apply(target, true, reason.trim()); else toast({ tone: "error", title: "Reason needed", description: "Give a short reason (at least 3 characters)." }); }}
      >
        <Field id={`${id}-why`} label="Reason" required hint="For example: test record, duplicate, not relevant to this group.">
          <Input id={`${id}-why`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </ConfirmDialog>
    </>
  );
}

/** Rename the segment and adjust its rule (values and optional purchase window). Saving a new rule recalculates members. */
export function EditSegment({ segmentId, name, description, rule, values, basis }: {
  segmentId: string; name: string; description: string | null; rule: SegmentRule | null;
  values: { key: string; label: string; count: number }[]; basis: SegmentBasis | null;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(name);
  const [d, setD] = useState(description ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set(rule?.values ?? []));
  const [from, setFrom] = useState(rule?.purchase_from ?? "");
  const [to, setTo] = useState(rule?.purchase_to ?? "");
  const [busy, setBusy] = useState(false);
  const editableValues = rule?.match === "values";

  async function save() {
    setBusy(true);
    const nextRule = rule ? {
      version: 1, basis: rule.basis, match: rule.match,
      ...(rule.match === "values" ? { values: [...selected] } : {}),
      ...(from ? { purchase_from: from } : {}), ...(to ? { purchase_to: to } : {}),
    } : undefined;
    const ruleChanged = nextRule && JSON.stringify(nextRule) !== JSON.stringify({ ...rule, purchase_from: rule?.purchase_from || undefined, purchase_to: rule?.purchase_to || undefined });
    const r = await updateSegmentAction({ segmentId, name: n, description: d || null, ...(ruleChanged ? { rule: nextRule } : {}) });
    setBusy(false);
    if (!r.ok) return toast({ tone: "error", title: "Not saved", description: r.message });
    toast({ tone: "success", title: "Segment saved", description: r.data.change ? `${formatNumber(r.data.change.added)} added, ${formatNumber(r.data.change.removed)} removed.` : n });
    setOpen(false);
    router.refresh();
  }

  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)} icon={<PenLine className="size-4" aria-hidden />}>Rename or adjust rule</Button>;
  return (
    <Card className="border-brand/40">
      <CardHeader title="Rename or adjust rule" description="Changing the rule recalculates the members. Exclusions are kept." icon={<PenLine className="size-[18px]" />} />
      <CardBody className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id={`${id}-n`} label="Name" required><Input id={`${id}-n`} value={n} maxLength={80} onChange={(e) => setN(e.target.value)} /></Field>
          <Field id={`${id}-d`} label="Description"><Textarea id={`${id}-d`} rows={2} value={d} maxLength={500} onChange={(e) => setD(e.target.value)} /></Field>
        </div>
        {editableValues && (
          <fieldset>
            <legend className="text-sm font-semibold text-navy">Include customers whose {BASIS_LABELS[basis ?? "service"].field.toLowerCase()} is:</legend>
            <div className="mt-2 grid max-h-72 gap-1 overflow-auto rounded-xl border border-line p-2 sm:grid-cols-2">
              {values.map((v) => (
                <label key={v.key} className="flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm hover:bg-canvas">
                  <input type="checkbox" className="size-4" checked={selected.has(v.key)}
                    onChange={(e) => setSelected((s) => { const x = new Set(s); if (e.target.checked) x.add(v.key); else x.delete(v.key); return x; })} />
                  <span className="min-w-0 flex-1 truncate text-navy">{v.label}</span>
                  <span className="text-xs text-muted tabular">{formatNumber(v.count)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {rule && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id={`${id}-f`} label="Last purchase from (optional)"><Input id={`${id}-f`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field id={`${id}-t`} label="Last purchase up to (optional)"><Input id={`${id}-t`} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={save} loading={busy} disabled={n.trim().length < 2 || (editableValues && selected.size === 0)}>Save</Button>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
        </div>
      </CardBody>
    </Card>
  );
}
