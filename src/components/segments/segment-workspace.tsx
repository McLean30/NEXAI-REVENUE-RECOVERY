"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Layers, Loader2, RefreshCw, Save, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatNumber } from "@/lib/format";
import { BASIS_LABELS, SEGMENT_BASES, type SegmentBasis } from "@/lib/segmentation/engine";
import type { SavedSegment, SegmentWorkspace as Workspace, SuggestionView } from "@/lib/data/segments";
import { createSegmentAction, recalculateSegmentAction } from "@/lib/actions/segments";
import { BucketCounts } from "./segment-counts";

/** Suggested groups (from the stored records) and the client's saved segments. */
export function SegmentWorkspace({ clientId, workspace, canEdit }: { clientId: string; workspace: Workspace; canEdit: boolean }) {
  const result = workspace.result;
  if (!result) return null;
  return (
    <div className="space-y-6 lg:space-y-8">
      <SavedSegmentList segments={workspace.saved} canEdit={canEdit} />
      <Card data-testid="segment-suggestions">
        <CardHeader
          title="Suggested customer groups"
          description={`Calculated from ${formatNumber(result.total)} stored records using fixed, explainable rules. Nothing is guessed.`}
          icon={<Sparkles className="size-[18px]" />}
          action={<BasisPicker clientId={clientId} basis={result.basis} coverage={result.coverage} total={result.total} />}
        />
        <CardBody className="space-y-5">
          {result.limitations.length > 0 && (
            <div className="rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4" data-testid="segment-limitations">
              <p className="flex items-center gap-2 font-semibold text-[#8a4b00]"><AlertTriangle className="size-4" aria-hidden /> What this data can and can&rsquo;t tell us</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[#6b3a00]">
                {result.limitations.map((l) => <li key={l}>{l}</li>)}
              </ul>
            </div>
          )}
          {result.suggestions.length > 0 && <CountsExplained result={result} />}
          {result.suggestions.length === 0 ? (
            <p className="text-sm text-muted">No groups can be suggested from this client&rsquo;s records yet.</p>
          ) : (
            <ul className="grid gap-4 lg:grid-cols-2">
              {result.suggestions.map((s) => <SuggestionCard key={s.key} clientId={clientId} s={s} canEdit={canEdit} overlaps={overlapText(s, result)} />)}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

/** Why group sizes can add up to more than the number of customers. */
function CountsExplained({ result }: { result: NonNullable<Workspace["result"]> }) {
  const r = result.reconciliation;
  const word = BASIS_LABELS[result.basis];
  const missingGroup = result.suggestions.find((s) => s.rule.match === "missing");
  const multiGroup = result.suggestions.find((s) => s.rule.match === "multiple");
  return (
    <details className="rounded-xl border border-line bg-canvas p-4" data-testid="segment-reconciliation" open={r.groupedMoreThanOnce > 0}>
      <summary className="flex cursor-pointer items-center gap-2 font-semibold text-navy"><Layers className="size-4" aria-hidden /> How the numbers add up</summary>
      <ul className="mt-3 space-y-1.5 text-sm text-ink">
        <li><strong>{formatNumber(r.unique)}</strong> unique customers. Every eligibility and audience count counts each person once.</li>
        <li><strong>{formatNumber(r.groupedOnce)}</strong> are in exactly one group.</li>
        {r.groupedMoreThanOnce > 0 && (
          <li data-testid="reconciliation-overlap">
            <strong>{formatNumber(r.groupedMoreThanOnce)}</strong> are in more than one group, so the group sizes add up to <strong>{formatNumber(r.sumOfGroups)}</strong>
            {" "}({formatNumber(r.extraCounts)} more than the {formatNumber(r.unique - r.ungrouped)} customers they cover).
          </li>
        )}
        {r.multiValue > 0 && (
          <li>
            {formatNumber(r.multiValue)} {r.multiValue === 1 ? "customer has" : "customers have"} more than one {word.singular} recorded. They are counted in each matching group
            {multiGroup ? <> and again in &ldquo;{multiGroup.name}&rdquo;</> : null}.
          </li>
        )}
        {r.missing > 0 && <li>{formatNumber(r.missing)} {r.missing === 1 ? "customer has" : "customers have"} no {word.singular} recorded{missingGroup ? <> and {r.missing === 1 ? "is" : "are"} only in &ldquo;{missingGroup.name}&rdquo;</> : null}.</li>}
        {r.ungrouped > 0 && <li>{formatNumber(r.ungrouped)} {r.ungrouped === 1 ? "customer isn't" : "customers aren't"} in any suggested group.</li>}
      </ul>
      {r.combinations.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Customers in more than one group</p>
          <ul className="mt-1 space-y-1 text-sm text-ink" data-testid="reconciliation-combinations">
            {r.combinations.slice(0, 12).map((c) => <li key={c.keys.join("|")}>{c.names.join(" + ")}: <strong>{formatNumber(c.count)}</strong></li>)}
          </ul>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">
        Being in two groups never means two emails: when a campaign&rsquo;s audience is prepared, people already in another campaign&rsquo;s Brevo list or draft are left out by default, and every address is included once.
      </p>
    </details>
  );
}

function overlapText(s: SuggestionView, result: NonNullable<Workspace["result"]>): string | null {
  const names = new Map(result.suggestions.map((x) => [x.key, x.name]));
  const parts = result.overlaps
    .filter((o) => o.a === s.key || o.b === s.key)
    .map((o) => `${formatNumber(o.count)} also in “${names.get(o.a === s.key ? o.b : o.a)}”`);
  return parts.length ? parts.join("; ") : null;
}

function BasisPicker({ clientId, basis, coverage, total }: { clientId: string; basis: SegmentBasis; coverage: Record<SegmentBasis, number>; total: number }) {
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  const options = SEGMENT_BASES.filter((b) => coverage[b] > 0 || b === basis);
  if (options.length < 2) return <Badge tone="slate" dot={false}>Grouped by {BASIS_LABELS[basis].field.toLowerCase()}</Badge>;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="sr-only">Group by</label>
      <Select id={id} value={basis} onChange={(e) => start(() => router.push(`/customer-databases/segments?client=${clientId}&basis=${e.target.value}`))}>
        {options.map((b) => <option key={b} value={b}>Group by {BASIS_LABELS[b].field.toLowerCase()} ({formatNumber(coverage[b])}/{formatNumber(total)})</option>)}
      </Select>
      {pending && <Loader2 className="size-4 animate-spin text-muted" aria-label="Loading" />}
    </div>
  );
}

function SuggestionCard({ clientId, s, canEdit, overlaps }: { clientId: string; s: SuggestionView; canEdit: boolean; overlaps: string | null }) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(s.name);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const r = await createSegmentAction({ clientId, name, description: s.explanation.slice(0, 500), opportunity: s.opportunity.key, rule: s.rule });
    setBusy(false);
    if (!r.ok) return toast({ tone: "error", title: "Segment not saved", description: r.message });
    toast({ tone: "success", title: "Segment saved", description: `${name}: ${formatNumber(r.data.change.members)} customers.` });
    setNaming(false);
    router.refresh();
  }

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-line p-4" data-testid="segment-suggestion">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-semibold text-navy">{s.name}</h3>
        {s.savedSegmentId ? <Badge tone="teal">Saved</Badge> : s.smallGroup ? <Badge tone="slate">Small values combined</Badge> : null}
      </div>
      <p className="text-xs text-muted"><strong className="text-navy">Rule:</strong> {s.explanation}</p>
      <BucketCounts counts={s.counts} compact />
      <dl className="grid gap-1 text-sm">
        <div className="flex flex-wrap gap-x-2"><dt className="text-muted">Most recent purchase:</dt><dd className="text-navy">{s.latestPurchase ? formatDate(s.latestPurchase) : "Not recorded"}{s.unknownDates ? ` · ${formatNumber(s.unknownDates)} undated` : ""}</dd></div>
        <div className="flex flex-wrap gap-x-2"><dt className="text-muted">Opportunity:</dt><dd className="text-navy">{s.opportunity.label}</dd></div>
      </dl>
      <p className="text-xs text-muted">{s.opportunity.reason}</p>
      {overlaps && <p className="flex gap-1.5 text-xs text-[#8a4b00]"><Layers className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Overlap: {overlaps}</p>}
      <div className="mt-auto flex flex-wrap items-end gap-2 pt-1">
        {s.savedSegmentId ? (
          <Link href={`/customer-databases/segments/${s.savedSegmentId}`} className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-brand hover:underline">
            Open segment <ArrowRight className="size-4" aria-hidden />
          </Link>
        ) : canEdit && (naming ? (
          <>
            <Field id={id} label="Segment name" className="min-w-0 flex-1">
              <Input id={id} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Button onClick={save} loading={busy} disabled={name.trim().length < 2} icon={<Save className="size-4" aria-hidden />}>Save</Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => setNaming(true)} icon={<Save className="size-4" aria-hidden />}>Save as segment</Button>
        ))}
      </div>
    </li>
  );
}

export function SavedSegmentList({ segments, canEdit }: { segments: SavedSegment[]; canEdit: boolean }) {
  return (
    <Card data-testid="saved-membership-segments">
      <CardHeader title="Your segments" description="Saved groups with their members. Eligibility is re-checked live for every count." icon={<CheckCircle2 className="size-[18px]" />} />
      {segments.length === 0 ? (
        <p className="px-5 pb-6 text-sm text-muted sm:px-6">No segments saved yet. Save one of the suggested groups below to start.</p>
      ) : (
        <ul className="grid gap-4 p-4 sm:p-5 md:grid-cols-2">
          {segments.map((s) => <SavedSegmentCard key={s.id} s={s} canEdit={canEdit} />)}
        </ul>
      )}
    </Card>
  );
}

function SavedSegmentCard({ s, canEdit }: { s: SavedSegment; canEdit: boolean }) {
  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-line p-4" data-testid="saved-segment">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Link href={`/customer-databases/segments/${s.id}`} className="font-semibold text-navy hover:text-brand hover:underline">{s.name}</Link>
        {s.campaigns.length > 0 && <Badge tone="blue">{s.campaigns.length} campaign{s.campaigns.length > 1 ? "s" : ""}</Badge>}
      </div>
      <p className="text-xs text-muted"><strong className="text-navy">Rule:</strong> {s.ruleText}</p>
      <BucketCounts counts={s.counts} compact />
      <dl className="grid gap-1 text-sm">
        <div className="flex flex-wrap gap-x-2"><dt className="text-muted">Most recent purchase:</dt><dd className="text-navy">{s.latestPurchase ? formatDate(s.latestPurchase) : "Not recorded"}</dd></div>
        {s.opportunity && <div className="flex flex-wrap gap-x-2"><dt className="text-muted">Opportunity:</dt><dd className="text-navy">{s.opportunity.label}</dd></div>}
        {s.counts.excluded > 0 && <div className="flex flex-wrap gap-x-2"><dt className="text-muted">Excluded by you:</dt><dd className="text-navy">{formatNumber(s.counts.excluded)}</dd></div>}
      </dl>
      <StaleNote s={s} canEdit={canEdit} />
      <Link href={`/customer-databases/segments/${s.id}`} className="mt-auto inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-brand hover:underline">
        View members <ArrowRight className="size-4" aria-hidden />
      </Link>
    </li>
  );
}

export function StaleNote({ s, canEdit }: { s: Pick<SavedSegment, "id" | "changedSince" | "recalculatedAt">; canEdit: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  async function recalc() {
    setBusy(true);
    const r = await recalculateSegmentAction(s.id);
    setBusy(false);
    if (!r.ok) return toast({ tone: "error", title: "Not recalculated", description: r.message });
    toast({ tone: "success", title: "Members recalculated", description: `${formatNumber(r.data.added)} added, ${formatNumber(r.data.removed)} removed. Exclusions kept.` });
    router.refresh();
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      {s.changedSince > 0 ? (
        <span className="text-[#8a4b00]">These counts are a saved list{s.recalculatedAt ? ` from ${formatDate(s.recalculatedAt)}` : ""}; {formatNumber(s.changedSince)} customer record{s.changedSince > 1 ? "s have" : " has"} been added or changed since, so Customer Intelligence (which counts live) can differ. Recalculate to bring it up to date.</span>
      ) : (
        <span>Up to date{s.recalculatedAt ? ` · calculated ${formatDate(s.recalculatedAt)}` : ""}.</span>
      )}
      {canEdit && (
        <Button variant="ghost" size="sm" onClick={recalc} loading={busy} icon={<RefreshCw className="size-3.5" aria-hidden />}>Recalculate</Button>
      )}
    </div>
  );
}
