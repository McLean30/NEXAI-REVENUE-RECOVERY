"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Archive, Filter, Loader2, Save, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { EFFECTIVE_ELIGIBILITY, ELIGIBILITY_LABELS } from "@/lib/contacts/eligibility";
import {
  ACTIVITY_OPTIONS, FOLLOWUP_OPTIONS, LAST_CONTACT_OPTIONS, SEGMENT_PRESETS, compactFilters, describeFilters, type SegmentFilters,
} from "@/lib/contacts/segments";
import { archiveSegmentAction, previewSegmentAction, saveSegmentAction } from "@/lib/actions/contacts";
import type { SegmentRecord } from "@/lib/contacts/types";

/** Total in segment vs eligible for marketing — always shown side by side, never merged. */
export function SegmentCounts({ total, eligible, loading, large }: { total: number | null; eligible: number | null; loading?: boolean; large?: boolean }) {
  const n = (v: number | null) => (loading || v === null ? "…" : formatNumber(v));
  return (
    <dl className={cn("grid grid-cols-2 gap-2", large && "gap-3")}>
      <div className="rounded-xl bg-canvas p-3">
        <dt className="text-xs font-medium text-muted">Contacts in segment</dt>
        <dd className={cn("font-display font-bold text-navy tabular", large ? "text-3xl" : "text-xl")}>{n(total)}</dd>
      </div>
      <div className="rounded-xl bg-teal-50 p-3">
        <dt className="text-xs font-medium text-teal-700">Eligible for marketing now</dt>
        <dd className={cn("font-display font-bold text-teal-700 tabular", large ? "text-3xl" : "text-xl")}>{n(eligible)}</dd>
      </div>
    </dl>
  );
}

export function SegmentBuilder({ clientId, canEdit }: { clientId: string; canEdit: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [filters, setFilters] = useState<SegmentFilters>({});
  const [counts, setCounts] = useState<{ total: number; eligible: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Never show the previous filter's numbers next to the new filters.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- immediate loading state while the debounced count runs
    setLoading(true);
    const t = setTimeout(async () => {
      const res = await previewSegmentAction(clientId, compactFilters(filters));
      if (cancelled) return;
      setLoading(false);
      if (res.ok) setCounts(res.data);
      else toast({ tone: "error", title: "Couldn't count contacts", description: res.message });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [clientId, filters, toast]);

  const set = <K extends keyof SegmentFilters>(k: K, v: SegmentFilters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const toggleEligibility = (s: (typeof EFFECTIVE_ELIGIBILITY)[number]) =>
    setFilters((f) => {
      const cur = new Set(f.eligibility ?? []);
      if (cur.has(s)) cur.delete(s);
      else cur.add(s);
      return { ...f, eligibility: [...cur] };
    });

  async function save() {
    setSaving(true);
    const res = await saveSegmentAction({ clientId, name, description: description || null, filters: compactFilters(filters) });
    setSaving(false);
    if (!res.ok) return toast({ tone: "error", title: "Segment not saved", description: res.message });
    toast({ tone: "success", title: "Segment saved", description: name });
    setName("");
    setDescription("");
    router.refresh();
  }

  return (
    <Card>
      <CardHeader title="Build a segment" description="Counts update as you change the filters" icon={<Filter className="size-[18px]" />} />
      <CardBody className="space-y-5">
        <div>
          <p className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Start from</p>
          <div className="-mx-1 flex flex-wrap gap-2">
            {SEGMENT_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => { setFilters(p.filters); setName(p.name); setDescription(p.description); }}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm font-medium text-navy transition-colors hover:border-brand hover:bg-brand-50"
              >
                <Sparkles className="size-3.5 text-brand" aria-hidden /> {p.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Field id={`${id}-a`} label="Last purchase">
            <Select id={`${id}-a`} value={filters.activity ?? "any"} onChange={(e) => set("activity", e.target.value as SegmentFilters["activity"])}>
              {Object.entries(ACTIVITY_OPTIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-lc`} label="Last marketing contact">
            <Select id={`${id}-lc`} value={filters.last_contact ?? "any"} onChange={(e) => set("last_contact", e.target.value as SegmentFilters["last_contact"])}>
              {Object.entries(LAST_CONTACT_OPTIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-pf`} label="Purchased from">
            <Input id={`${id}-pf`} type="date" value={filters.purchase_from ?? ""} onChange={(e) => set("purchase_from", e.target.value || undefined)} />
          </Field>
          <Field id={`${id}-pt`} label="Purchased up to">
            <Input id={`${id}-pt`} type="date" value={filters.purchase_to ?? ""} onChange={(e) => set("purchase_to", e.target.value || undefined)} />
          </Field>
          <Field id={`${id}-sv`} label="Service or product contains">
            <Input id={`${id}-sv`} value={filters.service ?? ""} onChange={(e) => set("service", e.target.value)} maxLength={100} placeholder="e.g. boiler" />
          </Field>
          <Field id={`${id}-cat`} label="Category contains">
            <Input id={`${id}-cat`} value={filters.category ?? ""} onChange={(e) => set("category", e.target.value)} maxLength={100} />
          </Field>
          <Field id={`${id}-ct`} label="Customer type contains">
            <Input id={`${id}-ct`} value={filters.customer_type ?? ""} onChange={(e) => set("customer_type", e.target.value)} maxLength={100} />
          </Field>
          <Field id={`${id}-fu`} label="Follow-up status">
            <Select id={`${id}-fu`} value={filters.followups ?? "any"} onChange={(e) => set("followups", e.target.value as SegmentFilters["followups"])}>
              {Object.entries(FOLLOWUP_OPTIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
        </div>

        <fieldset>
          <legend className="text-sm font-semibold text-navy">Marketing eligibility <span className="font-normal text-muted">(none selected = any)</span></legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {EFFECTIVE_ELIGIBILITY.map((s) => {
              const on = filters.eligibility?.includes(s) ?? false;
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleEligibility(s)}
                  className={cn(
                    "inline-flex min-h-10 items-center rounded-full border px-3.5 text-sm font-medium transition-colors",
                    on ? "border-navy bg-navy text-white" : "border-line bg-surface text-navy hover:bg-canvas",
                  )}
                >
                  {ELIGIBILITY_LABELS[s]}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div aria-live="polite">
          <SegmentCounts total={counts?.total ?? null} eligible={counts?.eligible ?? null} loading={loading} large />
          <p className="mt-2 flex items-center gap-2 text-xs text-muted">
            {loading && <Loader2 className="size-3 animate-spin" aria-hidden />}
            {describeFilters(compactFilters(filters)).join(" · ")}
          </p>
        </div>

        {canEdit && (
          <div className="grid gap-3 border-t border-line pt-5 md:grid-cols-[1fr_1fr_auto] md:items-end">
            <Field id={`${id}-name`} label="Segment name" required>
              <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Dormant boiler customers" />
            </Field>
            <Field id={`${id}-desc`} label="Description">
              <Input id={`${id}-desc`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
            </Field>
            <Button onClick={save} loading={saving} disabled={name.trim().length < 2} icon={<Save className="size-4" aria-hidden />}>Save segment</Button>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

export function SavedSegments({ segments, canEdit }: { segments: SegmentRecord[]; canEdit: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [archiving, setArchiving] = useState<SegmentRecord | null>(null);
  const [busy, setBusy] = useState(false);
  if (segments.length === 0) return <p className="px-5 py-6 text-sm text-muted sm:px-6">No saved segments yet.</p>;
  return (
    <>
      <ul className="grid gap-4 p-4 sm:p-5 md:grid-cols-2">
        {segments.map((s) => (
          <li key={s.id} className="rounded-2xl border border-line p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-semibold text-navy">{s.name}</h3>
                {s.description && <p className="text-sm text-muted">{s.description}</p>}
              </div>
              {canEdit && (
                <button type="button" onClick={() => setArchiving(s)} className="grid size-10 shrink-0 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-navy" title="Archive segment">
                  <Archive className="size-4" aria-hidden /><span className="sr-only">Archive {s.name}</span>
                </button>
              )}
            </div>
            <p className="mt-2 text-xs text-muted">{describeFilters(s.filters).join(" · ")}</p>
            <div className="mt-3"><SegmentCounts total={s.total} eligible={s.eligible} /></div>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={archiving !== null}
        title={`Archive "${archiving?.name}"?`}
        description="The segment is hidden from this list. Contacts are not affected."
        confirmLabel="Archive segment"
        loading={busy}
        onCancel={() => setArchiving(null)}
        onConfirm={async () => {
          if (!archiving) return;
          setBusy(true);
          const res = await archiveSegmentAction(archiving.id);
          setBusy(false);
          setArchiving(null);
          if (!res.ok) toast({ tone: "error", title: "Not archived", description: res.message });
          else router.refresh();
        }}
      />
    </>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted">{children}</p>;
}
