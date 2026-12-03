"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, ClipboardCheck, Eye, Info, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { EligibilityBadge } from "@/components/contacts/eligibility-badge";
import { cn } from "@/lib/utils";
import { formatDate, formatNumber } from "@/lib/format";
import {
  BULK_ACTIONS, BULK_ACTION_LABELS, OUTCOME_LABELS, ROUTES, ROUTE_INFO, changeProblems, outcomeLabel,
  type BatchPreview, type BulkAction, type Change, type Route, type Selection,
} from "@/lib/contacts/bulk-review";
import {
  LAWFUL_BASES, LAWFUL_BASIS_LABELS, SUBSCRIBER_TYPES, SUBSCRIBER_TYPE_LABELS, SUPPRESSION_REASONS, SUPPRESSION_REASON_LABELS,
  type LawfulBasis, type SubscriberType, type SuppressionReason,
} from "@/lib/contacts/eligibility";
import type { SegmentFilters } from "@/lib/contacts/segments";
import type { ContactListRow } from "@/lib/contacts/types";
import { applyEligibilityBatchAction, previewEligibilityBatchAction } from "@/lib/actions/contacts";

/*
 * Bulk eligibility review. Choose contacts (individually, a page, or everything
 * matching the filters, minus exclusions), describe the evidence, preview
 * exactly what would change, then the owner confirms by typing the count.
 * The database re-checks every rule and refuses if anything changed.
 */

interface Props {
  clientId: string;
  clientName: string;
  rows: ContactListRow[];
  totalMatching: number;
  filters: SegmentFilters;
  search: string;
  filterSummary: string;
  canApply: boolean;
}

type Picked = { mode: "ids"; ids: Set<string> } | { mode: "all"; excluded: Set<string> };

const MAX_IDS = 5000;

export function BulkReview({ clientId, clientName, rows, totalMatching, filters, search, filterSummary, canApply }: Props) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [picked, setPicked] = useState<Picked>({ mode: "ids", ids: new Set() });
  const [action, setAction] = useState<BulkAction>("record_evidence");
  const [route, setRoute] = useState<Route | "">("");
  const [subscriber, setSubscriber] = useState<SubscriberType>("unknown");
  const [lawful, setLawful] = useState<LawfulBasis>("not_recorded");
  const [source, setSource] = useState("");
  const [reference, setReference] = useState("");
  const [evidenceDate, setEvidenceDate] = useState("");
  const [scope, setScope] = useState("");
  const [notes, setNotes] = useState("");
  const [limitations, setLimitations] = useState("");
  const [suppressReason, setSuppressReason] = useState<SuppressionReason | "">("");
  const [conf, setConf] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [typed, setTyped] = useState("");
  const [ownerConfirm, setOwnerConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  const positive = BULK_ACTION_LABELS[action].positive;
  const count = picked.mode === "ids" ? picked.ids.size : totalMatching - picked.excluded.size;

  const selection: Selection | null = useMemo(() => {
    if (picked.mode === "ids") return picked.ids.size ? { mode: "ids", ids: [...picked.ids] } : null;
    return { mode: "filter", filters, search: search || undefined, exclude_ids: picked.excluded.size ? [...picked.excluded] : undefined };
  }, [picked, filters, search]);

  const change: Change = useMemo(
    () => ({
      action,
      route: positive && route ? route : undefined,
      subscriber_type: positive ? subscriber : undefined,
      lawful_basis: positive ? lawful : undefined,
      evidence_source: positive ? source.trim() || undefined : undefined,
      evidence_reference: positive ? reference.trim() || undefined : undefined,
      evidence_date: positive ? evidenceDate || undefined : undefined,
      permission_scope: positive ? scope.trim() || undefined : undefined,
      notes: notes.trim() || undefined,
      limitations: limitations.trim() || undefined,
      suppression_reason: action === "suppress" && suppressReason ? suppressReason : undefined,
      confirmations: conf,
      confirmed_by_owner: ownerConfirm,
    }),
    [action, positive, route, subscriber, lawful, source, reference, evidenceDate, scope, notes, limitations, suppressReason, conf, ownerConfirm],
  );
  const problems = useMemo(() => changeProblems(change), [change]);

  // Any change to the selection or the evidence makes the preview stale.
  const fingerprint = JSON.stringify({ selection, change: { ...change, confirmed_by_owner: undefined } });
  const previewedFor = useRef<string | null>(null);
  useEffect(() => {
    if (preview && previewedFor.current !== fingerprint) {
      setPreview(null);
      setTyped("");
      setOwnerConfirm(false);
    }
  }, [fingerprint, preview]);

  function chooseRoute(r: Route) {
    setRoute(r);
    setConf((c) => ({ reviewed_evidence: c.reviewed_evidence ?? false }));
    setLawful(ROUTE_INFO[r].defaultLawfulBasis);
    if (r === "corporate_subscriber") setSubscriber("corporate");
    else if (subscriber === "corporate") setSubscriber("unknown");
  }

  const pageIds = rows.map((r) => r.id);
  const isPicked = (cid: string) => (picked.mode === "ids" ? picked.ids.has(cid) : !picked.excluded.has(cid));
  function toggle(cid: string) {
    setPicked((p) => {
      if (p.mode === "ids") {
        const ids = new Set(p.ids);
        if (ids.has(cid)) ids.delete(cid);
        else if (ids.size < MAX_IDS) ids.add(cid);
        return { mode: "ids", ids };
      }
      const excluded = new Set(p.excluded);
      if (excluded.has(cid)) excluded.delete(cid);
      else excluded.add(cid);
      return { mode: "all", excluded };
    });
  }
  const pageAllPicked = pageIds.length > 0 && pageIds.every(isPicked);
  function togglePage() {
    setPicked((p) => {
      if (p.mode === "ids") {
        const ids = new Set(p.ids);
        for (const cid of pageIds) {
          if (pageAllPicked) ids.delete(cid);
          else if (ids.size < MAX_IDS) ids.add(cid);
        }
        return { mode: "ids", ids };
      }
      const excluded = new Set(p.excluded);
      for (const cid of pageIds) {
        if (pageAllPicked) excluded.add(cid);
        else excluded.delete(cid);
      }
      return { mode: "all", excluded };
    });
  }

  async function runPreview() {
    if (!selection) return;
    setError(null);
    setPreviewing(true);
    const res = await previewEligibilityBatchAction({ clientId, selection, change: { ...change, confirmed_by_owner: false } });
    setPreviewing(false);
    if (!res.ok) {
      setError(res.message);
      if (res.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return;
    }
    previewedFor.current = fingerprint;
    setPreview(res.data);
    setTyped("");
    setOwnerConfirm(false);
    requestAnimationFrame(() => previewRef.current?.focus());
  }

  function excludeFlagged() {
    if (!preview) return;
    const flagged = preview.not_applied.filter((c) => c.outcome.startsWith("flag_")).map((c) => c.id);
    setPicked((p) =>
      p.mode === "ids"
        ? { mode: "ids", ids: new Set([...p.ids].filter((x) => !flagged.includes(x))) }
        : { mode: "all", excluded: new Set([...p.excluded, ...flagged]) },
    );
  }

  async function apply() {
    if (!selection || !preview) return;
    setApplying(true);
    setError(null);
    const res = await applyEligibilityBatchAction({ clientId, selection, change: { ...change, confirmed_by_owner: ownerConfirm }, expectedCount: preview.apply });
    setApplying(false);
    if (!res.ok) {
      setError(res.message);
      // The selection may have changed under us: ask for a fresh preview.
      setPreview(null);
      return;
    }
    toast({ tone: "success", title: "Bulk review recorded", description: `${formatNumber(res.data.applied)} contacts updated. The full record is in the review history.` });
    setPicked({ mode: "ids", ids: new Set() });
    setPreview(null);
    setConf({});
    setTyped("");
    setOwnerConfirm(false);
    router.refresh();
  }

  const typedOk = preview !== null && typed.replace(/[,\s]/g, "") === String(preview.apply);
  const flaggedCount = preview ? Object.entries(preview.by_outcome).filter(([k]) => k.startsWith("flag_")).reduce((n, [, v]) => n + v, 0) : 0;

  return (
    <div className="space-y-6">
      {/* ------------------------------------------------------------ 1. choose */}
      <section aria-labelledby={`${id}-s1`} className="rounded-2xl border border-line bg-surface shadow-card">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <h2 id={`${id}-s1`} className="font-semibold text-navy">1. Choose contacts</h2>
            <p className="text-sm text-muted">{filterSummary} · {formatNumber(totalMatching)} matching</p>
          </div>
          <p className="text-sm font-semibold text-navy" aria-live="polite">
            {formatNumber(Math.max(0, count))} selected
            {picked.mode === "all" && picked.excluded.size > 0 && <span className="font-normal text-muted"> ({formatNumber(picked.excluded.size)} excluded)</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 border-b border-line px-4 py-3 sm:px-5">
          <Button size="sm" variant="secondary" onClick={togglePage} disabled={!rows.length}>{pageAllPicked ? "Unselect this page" : "Select this page"}</Button>
          {totalMatching > rows.length && picked.mode === "ids" && (
            <Button size="sm" variant="secondary" onClick={() => setPicked({ mode: "all", excluded: new Set() })} disabled={totalMatching > MAX_IDS}>
              Select all {formatNumber(totalMatching)} matching
            </Button>
          )}
          {(picked.mode === "all" || picked.ids.size > 0) && (
            <Button size="sm" variant="ghost" onClick={() => setPicked({ mode: "ids", ids: new Set() })}>Clear selection</Button>
          )}
        </div>
        {totalMatching > MAX_IDS && <p className="px-4 pt-3 text-xs text-muted sm:px-5">A bulk review covers up to {formatNumber(MAX_IDS)} contacts. Narrow the filters to select everything matching.</p>}
        {rows.length === 0 ? (
          <p className="px-5 py-8 text-sm text-muted">No contacts match these filters.</p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((c) => {
              const name = [c.first_name, c.last_name].filter(Boolean).join(" ") || "Name not recorded";
              return (
                <li key={c.id}>
                  <label className="flex min-h-14 cursor-pointer items-start gap-3 px-4 py-3 hover:bg-canvas/70 sm:px-5">
                    <input type="checkbox" className="mt-1 size-5 shrink-0 accent-brand" checked={isPicked(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${name}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-navy">{name}</span>
                      <span className="block truncate text-sm text-muted">{c.email ?? (c.phone ? `${c.phone} (no email)` : "No email")}</span>
                      <span className="block text-xs text-muted">
                        {c.previous_service ?? "No service recorded"} · Last purchase {c.last_purchase_date ? formatDate(c.last_purchase_date) : "unknown"}
                      </span>
                    </span>
                    <EligibilityBadge value={c.effective_eligibility} />
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ------------------------------------------------------------ 2. change */}
      <section aria-labelledby={`${id}-s2`} className="space-y-5 rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-5">
        <div>
          <h2 id={`${id}-s2`} className="font-semibold text-navy">2. Describe the change and the evidence</h2>
          <p className="text-sm text-muted">
            This records your review of the evidence. It is not legal advice or a certification. A spreadsheet, a purchase history or someone&apos;s say-so
            is not, on its own, evidence of permission.
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-navy">What do you want to do?</legend>
          <div className="grid gap-2 md:grid-cols-2">
            {BULK_ACTIONS.map((a) => (
              <Choice key={a} name={`${id}-action`} checked={action === a} onChange={() => setAction(a)} title={BULK_ACTION_LABELS[a].title} hint={BULK_ACTION_LABELS[a].description} />
            ))}
          </div>
        </fieldset>

        {positive && (
          <>
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold text-navy">Which route does the evidence support?</legend>
              <div className="grid gap-2">
                {ROUTES.map((r) => (
                  <Choice key={r} name={`${id}-route`} checked={route === r} onChange={() => chooseRoute(r)} title={ROUTE_INFO[r].title} hint={ROUTE_INFO[r].summary} />
                ))}
              </div>
              <p className="flex items-start gap-2 text-xs text-muted">
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                If you don&apos;t know whether a contact is a business or an individual, treat them as an individual: the corporate route can&apos;t be used.
              </p>
            </fieldset>

            <div className="grid gap-4 md:grid-cols-2">
              <LabelledField id={`${id}-sub`} label="Subscriber type (PECR)">
                <Select id={`${id}-sub`} value={subscriber} onChange={(e) => setSubscriber(e.target.value as SubscriberType)}>
                  {SUBSCRIBER_TYPES.map((s) => <option key={s} value={s}>{SUBSCRIBER_TYPE_LABELS[s]}</option>)}
                </Select>
              </LabelledField>
              <LabelledField id={`${id}-lawful`} label="Lawful basis (UK GDPR)">
                <Select id={`${id}-lawful`} value={lawful} onChange={(e) => setLawful(e.target.value as LawfulBasis)}>
                  {LAWFUL_BASES.map((s) => <option key={s} value={s}>{LAWFUL_BASIS_LABELS[s]}</option>)}
                </Select>
              </LabelledField>
              <LabelledField id={`${id}-src`} label="Where the evidence is held" hint="e.g. Booking system sales records, signed-up form export">
                <Input id={`${id}-src`} value={source} maxLength={300} onChange={(e) => setSource(e.target.value)} />
              </LabelledField>
              <LabelledField id={`${id}-ref`} label="Evidence reference" hint="A file name, export date or record ID you can find again">
                <Input id={`${id}-ref`} value={reference} maxLength={300} onChange={(e) => setReference(e.target.value)} />
              </LabelledField>
              <LabelledField id={`${id}-date`} label="Date of the evidence (optional)">
                <Input id={`${id}-date`} type="date" value={evidenceDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setEvidenceDate(e.target.value)} />
              </LabelledField>
              <LabelledField id={`${id}-scope`} label="What the permission covers (optional)" hint="e.g. Emails about boiler servicing only">
                <Input id={`${id}-scope`} value={scope} maxLength={500} onChange={(e) => setScope(e.target.value)} />
              </LabelledField>
            </div>

            {route && (
              <fieldset className="space-y-2 rounded-2xl border border-line p-4">
                <legend className="px-1 text-sm font-semibold text-navy">Confirm each condition for {ROUTE_INFO[route].title.toLowerCase()}</legend>
                {ROUTE_INFO[route].checks
                  .filter((k) => k.key !== "lia_completed" || lawful === "legitimate_interests")
                  .map((k) => (
                    <Tick key={k.key} checked={!!conf[k.key]} onChange={(v) => setConf((c) => ({ ...c, [k.key]: v }))}>{k.label}</Tick>
                  ))}
              </fieldset>
            )}
          </>
        )}

        {action === "suppress" && (
          <LabelledField id={`${id}-sr`} label="Suppression reason">
            <Select id={`${id}-sr`} value={suppressReason} onChange={(e) => setSuppressReason(e.target.value as SuppressionReason)}>
              <option value="">Choose…</option>
              {SUPPRESSION_REASONS.map((r) => <option key={r} value={r}>{SUPPRESSION_REASON_LABELS[r]}</option>)}
            </Select>
          </LabelledField>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <LabelledField id={`${id}-notes`} label={action === "mark_ineligible" || action === "suppress" ? "Reason (required)" : "Notes (optional)"}>
            <Textarea id={`${id}-notes`} rows={3} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
          </LabelledField>
          <LabelledField id={`${id}-lim`} label="Known limitations (optional)" hint="Anything the evidence doesn't show, so it is on record">
            <Textarea id={`${id}-lim`} rows={3} value={limitations} maxLength={2000} onChange={(e) => setLimitations(e.target.value)} />
          </LabelledField>
        </div>

        <Tick checked={!!conf.reviewed_evidence} onChange={(v) => setConf((c) => ({ ...c, reviewed_evidence: v }))}>
          I have reviewed the evidence for these contacts myself.
        </Tick>

        {problems.length > 0 && selection && (
          <details className="rounded-xl border border-line bg-canvas p-3 text-sm">
            <summary className="min-h-8 cursor-pointer font-medium text-navy">Still needed before this can be applied ({problems.length})</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </details>
        )}

        <Button onClick={runPreview} disabled={!selection || count <= 0} loading={previewing} icon={<Eye className="size-4" aria-hidden />}>
          {previewing ? "Checking each contact…" : `Preview the change for ${formatNumber(Math.max(0, count))} contacts`}
        </Button>
      </section>

      {/* ----------------------------------------------------------- 3. preview */}
      {preview && (
        <section ref={previewRef} tabIndex={-1} aria-labelledby={`${id}-s3`} className="space-y-5 rounded-2xl border-2 border-brand bg-surface p-4 shadow-card outline-none sm:p-5">
          <div>
            <h2 id={`${id}-s3`} className="font-semibold text-navy">3. Preview and confirm</h2>
            <p className="text-sm text-muted">Every selected contact was checked against the same rules the database applies.</p>
          </div>
          <dl className="grid gap-x-6 gap-y-3 rounded-2xl border border-line p-4 text-sm sm:grid-cols-2">
            <SummaryRow label="Client" value={clientName} />
            <SummaryRow label="Action" value={BULK_ACTION_LABELS[action].title} />
            {positive && route && <SummaryRow label="Route" value={ROUTE_INFO[route].title} />}
            {positive && <SummaryRow label="Evidence" value={[source, reference].filter(Boolean).join(" · ") || "Not given"} />}
            {positive && <SummaryRow label="Subscriber type / lawful basis" value={`${SUBSCRIBER_TYPE_LABELS[subscriber].split(" (")[0]} · ${LAWFUL_BASIS_LABELS[lawful]}`} />}
            <SummaryRow label="Scope" value={picked.mode === "all" ? `All matching: ${filterSummary}` : `${formatNumber(picked.ids.size)} chosen contacts`} />
          </dl>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Figure label="Selected" value={preview.selected} />
            <Figure label="Will change" value={preview.apply} tone="text-teal-700" />
            <Figure label="Already in that state" value={preview.unchanged} />
            <Figure label="Held back" value={preview.selected - preview.apply - preview.unchanged} tone="text-[#8a4b00]" />
          </div>

          {preview.selected - preview.apply - preview.unchanged > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-navy">Held back (not changed by this review)</h3>
              <ul className="space-y-1.5 text-sm">
                {Object.entries(preview.by_outcome)
                  .filter(([k]) => k !== "apply" && k !== "unchanged")
                  .map(([k, n]) => (
                    <li key={k} className={cn("flex items-start justify-between gap-3 rounded-xl px-3 py-2", OUTCOME_LABELS[k]?.tone === "warning" ? "bg-[#fff8ea] text-[#6b3d00]" : "bg-canvas text-ink")}>
                      <span className="flex items-start gap-2">
                        {OUTCOME_LABELS[k]?.tone === "warning" ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <ShieldOff className="mt-0.5 size-4 shrink-0" aria-hidden />}
                        {outcomeLabel(k)}
                      </span>
                      <span className="font-semibold tabular">{formatNumber(n)}</span>
                    </li>
                  ))}
              </ul>
              {flaggedCount > 0 && (
                <p className="text-xs text-muted">
                  Contacts whose details don&apos;t match the evidence are left for you to review one by one; they are never included automatically.
                  {preview.not_applied.some((c) => c.outcome.startsWith("flag_")) && (
                    <> <button type="button" onClick={excludeFlagged} className="font-semibold text-brand-700 underline">Remove them from the selection</button>.</>
                  )}
                </p>
              )}
              <details className="text-sm">
                <summary className="min-h-8 cursor-pointer py-1 font-medium text-brand-700">Show who is held back{preview.not_applied.length >= 200 ? " (first 200)" : ""}</summary>
                <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                  {preview.not_applied.map((c) => (
                    <li key={c.id} className="px-3 py-2">
                      <a href={`/customer-databases/contacts/${c.id}`} className="block truncate font-semibold text-navy hover:text-brand">{c.name ?? c.email ?? c.phone ?? "Contact"}</a>
                      <span className="block truncate text-xs text-muted">{c.email ?? c.phone} · {outcomeLabel(c.outcome)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}

          {preview.apply === 0 ? (
            <Alert tone="warning">None of the selected contacts would change, so there is nothing to confirm.</Alert>
          ) : !canApply ? (
            <Alert tone="warning">Only the owner can apply bulk eligibility changes. You can share this preview with them.</Alert>
          ) : problems.length > 0 ? (
            <Alert tone="error">Complete the details in step 2 first: {problems[0]}</Alert>
          ) : (
            <div className="space-y-3 rounded-2xl border border-line p-4">
              <Tick checked={ownerConfirm} onChange={setOwnerConfirm}>
                As the owner, I confirm this change for {formatNumber(preview.apply)} contacts of {clientName}, based on the evidence above.
              </Tick>
              <LabelledField id={`${id}-typed`} label={`Type ${preview.apply} to confirm`}>
                <Input id={`${id}-typed`} inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} className="max-w-40" />
              </LabelledField>
              <Button onClick={apply} disabled={!ownerConfirm || !typedOk} loading={applying} icon={<ClipboardCheck className="size-4" aria-hidden />}>
                Apply to {formatNumber(preview.apply)} contacts
              </Button>
              <p className="text-xs text-muted">
                If any contact changed since this preview, nothing is applied and you&apos;ll be asked to preview again. Suppressions and opt-outs always win.
                Nothing is sent to Brevo or emailed.
              </p>
            </div>
          )}
        </section>
      )}

      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}

/* ----------------------------------------------------------------- pieces */

function Choice({ name, checked, onChange, title, hint }: { name: string; checked: boolean; onChange: () => void; title: string; hint: string }) {
  return (
    <label className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm", checked ? "border-brand bg-brand-50" : "border-line hover:bg-canvas")}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-0.5 size-5 shrink-0 accent-brand" />
      <span>
        <span className="font-semibold text-navy">{title}</span>
        <span className="block text-muted">{hint}</span>
      </span>
    </label>
  );
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl p-2 text-sm hover:bg-canvas">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-brand" />
      <span className="text-ink">{children}</span>
    </label>
  );
}

function LabelledField({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-semibold text-navy">{label}</label>
      <div className="mt-1.5">{children}</div>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="break-words font-semibold text-navy">{value}</dd>
    </div>
  );
}

function Figure({ label, value, tone = "text-navy" }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-2xl border border-line p-3.5">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={cn("mt-1 font-display text-2xl font-bold tabular", tone)}>{formatNumber(value)}</p>
    </div>
  );
}

function Alert({ tone, children }: { tone: "error" | "warning" | "success"; children: ReactNode }) {
  const styles = {
    error: "border-[#f3c4bf] bg-[#fef3f2] text-[#912018]",
    warning: "border-[#f1d9a6] bg-[#fff8ea] text-[#6b3d00]",
    success: "border-[#bfe8e2] bg-teal-50 text-teal-700",
  }[tone];
  const Icon = tone === "error" ? CircleAlert : tone === "warning" ? AlertTriangle : CheckCircle2;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("flex items-start gap-2.5 rounded-xl border p-3.5 text-sm", styles)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

