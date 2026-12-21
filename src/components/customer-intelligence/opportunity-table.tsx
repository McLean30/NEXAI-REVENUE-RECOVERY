"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CheckCircle2, Clock, FileText, Search, UserPlus, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { createOpportunityDraftAction, moveOpportunitiesAction, updateOpportunitiesAction } from "@/lib/actions/customer-intelligence";
import { STAGE_LABELS, TYPE_LABELS, nextStages, priorityBand, type OpportunityStage, type OpportunityType } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate } from "@/lib/revenue/dates";
import { useAction } from "@/components/revenue-intelligence/use-action";

/* Serializable opportunity shape passed from the server page. */
export interface OppItem {
  id: string;
  clientId: string;
  clientName: string;
  contactId: string | null;
  customerName: string | null;
  postcode: string | null;
  type: OpportunityType;
  serviceLabel: string | null;
  stage: OpportunityStage;
  priority: number;
  rationale: string;
  estimatedValuePence: number | null;
  windowFrom: string | null;
  windowTo: string | null;
  eligibleChannels: { email: boolean; sms: boolean };
  contactBlocked: boolean;
  blockedCount: number;
  isPrimary: boolean;
  contactRank: number | null;
  assignedName: string | null;
  nextAction: string | null;
  lastContactAt: string | null;
  confirmedRevenuePence: number;
  evidenceQuality: string;
}

function bandClass(p: number) {
  const b = priorityBand(p).tone;
  return b === "rose" ? "bg-[#fdeeee] text-[#a3261d]" : b === "amber" ? "bg-[#fff6e5] text-[#92400e]" : "bg-ice text-muted";
}

function Channels({ o }: { o: OppItem }) {
  if (!o.contactId) return <span className="text-xs text-muted">No customer</span>;
  if (o.contactBlocked) return <Badge tone="rose">Blocked</Badge>;
  return (
    <span className="flex flex-wrap gap-1">
      {o.eligibleChannels.email && <Badge tone="teal" dot={false}>Email</Badge>}
      {o.eligibleChannels.sms && <Badge tone="teal" dot={false}>Text</Badge>}
      {!o.eligibleChannels.email && !o.eligibleChannels.sms && <Badge tone="amber" dot={false}>Cooling down</Badge>}
    </span>
  );
}

export function OpportunityTable({ items, staff, canEdit, showClient, today, view = "table" }: {
  items: OppItem[];
  staff: { id: string; name: string }[];
  canEdit: boolean;
  showClient: boolean;
  today: string;
  view?: "table" | "board";
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<null | "snooze" | "dismiss" | "assign" | "draft">(null);
  const [snoozeUntil, setSnoozeUntil] = useState("");
  const [reason, setReason] = useState("");
  const [assignee, setAssignee] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [draft, setDraft] = useState({ channel: "email" as "email" | "sms" | "both", name: "", subject: "", body: "", sms: "" });
  const [notice, setNotice] = useState<string | null>(null);
  const { run, pending, error } = useAction();

  const chosen = useMemo(() => items.filter((i) => selected.has(i.id)), [items, selected]);
  const clientIds = new Set(chosen.map((c) => c.clientId));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = items.length > 0 && items.every((i) => selected.has(i.id));
  const ids = chosen.map((c) => c.id);
  const reportRefused = (d: { moved: number; refused: { id: string; reason: string }[] }) =>
    setNotice(d.refused.length ? `${d.moved} updated. ${d.refused.length} not changed: ${[...new Set(d.refused.map((r) => r.reason))].join("; ")}.` : null);

  const move = (to: OpportunityStage, extra: { snoozeUntil?: string; dismissalReason?: string; note?: string } = {}) =>
    run(() => moveOpportunitiesAction({ ids, to, note: extra.note ?? null, snoozeUntil: extra.snoozeUntil ?? null, dismissalReason: extra.dismissalReason ?? null }), {
      success: (d) => `${d.moved} opportunit${d.moved === 1 ? "y" : "ies"} updated`,
      onDone: (d) => { reportRefused(d); setSelected(new Set()); setDialog(null); setReason(""); setSnoozeUntil(""); },
    });

  const bulkBar = canEdit && chosen.length > 0 && (
    <div className="sticky top-2 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-brand/30 bg-brand-50 p-3 shadow-card" role="region" aria-label="Bulk actions">
      <span className="text-sm font-semibold text-navy">{chosen.length} selected</span>
      <Button size="sm" variant="secondary" loading={pending} onClick={() => move("under_review")}>Mark for review</Button>
      <Button size="sm" variant="success" icon={<CheckCircle2 className="size-4" />} loading={pending} onClick={() => move("approved", { note: "Approved in bulk" })}>Approve</Button>
      <Button size="sm" variant="secondary" icon={<Clock className="size-4" />} onClick={() => setDialog("snooze")}>Snooze</Button>
      <Button size="sm" variant="secondary" icon={<XCircle className="size-4" />} onClick={() => setDialog("dismiss")}>Dismiss</Button>
      <Button size="sm" variant="secondary" icon={<UserPlus className="size-4" />} onClick={() => setDialog("assign")}>Assign</Button>
      <Button size="sm" icon={<FileText className="size-4" />} disabled={clientIds.size !== 1} title={clientIds.size !== 1 ? "Choose opportunities for one client" : undefined} onClick={() => setDialog("draft")}>Create draft</Button>
      <button type="button" className="ml-auto text-sm font-semibold text-brand underline" onClick={() => setSelected(new Set())}>Clear</button>
      <p className="w-full text-xs text-muted">Approval doesn&apos;t send anything or allow sending: drafts still need Campaign Studio approval, and contact checks run again before any send.</p>
    </div>
  );

  const dialogs = (
    <>
      <ConfirmDialog open={dialog === "snooze"} title={`Snooze ${chosen.length} opportunit${chosen.length === 1 ? "y" : "ies"}`} description="They come back as new on this date if the evidence still supports them." confirmLabel="Snooze" loading={pending} confirmDisabled={!snoozeUntil} onConfirm={() => move("snoozed", { snoozeUntil })} onCancel={() => setDialog(null)}>
        <Field id="snooze-date" label="Snooze until" required><Input id="snooze-date" type="date" min={today} value={snoozeUntil} onChange={(e) => setSnoozeUntil(e.target.value)} /></Field>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "dismiss"} title={`Dismiss ${chosen.length} opportunit${chosen.length === 1 ? "y" : "ies"}`} description="Dismissed opportunities aren't suggested again by later scans. You can restore them for review." confirmLabel="Dismiss" confirmVariant="danger" loading={pending} confirmDisabled={reason.trim().length < 3} onConfirm={() => move("dismissed", { dismissalReason: reason })} onCancel={() => setDialog(null)}>
        <Field id="dismiss-reason" label="Reason" required><Input id="dismiss-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="For example: customer has moved away" /></Field>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "assign"} title="Assign and set the next action" description="Assignment doesn't change the opportunity's stage." confirmLabel="Save" loading={pending}
        onConfirm={() => run(() => updateOpportunitiesAction({ ids, assign: true, assignedTo: assignee || null, nextAction: nextAction || null, nextActionOn: null, note: null }), { success: "Assigned", onDone: () => { setDialog(null); setSelected(new Set()); } })}
        onCancel={() => setDialog(null)}>
        <div className="grid gap-3">
          <Field id="assign-to" label="Assign to"><Select id="assign-to" value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">Unassigned</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field id="assign-next" label="Next action"><Input id="assign-next" value={nextAction} onChange={(e) => setNextAction(e.target.value)} maxLength={300} /></Field>
        </div>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "draft"} title="Create a draft campaign" description="Only approved opportunities are included, one per customer, and only customers who pass the contact checks now. The draft is not sent or scheduled." confirmLabel="Create draft" loading={pending}
        confirmDisabled={draft.name.trim().length < 2 || ((draft.channel !== "sms") && !draft.body.trim()) || ((draft.channel !== "email") && !draft.sms.trim())}
        onConfirm={() => run(() => createOpportunityDraftAction({ clientId: [...clientIds][0], ids, channel: draft.channel, name: draft.name, emailSubject: draft.subject || null, emailBody: draft.channel === "sms" ? null : draft.body, smsBody: draft.channel === "email" ? null : draft.sms }), {
          success: (d) => d.created ? `Draft created for ${d.included} customer${d.included === 1 ? "" : "s"}` : "No customers could be included",
          onDone: (d) => { setNotice(d.excluded.length ? `${d.excluded.length} not included: ${[...new Set(d.excluded.map((x) => x.reason))].join("; ")}.` : null); setDialog(null); setSelected(new Set()); },
        })}
        onCancel={() => setDialog(null)}>
        <div className="grid gap-3">
          <Field id="draft-name" label="Campaign name" required><Input id="draft-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={200} /></Field>
          <Field id="draft-channel" label="Channel"><Select id="draft-channel" value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value as typeof draft.channel })}><option value="email">Email</option><option value="sms">Text message</option><option value="both">Email and text</option></Select></Field>
          {draft.channel !== "sms" && (<>
            <Field id="draft-subject" label="Email subject"><Input id="draft-subject" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} maxLength={200} /></Field>
            <Field id="draft-body" label="Email" required><Textarea id="draft-body" rows={5} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} maxLength={10000} /></Field>
          </>)}
          {draft.channel !== "email" && <Field id="draft-sms" label="Text message" required hint={`${draft.sms.length} characters`}><Textarea id="draft-sms" rows={3} value={draft.sms} onChange={(e) => setDraft({ ...draft, sms: e.target.value })} maxLength={1000} /></Field>}
        </div>
      </ConfirmDialog>
    </>
  );

  const customerCell = (o: OppItem) => o.contactId ? (
    <Link href={`/customer-databases/contacts/${o.contactId}`} className="font-semibold text-navy hover:text-brand">{o.customerName ?? "Unnamed customer"}</Link>
  ) : <span className="font-semibold text-navy">{o.serviceLabel ?? "Diary"}</span>;

  if (view === "board") {
    const cols: OpportunityStage[] = ["new", "under_review", "approved", "draft_created", "contacted", "replied", "booked", "paid"];
    return (
      <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
        <div className="grid min-w-max auto-cols-[16rem] grid-flow-col gap-3">
          {cols.map((c) => {
            const list = items.filter((i) => i.stage === c);
            return (
              <section key={c} aria-label={STAGE_LABELS[c]} className="rounded-2xl border border-line bg-ice/50 p-2">
                <h3 className="mb-2 flex justify-between px-1 text-sm font-semibold text-navy">{STAGE_LABELS[c]}<span className="text-muted">{list.length}</span></h3>
                <ul className="space-y-2">
                  {list.map((o) => (
                    <li key={o.id} className="rounded-xl border border-line bg-surface p-3 shadow-card">
                      <div className="flex items-start justify-between gap-2">
                        <Link href={`/customer-intelligence/opportunities/${o.id}`} className="min-w-0 text-sm font-semibold text-navy hover:text-brand">{o.customerName ?? o.serviceLabel ?? "Opportunity"}</Link>
                        <span className={`rounded-md px-1.5 text-xs font-bold tabular-nums ${bandClass(o.priority)}`}>{o.priority}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted">{TYPE_LABELS[o.type]}{o.serviceLabel ? ` · ${o.serviceLabel}` : ""}</p>
                      <p className="mt-1 text-xs text-ink">{formatMoney(o.estimatedValuePence, { whole: true, unknown: "Value not recorded" })}</p>
                    </li>
                  ))}
                  {list.length === 0 && <li className="px-1 text-xs text-muted">None on this page</li>}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div>
      {bulkBar}
      {notice && <p role="status" className="mb-3 rounded-xl bg-[#fff6e5] p-3 text-sm text-[#92400e]">{notice}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-[#b42318]">{error}</p>}
      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line p-8 text-center">
          <Search className="mx-auto size-6 text-muted" aria-hidden />
          <p className="mt-2 text-sm font-semibold text-navy">No opportunities match</p>
          <p className="text-sm text-muted">Change the filters, or run a scan to look for new opportunities.</p>
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-2xl border border-line md:block">
            <table className="w-full text-sm">
              <thead className="bg-ice text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  {canEdit && <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Select all on this page" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(items.map((i) => i.id)))} /></th>}
                  <th className="px-3 py-2">Priority</th>
                  <th className="px-3 py-2">Customer</th>
                  <th className="px-3 py-2">Opportunity</th>
                  <th className="px-3 py-2 text-right">Estimated value</th>
                  <th className="px-3 py-2">Contact</th>
                  <th className="px-3 py-2">Stage</th>
                </tr>
              </thead>
              <tbody>
                {items.map((o) => (
                  <tr key={o.id} className="border-t border-line align-top hover:bg-brand-50/40">
                    {canEdit && <td className="px-3 py-3"><input type="checkbox" aria-label={`Select ${o.customerName ?? "opportunity"}`} checked={selected.has(o.id)} onChange={() => toggle(o.id)} /></td>}
                    <td className="px-3 py-3"><span className={`inline-grid min-w-9 place-items-center rounded-lg px-1.5 py-0.5 font-bold tabular-nums ${bandClass(o.priority)}`} title="Priority for ordering work, not a probability">{o.priority}</span></td>
                    <td className="px-3 py-3">
                      {customerCell(o)}
                      <div className="text-xs text-muted">{[showClient ? o.clientName : null, o.postcode].filter(Boolean).join(" · ")}</div>
                      {o.contactRank && o.contactRank > 1 && <div className="text-xs text-muted">{o.contactRank === 2 ? "Secondary" : `#${o.contactRank}`} for this customer</div>}
                    </td>
                    <td className="max-w-md px-3 py-3">
                      <Link href={`/customer-intelligence/opportunities/${o.id}`} className="font-semibold text-navy hover:text-brand">{TYPE_LABELS[o.type]}{o.serviceLabel ? `: ${o.serviceLabel}` : ""}</Link>
                      <p className="text-xs text-muted">{o.rationale}</p>
                      {o.windowFrom && <p className="text-xs text-muted">Contact window {formatBusinessDate(o.windowFrom)}{o.windowTo ? ` – ${formatBusinessDate(o.windowTo)}` : ""}</p>}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{formatMoney(o.estimatedValuePence, { whole: true, unknown: "—" })}{o.confirmedRevenuePence > 0 && <div className="text-xs text-teal-700">{formatMoney(o.confirmedRevenuePence, { whole: true })} confirmed</div>}</td>
                    <td className="px-3 py-3"><Channels o={o} />{o.assignedName && <div className="mt-1 text-xs text-muted">{o.assignedName}</div>}</td>
                    <td className="px-3 py-3"><Badge tone="slate">{STAGE_LABELS[o.stage]}</Badge>{o.isPrimary && <div className="mt-1 text-xs font-semibold text-brand">Primary</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Phone cards */}
          <ul className="space-y-3 md:hidden">
            {items.map((o) => (
              <li key={o.id} className="rounded-2xl border border-line bg-surface p-4 shadow-card">
                <div className="flex items-start gap-3">
                  {canEdit && <input type="checkbox" className="mt-1" aria-label={`Select ${o.customerName ?? "opportunity"}`} checked={selected.has(o.id)} onChange={() => toggle(o.id)} />}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">{customerCell(o)}</div>
                      <span className={`shrink-0 rounded-lg px-1.5 py-0.5 text-sm font-bold tabular-nums ${bandClass(o.priority)}`}>{o.priority}</span>
                    </div>
                    <Link href={`/customer-intelligence/opportunities/${o.id}`} className="mt-1 block text-sm font-semibold text-navy">{TYPE_LABELS[o.type]}{o.serviceLabel ? `: ${o.serviceLabel}` : ""}</Link>
                    <p className="text-xs text-muted">{o.rationale}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <Badge tone="slate">{STAGE_LABELS[o.stage]}</Badge>
                      <Channels o={o} />
                      <span className="font-semibold tabular-nums text-navy">{formatMoney(o.estimatedValuePence, { whole: true, unknown: "Value not recorded" })}</span>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {dialogs}
    </div>
  );
}

/** Actions for a single opportunity (detail page). */
export function OpportunityActions({ id, stage, today, staff, assignedTo, nextAction, canEdit }: { id: string; stage: OpportunityStage; today: string; staff: { id: string; name: string }[]; assignedTo: string | null; nextAction: string | null; canEdit: boolean }) {
  const [to, setTo] = useState<OpportunityStage | "">("");
  const [note, setNote] = useState("");
  const [until, setUntil] = useState("");
  const [assignee, setAssignee] = useState(assignedTo ?? "");
  const [next, setNext] = useState(nextAction ?? "");
  const [nextOn, setNextOn] = useState("");
  const [comment, setComment] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const { run, pending, error } = useAction();
  if (!canEdit) return <p className="text-sm text-muted">Your role is read-only.</p>;
  const options = nextStages(stage);
  const needsReason = to === "dismissed" || to === "lost";
  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-navy">Change stage</h3>
        {options.length === 0 ? <p className="text-sm text-muted">This stage changes from linked records (campaigns, replies, bookings, jobs and verified payments).</p> : (
          <div className="grid gap-2">
            <Select aria-label="New stage" value={to} onChange={(e) => setTo(e.target.value as OpportunityStage)}>
              <option value="">Choose a stage</option>
              {options.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
            </Select>
            {to === "snoozed" && <Input aria-label="Snooze until" type="date" min={today} value={until} onChange={(e) => setUntil(e.target.value)} />}
            <Input aria-label="Note" placeholder={needsReason ? "Reason (required)" : "Note (optional)"} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
            <Button size="sm" className="justify-self-start" loading={pending} disabled={!to || (needsReason && note.trim().length < 3) || (to === "snoozed" && !until)}
              onClick={() => run(() => moveOpportunitiesAction({ ids: [id], to, note: note || null, snoozeUntil: to === "snoozed" ? until : null, dismissalReason: to === "dismissed" ? note : null }), {
                success: (d) => (d.moved ? "Stage updated" : "Not changed"), onDone: (d) => { setResult(d.refused[0]?.reason ?? null); setTo(""); setNote(""); },
              })}>Save</Button>
            {to === "approved" && <p className="text-xs text-muted">Approval checks the customer&apos;s contact protections now. It does not send anything or allow sending.</p>}
          </div>
        )}
        {result && <p role="status" className="text-sm text-[#92400e]">{result}</p>}
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-navy">Owner and next action</h3>
        <Select aria-label="Assigned to" value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">Unassigned</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        <Input aria-label="Next action" placeholder="Next action" value={next} onChange={(e) => setNext(e.target.value)} maxLength={300} />
        <Input aria-label="Next action date" type="date" min={today} value={nextOn} onChange={(e) => setNextOn(e.target.value)} />
        <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => updateOpportunitiesAction({ ids: [id], assign: true, assignedTo: assignee || null, nextAction: next, nextActionOn: nextOn || null, note: null }), { success: "Saved" })}>Save</Button>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-navy">Add a note</h3>
        <Textarea aria-label="Note" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} />
        <Button size="sm" variant="secondary" disabled={!comment.trim()} loading={pending} onClick={() => run(() => updateOpportunitiesAction({ ids: [id], note: comment }), { success: "Note added", onDone: () => setComment("") })}>Add note</Button>
      </section>
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}
