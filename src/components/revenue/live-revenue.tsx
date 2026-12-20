"use client";

import { useId, useMemo, useState } from "react";
import { Archive, Calculator, Database, Link2, Plus, PoundSterling, ReceiptText, Search, TrendingUp, UserPlus, X } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { StatCard } from "@/components/dashboard/stat-card";
import { archiveRevenueEntryAction, createRevenueEntryAction, linkSaleAction, searchLeadContactsAction, updateRevenueStatusAction } from "@/lib/actions/workflow";
import {
  attributionContext, recoveryReport, saleAttribution, type AttributionContext, type AttributionLink, type ReportReply,
} from "@/lib/attribution/attribution";
import { contactName, type LeadContact } from "@/lib/replies/lead-types";
import { RecoveryReportCard } from "./recovery-report";
import { calculateCommissionPence, MAX_COMMISSION_RATE } from "@/lib/commission";
import { PAYMENT_STATUSES, PAYMENT_STATUS_LABELS, type PaymentStatus, type RevenueEntry } from "@/lib/data/workflow-mappers";
import { formatDate, formatPence, formatPercent } from "@/lib/format";

export interface RevenueClient { id: string; businessName: string; commissionRate: number }
export interface RevenueReplyChoice extends ReportReply {
  id: string; clientId: string; label: string;
  contactId: string | null; campaignId: string | null; campaignName: string; createdAt: string;
}
export interface RevenueCampaign { id: string; clientId: string; name: string }
export interface RevenueCustomer { id: string; clientId: string; name: string }

const STATUS_TONES: Record<PaymentStatus, Tone> = {
  pending_verification: "amber", verified: "sky", invoiced: "blue", paid: "teal", cancelled: "slate",
};

/** "1,234.56" or "£1234.5" → pence; null if not a valid non-negative amount with at most 2 decimals. */
export function parsePounds(input: string): number | null {
  const t = input.replace(/[£,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const pence = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return Number.isSafeInteger(pence) ? pence : null;
}

export function revenueTotals(entries: RevenueEntry[]) {
  const counted = entries.filter((e) => e.paymentStatus !== "cancelled" && e.paymentStatus !== "pending_verification");
  return {
    verifiedSalesPence: counted.reduce((s, e) => s + e.saleAmountPence, 0),
    commissionEarnedPence: counted.reduce((s, e) => s + e.commissionPence, 0),
    commissionOutstandingPence: counted.filter((e) => e.paymentStatus !== "paid").reduce((s, e) => s + e.commissionPence, 0),
    commissionPaidPence: counted.filter((e) => e.paymentStatus === "paid").reduce((s, e) => s + e.commissionPence, 0),
    pendingVerification: entries.filter((e) => e.paymentStatus === "pending_verification").length,
  };
}

/**
 * Manually recorded sales and commission (live). Commission is calculated by
 * the database with fixed arithmetic, never by AI; the preview here uses the
 * same rule. Recording a sale contacts nobody and sends nothing.
 */
export function LiveRevenue({ initial, clients, replies, canEdit: canEditProp, campaigns = [], customers = [], phase4 = false, initialReplyId, historical }: {
  initial: RevenueEntry[]; clients: RevenueClient[]; replies: RevenueReplyChoice[]; canEdit: boolean;
  /**
   * Read-only history mode, used once the Revenue Intelligence ledger exists:
   * no new sales, no edits to links; owners/admins may still move a sale's
   * payment status on (to close out commission already owed) or archive it.
   */
  historical?: { canSettle: boolean };
  campaigns?: RevenueCampaign[]; customers?: RevenueCustomer[];
  /** The database has the Phase 4 update (customer and campaign links on sales). */
  phase4?: boolean;
  /** Open "Record a sale" linked to this reply (from a lead). */
  initialReplyId?: string;
}) {
  const { toast } = useToast();
  const canCreate = canEditProp && !historical;
  const canEdit = historical ? historical.canSettle : canEditProp;
  const [entries, setEntries] = useState(initial);
  const startReply = initialReplyId ? replies.find((r) => r.id === initialReplyId) : undefined;
  const [formOpen, setFormOpen] = useState(!!startReply && canCreate);
  const [known, setKnown] = useState<RevenueCustomer[]>(customers);
  const [editing, setEditing] = useState<string | null>(null);
  const [clientFilter, setClientFilter] = useState("");
  const [archiving, setArchiving] = useState<RevenueEntry | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const filterId = useId();
  const shown = clientFilter ? entries.filter((e) => e.clientId === clientFilter) : entries;
  const totals = useMemo(() => revenueTotals(shown), [shown]);
  const ctx = useMemo(() => attributionContext(replies, campaigns, known), [replies, campaigns, known]);
  const report = useMemo(
    () => recoveryReport(clientFilter ? replies.filter((r) => r.clientId === clientFilter) : replies, shown, ctx),
    [replies, shown, ctx, clientFilter],
  );
  const remember = (c: LeadContact) => setKnown((l) => (l.some((k) => k.id === c.id) ? l : [...l, { id: c.id, clientId: c.clientId, name: contactName(c) }]));

  if (clients.length === 0 && entries.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<PoundSterling className="size-6" />}
          title="No clients yet"
          description="Add a client first. Sales and commission are recorded per client."
          action={canEdit ? <ButtonLink href="/clients/new" icon={<UserPlus className="size-4" aria-hidden />}>Add client</ButtonLink> : undefined}
        />
      </Card>
    );
  }

  async function changeStatus(entry: RevenueEntry, status: PaymentStatus) {
    setBusyId(entry.id);
    const res = await updateRevenueStatusAction(entry.id, status);
    setBusyId(null);
    if (!res.ok) {
      toast({ tone: "error", title: "Status not saved", description: res.message });
      return;
    }
    setEntries((l) => l.map((e) => (e.id === entry.id ? res.data : e)));
    toast({ tone: "success", title: "Payment status saved" });
  }

  async function archive(entry: RevenueEntry) {
    setArchiving(null);
    setBusyId(entry.id);
    const res = await archiveRevenueEntryAction(entry.id);
    setBusyId(null);
    if (!res.ok) {
      toast({ tone: "error", title: "Not archived", description: res.message });
      return;
    }
    setEntries((l) => l.filter((e) => e.id !== entry.id));
    toast({ tone: "success", title: "Sale record archived" });
  }

  return (
    <div className="space-y-6 lg:space-y-8">
      <section aria-labelledby="revenue-totals" className="space-y-3">
        <h2 id="revenue-totals" className="sr-only">Totals</h2>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <StatCard label="Verified sales" value={formatPence(totals.verifiedSalesPence)} icon={TrendingUp} accent="teal" footnote={`${totals.pendingVerification} awaiting verification`} />
          <StatCard label="Commission earned" value={formatPence(totals.commissionEarnedPence, { alwaysShowPence: true })} icon={Calculator} accent="blue" />
          <StatCard label="Outstanding" value={formatPence(totals.commissionOutstandingPence, { alwaysShowPence: true })} icon={ReceiptText} accent="amber" footnote="Verified or invoiced, not paid" />
          <StatCard label="Paid" value={formatPence(totals.commissionPaidPence, { alwaysShowPence: true })} icon={PoundSterling} accent="navy" />
        </div>
        <p className="text-xs text-muted">
          Totals count verified, invoiced and paid sales only. Sales awaiting verification and cancelled sales are excluded. Commission is
          calculated by the database (rate × sale, rounded half up to the penny), never by AI.
        </p>
      </section>

      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div className="min-w-0 md:w-80">
            <label htmlFor={filterId} className="text-sm font-semibold text-navy">Client</label>
            <Select id={filterId} className="mt-1.5" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)}>
              <option value="">All clients</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
            </Select>
          </div>
          {canCreate && clients.length > 0 && (
            <Button onClick={() => setFormOpen(true)} disabled={formOpen} icon={<Plus className="size-4" aria-hidden />}>Record a sale</Button>
          )}
        </div>
      </Card>

      <RecoveryReportCard report={report} scope={clientFilter ? (clients.find((c) => c.id === clientFilter)?.businessName ?? "This client") : "All clients"} />

      {formOpen && canCreate && (
        <RecordSaleForm
          clients={clients}
          replies={replies}
          campaigns={campaigns}
          phase4={phase4}
          initialReplyId={startReply?.id}
          onCustomer={remember}
          defaultClientId={startReply?.clientId || clientFilter || clients[0]?.id || ""}
          onCancel={() => setFormOpen(false)}
          onSaved={(e) => { setEntries((l) => [e, ...l]); setFormOpen(false); }}
        />
      )}

      <Card>
        <CardHeader title="Sales and commission" description={`${shown.length} recorded`} icon={<ReceiptText className="size-[18px]" />} />
        {shown.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={<ReceiptText className="size-6" />}
            title="No sales recorded yet"
            description="When a client confirms a sale from a recovered customer, record it here to track commission."
          />
        ) : (
          <ul className="divide-y divide-line border-t border-line" data-testid="revenue-list">
            {shown.map((e) => (
              <li key={e.id} className="flex flex-col gap-3 px-5 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <p className="font-semibold text-navy [overflow-wrap:anywhere]">{e.description}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {e.clientName} · sale {formatDate(e.saleDate)}{e.dueDate ? ` · due ${formatDate(e.dueDate)}` : ""}{e.paidAt ? ` · paid ${formatDate(e.paidAt)}` : ""}
                  </p>
                  <p className="mt-1 text-sm text-ink tabular-nums">
                    {formatPence(e.saleAmountPence, { alwaysShowPence: true })} × {formatPercent(e.commissionRate)} ={" "}
                    <strong className="text-navy">{formatPence(e.commissionPence, { alwaysShowPence: true })}</strong> commission
                  </p>
                  {e.notes && <p className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">{e.notes}</p>}
                  <SaleAttributionLines entry={e} ctx={ctx} />
                  {editing === e.id && (
                    <EditSaleLinks entry={e} replies={replies} campaigns={campaigns} ctx={ctx} onCustomer={remember}
                      onCancel={() => setEditing(null)}
                      onSaved={(saved) => { setEntries((l) => l.map((x) => (x.id === saved.id ? saved : x))); setEditing(null); }} />
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Badge tone={STATUS_TONES[e.paymentStatus]}>{PAYMENT_STATUS_LABELS[e.paymentStatus]}</Badge>
                  {canEdit && (
                    <>
                      <label className="sr-only" htmlFor={`status-${e.id}`}>Payment status for {e.description}</label>
                      <Select id={`status-${e.id}`} className="w-auto" value={e.paymentStatus} disabled={busyId === e.id}
                        onChange={(ev) => changeStatus(e, ev.target.value as PaymentStatus)}>
                        {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{PAYMENT_STATUS_LABELS[s]}</option>)}
                      </Select>
                      {phase4 && !historical && editing !== e.id && (
                        <Button variant="secondary" size="sm" disabled={busyId === e.id} onClick={() => setEditing(e.id)} icon={<Link2 className="size-4" aria-hidden />}>Attribution</Button>
                      )}
                      <Button variant="secondary" size="sm" disabled={busyId === e.id} onClick={() => setArchiving(e)} icon={<Archive className="size-4" aria-hidden />}>Archive</Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="flex gap-2 border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
          <Database className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {historical
            ? "Read-only history. These figures are never added to Revenue Intelligence. Archiving hides a record; nothing is deleted."
            : "Saved in the database. Archiving hides a record; nothing is deleted. Recording a sale never contacts anyone."}
        </p>
      </Card>

      <ConfirmDialog
        open={!!archiving}
        title="Archive this sale record?"
        description="It's removed from this list and from the totals. Nothing is deleted from the database."
        confirmLabel="Archive"
        icon={<Archive className="size-5" />}
        onCancel={() => setArchiving(null)}
        onConfirm={() => archiving && archive(archiving)}
      />
    </div>
  );
}

function RecordSaleForm({ clients, replies, campaigns, phase4, initialReplyId, onCustomer, defaultClientId, onCancel, onSaved }: {
  clients: RevenueClient[]; replies: RevenueReplyChoice[]; campaigns: RevenueCampaign[]; phase4: boolean; initialReplyId?: string;
  onCustomer: (c: LeadContact) => void; defaultClientId: string; onCancel: () => void; onSaved: (e: RevenueEntry) => void;
}) {
  const { toast } = useToast();
  const today = new Date().toISOString().slice(0, 10);
  const [clientId, setClientId] = useState(defaultClientId);
  const client = clients.find((c) => c.id === clientId);
  const [replyId, setReplyId] = useState(initialReplyId ?? "");
  const [campaignId, setCampaignId] = useState("");
  const [customer, setCustomer] = useState<LeadContact | null>(null);
  const [description, setDescription] = useState("");
  const [saleDate, setSaleDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [rate, setRate] = useState(String(client?.commissionRate ?? ""));
  const [status, setStatus] = useState<PaymentStatus>("pending_verification");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const ids = { client: useId(), reply: useId(), desc: useId(), date: useId(), amount: useId(), rate: useId(), status: useId(), due: useId(), notes: useId(), camp: useId() };
  const reply = replies.find((r) => r.id === replyId);
  const clientCampaigns = campaigns.filter((c) => c.clientId === clientId);

  const pence = parsePounds(amount);
  const rateNum = rate.trim() === "" ? NaN : Number(rate);
  const rateOk = Number.isFinite(rateNum) && rateNum >= 0 && rateNum <= MAX_COMMISSION_RATE && /^\d+(\.\d{1,2})?$/.test(rate.trim());
  const commission = pence !== null && rateOk ? calculateCommissionPence(pence, rateNum) : null;
  const clientReplies = replies.filter((r) => r.clientId === clientId);
  const canSave = !saving && client && description.trim() && saleDate && pence !== null && rateOk;

  async function save() {
    if (!canSave || pence === null) return;
    setSaving(true);
    const res = await createRevenueEntryAction({
      clientId, replyId: replyId || null, description: description.trim(), saleDate, saleAmountPence: pence, commissionRate: rateNum,
      paymentStatus: status, dueDate: dueDate || null, notes: notes.trim(),
      // Only sent when chosen; a linked reply already carries its own customer and campaign.
      ...(phase4 && customer ? { contactId: customer.id } : {}),
      ...(phase4 && campaignId ? { campaignId } : {}),
    });
    setSaving(false);
    if (!res.ok) {
      toast({ tone: "error", title: "Sale not recorded", description: res.message });
      return;
    }
    toast({ tone: "success", title: "Sale recorded", description: `Commission ${formatPence(res.data.commissionPence, { alwaysShowPence: true })}` });
    onSaved(res.data);
  }

  return (
    <Card data-testid="record-sale">
      <CardHeader title="Record a sale" description="Enter a sale the client has confirmed. You can mark it verified once checked." icon={<Plus className="size-[18px]" />} />
      <CardBody className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id={ids.client} label="Client" required>
            <Select id={ids.client} value={clientId} onChange={(e) => {
              setClientId(e.target.value);
              setReplyId("");
              setCampaignId("");
              setCustomer(null);
              const c = clients.find((x) => x.id === e.target.value);
              if (c) setRate(String(c.commissionRate));
            }}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
            </Select>
          </Field>
          <Field id={ids.reply} label="Linked reply">
            <Select id={ids.reply} value={replyId} onChange={(e) => setReplyId(e.target.value)} disabled={clientReplies.length === 0}>
              <option value="">{clientReplies.length ? "None" : "No replies for this client"}</option>
              {clientReplies.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </Select>
          </Field>
        </div>
        {phase4 ? (
          <div className="grid gap-4 md:grid-cols-2" data-testid="sale-attribution">
            <CustomerPicker clientId={clientId} value={customer} onChange={(c) => { setCustomer(c); if (c) onCustomer(c); }}
              hint={reply?.contactId && !customer ? "Leave blank to use the linked reply's customer." : "Optional. Choose the customer yourself; nothing is matched automatically."} />
            <Field id={ids.camp} label="Campaign" hint={reply?.campaignId && !campaignId ? "Leave as \u201cNone\u201d to use the linked reply's campaign." : "Optional. Leave as \u201cNone\u201d if unknown: the sale shows as not attributed."}>
              <Select id={ids.camp} value={campaignId} onChange={(e) => setCampaignId(e.target.value)} disabled={clientCampaigns.length === 0}>
                <option value="">{clientCampaigns.length ? "None" : "No campaigns for this client"}</option>
                {clientCampaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
          </div>
        ) : (
          <p className="rounded-lg bg-canvas px-3 py-2 text-xs text-muted">Linking a sale directly to a customer or campaign is available after the Phase 4 database update. Linking the reply still works.</p>
        )}
        <Field id={ids.desc} label="Description" required hint="What was sold, e.g. annual boiler service. No customer contact details.">
          <Input id={ids.desc} value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} autoComplete="off" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id={ids.date} label="Sale date" required>
            <Input id={ids.date} type="date" value={saleDate} max={today} onChange={(e) => setSaleDate(e.target.value)} />
          </Field>
          <Field id={ids.amount} label="Sale amount (£)" required error={amount && pence === null ? "Enter an amount like 1234.50" : undefined}>
            <Input id={ids.amount} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" autoComplete="off" />
          </Field>
          <Field id={ids.rate} label="Commission rate (%)" required error={rate && !rateOk ? `0–${MAX_COMMISSION_RATE}%, at most two decimals` : undefined}>
            <Input id={ids.rate} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} autoComplete="off" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={ids.status} label="Payment status" required>
            <Select id={ids.status} value={status} onChange={(e) => setStatus(e.target.value as PaymentStatus)}>
              {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{PAYMENT_STATUS_LABELS[s]}</option>)}
            </Select>
          </Field>
          <Field id={ids.due} label="Commission due date">
            <Input id={ids.due} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        </div>
        <Field id={ids.notes} label="Notes">
          <Textarea id={ids.notes} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-ink" data-testid="commission-preview">
          Commission: <strong className="text-navy">{commission === null ? "—" : formatPence(commission, { alwaysShowPence: true })}</strong>
          <span className="block text-xs text-muted">Calculated as rate × sale, rounded half up to the penny. The database applies the same rule when saving.</span>
        </p>
        <div className="grid grid-cols-1 gap-2 sm:flex">
          <Button onClick={save} disabled={!canSave} loading={saving} icon={<PoundSterling className="size-4" aria-hidden />}>Record sale</Button>
          <Button variant="secondary" onClick={onCancel} icon={<X className="size-4" aria-hidden />}>Cancel</Button>
        </div>
      </CardBody>
    </Card>
  );
}

const LINK_NOTE: Record<AttributionLink["state"], string> = { linked: "", via_reply: " (via reply)", not_linked: "" };

/** Who and what a sale is attributed to. Only stored links are shown; nothing is guessed. */
function SaleAttributionLines({ entry, ctx }: { entry: RevenueEntry; ctx: AttributionContext }) {
  const a = saleAttribution(entry, ctx);
  const verified = entry.paymentStatus === "verified" || entry.paymentStatus === "invoiced" || entry.paymentStatus === "paid";
  const item = (label: string, l: AttributionLink, testId: string) => (
    <span data-testid={testId}>
      <span className="text-muted">{label}:</span>{" "}
      {l.state === "not_linked" ? <span className="text-muted italic">Not linked</span> : <span className="text-ink">{l.label}{LINK_NOTE[l.state]}</span>}
    </span>
  );
  return (
    <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs [overflow-wrap:anywhere]" data-testid="sale-attribution-lines">
      {item("Customer", a.customer, "attr-customer")}
      {item("Campaign", a.campaign, "attr-campaign")}
      {item("Reply", a.reply, "attr-reply")}
      <span data-testid="attr-verified">
        <span className="text-muted">Verified:</span>{" "}
        {verified
          ? entry.verifiedAt ? <span className="text-ink">{formatDate(entry.verifiedAt)}</span> : <span className="text-muted">yes · date not recorded</span>
          : <span className="text-muted">{entry.paymentStatus === "cancelled" ? "cancelled" : "not yet"}</span>}
      </span>
    </p>
  );
}

function CustomerPicker({ clientId, value, onChange, hint }: { clientId: string; value: LeadContact | null; onChange: (c: LeadContact | null) => void; hint: string }) {
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LeadContact[] | null>(null);
  const [busy, setBusy] = useState(false);
  const qId = useId();
  async function search() {
    if (q.trim().length < 2) return;
    setBusy(true);
    const res = await searchLeadContactsAction(clientId, q.trim());
    setBusy(false);
    if (!res.ok) { toast({ tone: "error", title: "Search failed", description: res.message }); return; }
    setResults(res.data);
  }
  return (
    <div data-testid="customer-picker">
      <label htmlFor={qId} className="text-sm font-semibold text-navy">Customer</label>
      {value ? (
        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold text-navy [overflow-wrap:anywhere]">{contactName(value)}</span>
          <Button size="sm" variant="secondary" onClick={() => onChange(null)}>Remove</Button>
        </p>
      ) : (
        <>
          <div className="mt-1.5 flex gap-2">
            <Input id={qId} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }}
              placeholder="Name, email or reference" autoComplete="off" />
            <Button size="sm" variant="secondary" onClick={search} disabled={busy || q.trim().length < 2} aria-label="Search customers" icon={<Search className="size-4" aria-hidden />} />
          </div>
          {results && (results.length === 0 ? <p className="mt-1 text-xs text-muted">No match.</p> : (
            <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line">
              {results.map((c) => (
                <li key={c.id}>
                  <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-canvas" onClick={() => { onChange(c); setResults(null); setQ(""); }}>
                    <span className="block font-semibold text-navy [overflow-wrap:anywhere]">{contactName(c)}</span>
                    {c.previousService && <span className="block text-xs text-muted">{c.previousService}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ))}
        </>
      )}
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </div>
  );
}

/** Change a sale's links. Only the link columns are written; amounts and commission never change here. */
function EditSaleLinks({ entry, replies, campaigns, ctx, onCustomer, onCancel, onSaved }: {
  entry: RevenueEntry; replies: RevenueReplyChoice[]; campaigns: RevenueCampaign[]; ctx: AttributionContext;
  onCustomer: (c: LeadContact) => void; onCancel: () => void; onSaved: (e: RevenueEntry) => void;
}) {
  const { toast } = useToast();
  const [replyId, setReplyId] = useState(entry.replyId ?? "");
  const [campaignId, setCampaignId] = useState(entry.campaignId ?? "");
  const current = entry.contactId ? ctx.contacts.get(entry.contactId) : undefined;
  const [customer, setCustomer] = useState<LeadContact | null>(null);
  const [clearCustomer, setClearCustomer] = useState(false);
  const [saving, setSaving] = useState(false);
  const ids = { reply: useId(), camp: useId() };
  const clientReplies = replies.filter((r) => r.clientId === entry.clientId);
  const clientCampaigns = campaigns.filter((c) => c.clientId === entry.clientId);
  const contactId = customer ? customer.id : clearCustomer ? null : entry.contactId ?? null;

  async function save() {
    setSaving(true);
    const res = await linkSaleAction(entry.id, { contactId, campaignId: campaignId || null, replyId: replyId || null });
    setSaving(false);
    if (!res.ok) { toast({ tone: "error", title: "Attribution not saved", description: res.message }); return; }
    toast({ tone: "success", title: "Attribution saved", description: "Only the links changed. The amount, rate and commission are unchanged." });
    onSaved(res.data);
  }

  return (
    <div className="mt-3 space-y-3 rounded-xl border border-line p-3" data-testid="edit-sale-links">
      <p className="text-xs text-muted">Change who and what this sale is attributed to. The amount, rate, commission and payment status don&rsquo;t change. Links must agree with the linked reply.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <Field id={ids.reply} label="Reply">
          <Select id={ids.reply} value={replyId} onChange={(e) => setReplyId(e.target.value)}>
            <option value="">Not linked</option>
            {clientReplies.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
        </Field>
        <Field id={ids.camp} label="Campaign">
          <Select id={ids.camp} value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">{replyId ? "Not linked (or via reply)" : "Not linked"}</option>
            {clientCampaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <div>
          {current && !customer && !clearCustomer ? (
            <>
              <p className="text-sm font-semibold text-navy">Customer</p>
              <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
                <span className="[overflow-wrap:anywhere]">{current.name}</span>
                <Button size="sm" variant="secondary" onClick={() => setClearCustomer(true)}>Change</Button>
              </p>
            </>
          ) : (
            <CustomerPicker clientId={entry.clientId} value={customer} onChange={(c) => { setCustomer(c); if (c) onCustomer(c); }} hint={replyId ? "Leave blank to use the reply's customer." : "Optional."} />
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex">
        <Button size="sm" onClick={save} loading={saving}>Save attribution</Button>
        <Button size="sm" variant="secondary" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
