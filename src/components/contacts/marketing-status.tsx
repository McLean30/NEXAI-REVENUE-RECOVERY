"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { Ban, CheckCircle2, CircleHelp, FlaskConical, NotebookPen, Search, ShieldOff, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatNumber } from "@/lib/format";
import { setMarketingStatusAction } from "@/lib/actions/marketing-status";
import {
  describeResult, ELIGIBLE_REASONS, ELIGIBLE_REASON_LABELS, MARKETING_STATUSES, MARKETING_STATUS_LABELS, MARKETING_STATUS_TONES,
  STATUS_ACTION_LABELS, statusDetail, SUPPRESS_REASONS, SUPPRESS_REASON_LABELS,
  type EligibleReason, type MarketingStatus, type MarketingStatusCounts, type MarketingStatusRow, type StatusAction, type SuppressReason,
} from "@/lib/contacts/marketing-status";

export function MarketingStatusBadge({ status }: { status: MarketingStatus }) {
  return <Badge tone={MARKETING_STATUS_TONES[status]}>{MARKETING_STATUS_LABELS[status]}</Badge>;
}

const ACTION_ICONS: Record<StatusAction, typeof CheckCircle2> = {
  eligible: CheckCircle2, not_eligible: XCircle, needs_review: CircleHelp, suppress: Ban, note: NotebookPen,
};

/**
 * The one small modal for every change: an optional/required reason, an
 * optional note, and Save changes. Who and when are recorded automatically.
 */
export function StatusChangeDialog({ open, action, count, onCancel, onSave }: {
  open: boolean; action: StatusAction; count: number;
  onCancel: () => void;
  onSave: (v: { reason: EligibleReason | SuppressReason | null; note: string | null }) => Promise<boolean>;
}) {
  const id = useId();
  const [reason, setReason] = useState<string>("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [prev, setPrev] = useState({ open, action });
  if (prev.open !== open || prev.action !== action) {
    setPrev({ open, action });
    if (open) { setReason(action === "suppress" ? "unsubscribed" : ""); setNote(""); }
  }
  const valid = action === "eligible" ? reason !== "" : action === "note" ? note.trim().length > 0 : true;
  const Icon = ACTION_ICONS[action];
  const who = count === 1 ? "1 customer" : `${formatNumber(count)} customers`;

  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    const ok = await onSave({ reason: (reason || null) as EligibleReason | SuppressReason | null, note: note.trim() || null });
    setBusy(false);
    if (ok) onCancel();
  }

  return (
    <ConfirmDialog
      open={open}
      title={`${STATUS_ACTION_LABELS[action].title}: ${who}`}
      icon={<Icon className="size-5" />}
      confirmLabel="Save changes"
      confirmVariant={action === "suppress" ? "danger" : "primary"}
      confirmDisabled={!valid}
      loading={busy}
      onCancel={() => { if (!busy) onCancel(); }}
      onConfirm={save}
      description={
        action === "eligible" ? "Only for customers you have a lawful basis to email. Suppressed, unsubscribed or opted-out customers are skipped automatically."
          : action === "suppress" ? "They will never be included in a Brevo audience. Re-enabling them later is a separate step that needs supporting evidence."
          : action === "not_eligible" ? "They will be left out of every audience and removed from a campaign's Brevo list at its next sync."
          : action === "needs_review" ? "They won't be emailed until someone marks them eligible."
          : "The note is added to each selected customer's record."
      }
    >
      <div className="space-y-3" data-testid="status-dialog">
        {action === "eligible" && (
          <div>
            <label htmlFor={`${id}-reason`} className="text-sm font-semibold text-navy">Reason</label>
            <select id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)}
              className="mt-1 block min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20">
              <option value="">Choose a reason…</option>
              {ELIGIBLE_REASONS.map((r) => <option key={r} value={r}>{ELIGIBLE_REASON_LABELS[r]}</option>)}
            </select>
            {reason === "controlled_test_inbox" && (
              <p className="mt-2 flex gap-2 rounded-xl bg-[#fff6e5] p-2.5 text-xs text-[#6b3a00]" data-testid="test-inbox-warning">
                <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
                Test only: use this for inboxes you own, to try the Preview-to-Brevo workflow. It never authorises marketing to real customers, and a campaign audience can&rsquo;t mix test inboxes with real customers.
              </p>
            )}
          </div>
        )}
        {action === "suppress" && (
          <div>
            <label htmlFor={`${id}-supp`} className="text-sm font-semibold text-navy">Reason</label>
            <select id={`${id}-supp`} value={reason} onChange={(e) => setReason(e.target.value)}
              className="mt-1 block min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20">
              {SUPPRESS_REASONS.map((r) => <option key={r} value={r}>{SUPPRESS_REASON_LABELS[r]}</option>)}
            </select>
          </div>
        )}
        <div>
          <label htmlFor={`${id}-note`} className="text-sm font-semibold text-navy">{action === "note" ? "Note" : "Note (optional)"}</label>
          <textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} rows={3}
            className="mt-1 block w-full rounded-xl border border-line bg-surface px-3 py-2 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          <p className="mt-1 text-xs text-muted">Your name and today&rsquo;s date are recorded with the change.</p>
        </div>
      </div>
    </ConfirmDialog>
  );
}

/** Runs a change and reports exactly what happened. Returns whether it saved. */
export function useStatusChange(clientId: string) {
  const router = useRouter();
  const { toast } = useToast();
  return async (selection: { mode: "ids"; ids: string[] } | { mode: "all"; status: MarketingStatus | null; search: string }, action: StatusAction,
    v: { reason: EligibleReason | SuppressReason | null; note: string | null }): Promise<boolean> => {
    const r = await setMarketingStatusAction({ clientId, selection, action, reason: v.reason, note: v.note })
      .catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached. Nothing was saved." }));
    if (!r.ok) { toast({ tone: "error", title: "Not saved", description: r.message }); return false; }
    toast({ tone: "success", title: "Changes saved", description: describeResult(action, r.data) });
    router.refresh();
    return true;
  };
}

/* ------------------------------------------------------------- the screen */

export function EligibilityManager({ clientId, rows, total, counts, status, search, canEdit }: {
  clientId: string; rows: MarketingStatusRow[]; total: number; counts: MarketingStatusCounts;
  status: MarketingStatus | null; search: string; canEdit: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [dialog, setDialog] = useState<{ action: StatusAction; ids: string[] | "all" } | null>(null);
  const [query, setQuery] = useState(search);
  const change = useStatusChange(clientId);

  // A new client, filter or page starts a fresh selection.
  const key = `${clientId}|${status}|${search}|${params.get("page") ?? ""}`;
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) { setSeenKey(key); setSelected(new Set()); setAllMatching(false); setQuery(search); }

  const go = (patch: Record<string, string | null>) => {
    const s = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) { if (v) s.set(k, v); else s.delete(k); }
    s.delete("page");
    start(() => router.push(`${pathname}?${s.toString()}`, { scroll: false }));
  };
  useEffect(() => {
    if (query === search) return;
    const t = setTimeout(() => go({ q: query.trim() || null }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const pageIds = rows.map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const count = allMatching ? total : selected.size;
  const toggle = (id: string) => setSelected((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); setAllMatching(false); return x; });
  const togglePage = () => { setAllMatching(false); setSelected(allOnPage ? new Set() : new Set(pageIds)); };

  const chips: { key: MarketingStatus | null; label: string; n: number }[] = [
    { key: null, label: "All", n: counts.total },
    ...MARKETING_STATUSES.map((s) => ({ key: s, label: MARKETING_STATUS_LABELS[s], n: counts[s] })),
  ];

  return (
    <div className="space-y-4" data-testid="eligibility-manager">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by marketing status">
        {chips.map((c) => (
          <button key={c.label} type="button" onClick={() => go({ status: c.key })} aria-pressed={status === c.key}
            className={`inline-flex min-h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-colors ${status === c.key ? "border-brand bg-brand text-white" : "border-line bg-surface text-navy hover:bg-canvas"}`}>
            {c.label} <span className={status === c.key ? "text-white/80" : "text-muted"}>{formatNumber(c.n)}</span>
          </button>
        ))}
      </div>
      {counts.test_inboxes > 0 && (
        <p className="flex items-center gap-2 text-xs text-[#6b3a00]"><FlaskConical className="size-3.5" aria-hidden /> {formatNumber(counts.test_inboxes)} of the eligible customers are controlled test inboxes (test campaigns only).</p>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between">
          <label className="relative block w-full sm:max-w-xs">
            <span className="sr-only">Search customers</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <input value={query} onChange={(e) => setQuery(e.target.value.slice(0, 100))} placeholder="Search name, email or service"
              className="block min-h-11 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          </label>
          <p className="text-sm text-muted">{pending ? "Loading…" : `${formatNumber(total)} customer${total === 1 ? "" : "s"}`}</p>
        </div>

        {canEdit && count > 0 && (
          <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-line bg-ice/95 p-3 backdrop-blur sm:flex-row sm:items-center sm:justify-between" data-testid="bulk-bar">
            <p className="text-sm font-semibold text-navy">
              {formatNumber(count)} selected
              {allOnPage && !allMatching && total > rows.length && (
                <button type="button" className="ml-2 font-semibold text-brand hover:underline" onClick={() => setAllMatching(true)}>Select all {formatNumber(total)}</button>
              )}
              <button type="button" className="ml-3 font-normal text-muted hover:underline" onClick={() => { setSelected(new Set()); setAllMatching(false); }}>Clear</button>
            </p>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {(["eligible", "not_eligible", "needs_review", "suppress", "note"] as const).map((a) => {
                const Icon = ACTION_ICONS[a];
                return (
                  <Button key={a} size="sm" variant={a === "suppress" ? "danger" : a === "eligible" ? "primary" : "secondary"} icon={<Icon className="size-4" aria-hidden />}
                    onClick={() => setDialog({ action: a, ids: allMatching ? "all" : [...selected] })}>
                    {STATUS_ACTION_LABELS[a].button}
                  </Button>
                );
              })}
            </div>
          </div>
        )}

        {rows.length === 0 ? (
          <p className="p-6 text-sm text-muted">No customers match.</p>
        ) : (
          <>
            {canEdit && (
              <label className="flex min-h-11 items-center gap-3 border-b border-line px-4 text-sm font-semibold text-navy">
                <input type="checkbox" className="size-4" checked={allOnPage} onChange={togglePage} aria-label="Select all customers on this page" />
                Select all on this page
              </label>
            )}
            <ul className="divide-y divide-line" data-testid="status-rows">
              {rows.map((r) => {
                const name = [r.first_name, r.last_name].filter(Boolean).join(" ") || "Name not recorded";
                const detail = statusDetail(r);
                return (
                  <li key={r.id} className="flex gap-3 px-4 py-3.5" data-testid="status-row" data-status={r.status}>
                    {canEdit && (
                      <input type="checkbox" className="mt-1 size-4 shrink-0" checked={allMatching || selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${name}`} />
                    )}
                    <div className="grid min-w-0 flex-1 gap-1.5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] md:items-start md:gap-4">
                      <div className="min-w-0">
                        <Link href={`/customer-databases/contacts/${r.id}`} className="block truncate font-semibold text-navy hover:text-brand">{name}</Link>
                        <span className="block truncate text-sm text-muted">{r.email ?? "No email address"}</span>
                      </div>
                      <span className="truncate text-sm text-ink"><span className="text-muted md:hidden">Service: </span>{r.previous_service ?? "—"}</span>
                      <div className="min-w-0">
                        <MarketingStatusBadge status={r.status} />
                        {detail && <span className="mt-1 block text-xs text-muted">{detail}</span>}
                        <span className="mt-0.5 block text-xs text-muted">
                          {r.last_changed_at ? `Changed ${formatDate(r.last_changed_at)}${r.last_changed_by ? ` by ${r.last_changed_by}` : ""}` : "Not changed yet"}
                        </span>
                        {r.notes && <span className="mt-1 line-clamp-2 block text-xs whitespace-pre-line text-ink" title={r.notes}>{r.notes.split("\n").at(-1)}</span>}
                      </div>
                      {canEdit && (
                        <div className="flex gap-2 md:justify-end">
                          <Button size="sm" variant="secondary" onClick={() => setDialog({ action: r.status === "eligible" ? "not_eligible" : "eligible", ids: [r.id] })}>
                            {r.status === "eligible" ? "Mark not eligible" : "Mark eligible"}
                          </Button>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      {!canEdit && <p className="flex items-center gap-2 text-sm text-muted"><ShieldOff className="size-4" aria-hidden /> Only the owner or an admin can change marketing eligibility.</p>}

      <StatusChangeDialog
        open={dialog !== null}
        action={dialog?.action ?? "eligible"}
        count={dialog ? (dialog.ids === "all" ? total : dialog.ids.length) : 0}
        onCancel={() => setDialog(null)}
        onSave={async (v) => {
          if (!dialog) return false;
          const ok = await change(dialog.ids === "all" ? { mode: "all", status, search } : { mode: "ids", ids: dialog.ids }, dialog.action, v);
          if (ok) { setSelected(new Set()); setAllMatching(false); }
          return ok;
        }}
      />
    </div>
  );
}

/* ------------------------------------------------- one customer's status */

/** The simple status of one contact (the same buckets as segments and audiences). */
export function contactMarketingStatus(c: { email: string | null; eligibility_status: string; followups_stopped: boolean; opt_out_exercised: boolean | null }, suppressed: boolean): MarketingStatus {
  if (suppressed) return "suppressed";
  if (c.email && c.eligibility_status === "verified_eligible" && !c.followups_stopped && !c.opt_out_exercised) return "eligible";
  if (["unknown", "pending_review", "consent_recorded", "soft_opt_in_recorded"].includes(c.eligibility_status)) return "needs_review";
  return "not_eligible";
}

/** Contact page: current status, reason, last change, notes and one simple way to change it. */
export function MarketingStatusCard({ clientId, contact, suppressed, canChange, lastChange }: {
  clientId: string;
  contact: { id: string; email: string | null; eligibility_status: string; eligibility_reason?: EligibleReason | null; followups_stopped: boolean; opt_out_exercised: boolean | null; eligibility_notes: string | null; eligibility_reviewed_at: string | null };
  suppressed: boolean; canChange: boolean;
  lastChange: { at: string; by: string | null } | null;
}) {
  const [action, setAction] = useState<StatusAction | null>(null);
  const change = useStatusChange(clientId);
  const status = contactMarketingStatus(contact, suppressed);
  const row = { ...contact, status, eligibility_reason: contact.eligibility_reason ?? null, suppression_reason: null, opt_out_exercised: Boolean(contact.opt_out_exercised), has_earlier_evidence: false } as unknown as MarketingStatusRow;
  const detail = statusDetail(row);
  const when = lastChange?.at ?? contact.eligibility_reviewed_at;
  const options: StatusAction[] = status === "suppressed" ? ["not_eligible", "note"] : ["eligible", "not_eligible", "needs_review", "suppress", "note"];
  return (
    <Card data-testid="marketing-status-card">
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-base font-semibold text-navy">Marketing status</h2>
          <p className="mt-0.5 text-xs text-muted">Decided by the owner or an admin. Who and when are recorded.</p>
        </div>
        <MarketingStatusBadge status={status} />
      </div>
      <div className="space-y-3 px-5 py-4 text-sm">
        <dl className="grid gap-2 sm:grid-cols-2">
          <div><dt className="text-xs text-muted">Reason / detail</dt><dd className="text-navy">{detail ?? "—"}</dd></div>
          <div><dt className="text-xs text-muted">Last change</dt><dd className="text-navy">{when ? `${formatDate(when)}${lastChange?.by ? ` by ${lastChange.by}` : ""}` : "Not changed yet"}</dd></div>
        </dl>
        {contact.eligibility_notes && (
          <div><p className="text-xs text-muted">Notes</p><p className="mt-0.5 whitespace-pre-line text-ink">{contact.eligibility_notes}</p></div>
        )}
        {status === "suppressed" && (
          <p className="rounded-xl bg-[#fdeeee] p-3 text-xs text-[#912018]">Suppressed or unsubscribed customers are never emailed. Re-enabling is a separate step: an admin lifts the suppression with supporting evidence (Suppression card), and the customer then needs to be marked eligible again.</p>
        )}
        {canChange ? (
          <div className="flex flex-wrap gap-2">
            {options.map((a) => {
              const Icon = ACTION_ICONS[a];
              return <Button key={a} size="sm" variant={a === "suppress" ? "danger" : a === "eligible" ? "primary" : "secondary"} icon={<Icon className="size-4" aria-hidden />} onClick={() => setAction(a)}>{STATUS_ACTION_LABELS[a].button}</Button>;
            })}
          </div>
        ) : (
          <p className="text-xs text-muted">Only the owner or an admin can change marketing eligibility.</p>
        )}
      </div>
      <StatusChangeDialog open={action !== null} action={action ?? "eligible"} count={1} onCancel={() => setAction(null)}
        onSave={(v) => change({ mode: "ids", ids: [contact.id] }, action ?? "eligible", v)} />
    </Card>
  );
}
