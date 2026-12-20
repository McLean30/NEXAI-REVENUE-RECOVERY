"use client";

/**
 * Lead workspace sections shown beside an analysed reply: who the customer is
 * (from the client's database only), which campaign it answers, the
 * difference between the AI's follow-up advice and the real marketing state,
 * actions a person recorded, related sales and the full history.
 *
 * Nothing here contacts a customer, sends anything, books anything or changes
 * marketing permission by itself. Linking records history only. The one
 * permission change offered (recording an unsubscribe suppression) needs an
 * explicit confirmation, and suppression can't be lifted from here.
 */


import { useId, useState, type ReactNode } from "react";
import {
  Ban, CalendarClock, ClipboardList, Contact, History, Link2, Megaphone, PhoneCall, PoundSterling, Search, ShieldAlert, Unlink, XCircle,
} from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { addSuppressionAction } from "@/lib/actions/contacts";
import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import type { ReplyBackend } from "@/lib/data/reply-backend";
import { PAYMENT_STATUS_LABELS, type RevenueEntry } from "@/lib/data/workflow-mappers";
import { salesForLead, saleAttribution, type AttributionContext } from "@/lib/attribution/attribution";
import { buildLeadTimeline } from "@/lib/replies/lead-timeline";
import {
  contactName, LEAD_ACTIVITY_KINDS, LEAD_ACTIVITY_LABELS, MARKETING_STATE_LABELS, validateLeadActivity,
  type LeadActivityKind, type LeadContact, type LeadMarketingState,
} from "@/lib/replies/lead-types";
import { LEAD_STATUS_LABELS } from "@/lib/replies/categories";
import { formatDate, formatDateTime, formatPence, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface LeadWorkspaceConfig {
  backend: ReplyBackend;
  canEdit: boolean;
  /** Customer links and lead actions are available (demo: always; live: after the Phase 4 database update). */
  phase4: boolean;
  campaigns: { id: string; clientId: string; name: string }[];
  /** Live: the client's recorded sales. null in demo mode (sales are recorded in live mode only). */
  sales: RevenueEntry[] | null;
  /** Revenue Intelligence ledger exists: "Record a job" goes to Jobs & Payments; sales listed here are history. */
  ledgerActive?: boolean;
  attribution: AttributionContext | null;
}

const NEEDS_UPDATE = "Available after the Phase 4 database update, which hasn't been applied yet.";

const MARKETING_TONES: Record<LeadMarketingState, Tone> = {
  suppressed: "rose", unsubscribed: "rose", eligible: "teal", not_eligible: "slate", unknown: "amber",
};

/** "Not linked" in a consistent style, with an optional reason. */
function NotLinked({ children }: { children?: ReactNode }) {
  return (
    <p className="text-sm text-muted">
      <Badge tone="slate" dot={false}>Not linked</Badge>
      {children ? <span className="mt-1.5 block">{children}</span> : null}
    </p>
  );
}

const show = (v: string | null | undefined) => (v && v.trim() ? v : <span className="text-muted">Not recorded</span>);

// --- Summary strip -----------------------------------------------------------------

export function LeadSummary({ record: r, contact, campaignName }: { record: DemoReplyRecord; contact: LeadContact | null; campaignName: string | null }) {
  const items: { label: string; value: ReactNode; testId: string }[] = [
    {
      label: "Customer",
      value: contact
        ? <span>{contactName(contact)}{contact.email && contact.email !== contactName(contact) && <span className="block text-xs font-normal text-muted">{contact.email}</span>}</span>
        : <span><Badge tone="slate" dot={false}>Not linked</Badge>{r.source === "inbox" && <span className="mt-1 block text-xs font-normal text-muted">The sender isn&rsquo;t one of this client&rsquo;s customers. Their address isn&rsquo;t stored.</span>}</span>,
      testId: "summary-customer",
    },
    ...(r.subject ? [{ label: "Email subject", value: r.subject, testId: "summary-subject" }] : []),
    { label: "Source campaign", value: campaignName ?? <Badge tone="slate" dot={false}>Not linked</Badge>, testId: "summary-campaign" },
    {
      label: "Reply date",
      value: r.receivedAt ? formatDateTime(r.receivedAt) : <span>Not recorded <span className="text-xs text-muted">(analysed {formatDateTime(r.createdAt)})</span></span>,
      testId: "summary-received",
    },
    {
      label: "Human review",
      value: r.status === "awaiting_review" ? <Badge tone="amber">Awaiting review</Badge> : <Badge tone="teal">Reviewed · {LEAD_STATUS_LABELS[r.status].replace(" (recorded manually)", "")}</Badge>,
      testId: "summary-review",
    },
  ];
  return (
    <Card data-testid="lead-summary">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 p-4 min-[480px]:grid-cols-2 sm:p-5">
        {items.map((i) => (
          <div key={i.label} className="min-w-0" data-testid={i.testId}>
            <dt className="text-xs font-semibold tracking-wide text-muted uppercase">{i.label}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-navy [overflow-wrap:anywhere]">{i.value}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-line px-4 py-2.5 text-xs text-muted sm:px-5">
        Source: {r.source === "inbox" ? "captured automatically from the reply inbox" : "pasted in by a person"}. Only stored links are shown: nothing is matched by guesswork.
      </p>
    </Card>
  );
}

// --- Customer ----------------------------------------------------------------------

export function CustomerPanel({ record: r, contact, config, live }: { record: DemoReplyRecord; contact: LeadContact | null; config: LeadWorkspaceConfig; live: boolean }) {
  const { toast } = useToast();
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LeadContact[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const qId = useId();
  const editable = config.canEdit && config.phase4;

  async function search() {
    if (q.trim().length < 2) return;
    setBusy(true);
    try {
      setResults(await config.backend.searchContacts(r.clientId, q.trim()));
    } catch (e) {
      toast({ tone: "error", title: "Search failed", description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function link(chosen: LeadContact | null) {
    const contactId = chosen?.id ?? null;
    setBusy(true);
    try {
      await config.backend.link(r.id, { contactId, contact: chosen });
      toast({ tone: "success", title: contactId ? "Customer linked" : "Customer unlinked", description: "Recorded in the history. The customer's marketing permission is unchanged." });
      setSearching(false);
      setResults(null);
      setQ("");
    } catch (e) {
      toast({ tone: "error", title: "Not saved", description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-testid="lead-customer">
      <CardHeader title="Customer" description="From the client's customer database. Never sent to the AI." icon={<Contact className="size-[18px]" />} />
      <CardBody className="space-y-4">
        {contact ? (
          <>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm min-[480px]:grid-cols-2" data-testid="customer-details">
              <Detail label="Name">{show(contact.name)}</Detail>
              <Detail label="Customer reference">{show(contact.customerReference)}</Detail>
              <Detail label="Email">{show(contact.email)}</Detail>
              <Detail label="Telephone">{show(contact.phone)}</Detail>
              <Detail label="Previous service">{show(contact.previousService)}</Detail>
              <Detail label="Service category">{show(contact.previousCategory)}</Detail>
              <Detail label="Last purchase">{contact.lastPurchaseDate ? formatDate(contact.lastPurchaseDate) : show(null)}</Detail>
              <Detail label="Customer type">{show(contact.customerType)}</Detail>
            </dl>
            <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="customer-marketing">
              <Badge tone={MARKETING_TONES[contact.marketing]}>{MARKETING_STATE_LABELS[contact.marketing]}</Badge>
              {contact.followupsStopped && <Badge tone="slate" dot={false}>Follow-ups stopped</Badge>}
            </p>
            {r.contactLinkedAt && <p className="text-xs text-muted">Linked {formatDateTime(r.contactLinkedAt)}.</p>}
            <div className="flex flex-wrap gap-2">
              {live && <ButtonLink href={`/customer-databases/contacts/${contact.id}`} variant="secondary" size="sm">Open customer record</ButtonLink>}
              {editable && <Button variant="secondary" size="sm" disabled={busy} onClick={() => setSearching(true)} icon={<Link2 className="size-4" aria-hidden />}>Change</Button>}
              {editable && <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirmUnlink(true)} icon={<Unlink className="size-4" aria-hidden />}>Unlink</Button>}
            </div>
          </>
        ) : r.contactId ? (
          <NotLinked>A customer was linked, but the record couldn&rsquo;t be loaded (you may not have access to it).</NotLinked>
        ) : (
          <NotLinked>
            {config.phase4
              ? "This reply isn't linked to a customer record. Search the client's database and choose the customer yourself; nothing is matched automatically."
              : `Linking a customer record is ${NEEDS_UPDATE.charAt(0).toLowerCase()}${NEEDS_UPDATE.slice(1)}`}
          </NotLinked>
        )}
        {editable && !contact && !searching && (
          <Button variant="secondary" size="sm" onClick={() => setSearching(true)} icon={<Search className="size-4" aria-hidden />}>Link a customer</Button>
        )}
        {editable && searching && (
          <div className="space-y-3 rounded-xl border border-line p-3" data-testid="customer-search">
            <label htmlFor={qId} className="text-sm font-semibold text-navy">Find the customer</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input id={qId} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void search(); }}
                placeholder="Name, email, phone or customer reference" autoComplete="off" />
              <div className="grid grid-cols-2 gap-2 sm:flex">
                <Button size="sm" onClick={search} disabled={busy || q.trim().length < 2} icon={<Search className="size-4" aria-hidden />}>Search</Button>
                <Button size="sm" variant="secondary" onClick={() => { setSearching(false); setResults(null); }}>Cancel</Button>
              </div>
            </div>
            {results && (results.length === 0 ? (
              <p className="text-sm text-muted" data-testid="customer-no-results">No customer matches. Check the spelling, or leave the reply unlinked.</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line" data-testid="customer-results">
                {results.map((c) => (
                  <li key={c.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0 text-sm">
                      <span className="block font-semibold text-navy [overflow-wrap:anywhere]">{contactName(c)}</span>
                      <span className="block text-xs text-muted [overflow-wrap:anywhere]">{[c.email, c.previousService, c.lastPurchaseDate && `last purchase ${formatDate(c.lastPurchaseDate)}`].filter(Boolean).join(" · ")}</span>
                    </span>
                    <Button size="sm" disabled={busy} onClick={() => link(c)} aria-label={`Link ${contactName(c)}`}>Link</Button>
                  </li>
                ))}
              </ul>
            ))}
          </div>
        )}
      </CardBody>
      <ConfirmDialog
        open={confirmUnlink}
        title="Unlink this customer?"
        description="The reply stays; only the link is removed, and the change is recorded in the history. Sales linked to this reply must agree with it."
        confirmLabel="Unlink"
        icon={<Unlink className="size-5" />}
        onCancel={() => setConfirmUnlink(false)}
        onConfirm={() => { setConfirmUnlink(false); void link(null); }}
      />
    </Card>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="mt-0.5 text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

// --- Campaign ----------------------------------------------------------------------

export function CampaignPanel({ record: r, config }: { record: DemoReplyRecord; config: LeadWorkspaceConfig }) {
  const { toast } = useToast();
  const options = config.campaigns.filter((c) => c.clientId === r.clientId);
  const linked = r.campaignId ? options.find((c) => c.id === r.campaignId) ?? null : null;
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const selId = useId();

  async function link(campaignId: string | null) {
    setBusy(true);
    try {
      await config.backend.link(r.id, { campaignId });
      toast({ tone: "success", title: campaignId ? "Campaign linked" : "Campaign unlinked" });
      setChoice("");
    } catch (e) {
      toast({ tone: "error", title: "Not saved", description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-testid="lead-campaign">
      <CardHeader title="Source campaign" description="The campaign this reply answers, when it's been linked to the campaign record." icon={<Megaphone className="size-[18px]" />} />
      <CardBody className="space-y-3">
        {linked ? (
          <p className="text-sm"><span className="font-semibold text-navy [overflow-wrap:anywhere]">{linked.name}</span>
            {r.campaignLinkedAt && <span className="block text-xs text-muted">Linked {formatDateTime(r.campaignLinkedAt)}.</span>}</p>
        ) : r.campaignId ? (
          <NotLinked>A campaign was linked but isn&rsquo;t available to show (it may be archived).</NotLinked>
        ) : (
          <NotLinked>The name given to NRR 04 was &ldquo;{r.campaignName}&rdquo;, but no campaign record is linked, so revenue from this lead isn&rsquo;t counted as campaign revenue.</NotLinked>
        )}
        {config.canEdit && options.length > 0 && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <label htmlFor={selId} className="text-sm font-semibold text-navy">{linked ? "Change campaign" : "Link to a campaign"}</label>
              <Select id={selId} className="mt-1.5" value={choice} onChange={(e) => setChoice(e.target.value)} disabled={busy}>
                <option value="">Choose a campaign</option>
                {options.filter((c) => c.id !== r.campaignId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Button size="sm" disabled={busy || !choice} onClick={() => link(choice)} icon={<Link2 className="size-4" aria-hidden />}>Link</Button>
              {r.campaignId && <Button size="sm" variant="secondary" disabled={busy} onClick={() => link(null)} icon={<Unlink className="size-4" aria-hidden />}>Unlink</Button>}
            </div>
          </div>
        )}
        {config.canEdit && options.length === 0 && <p className="text-xs text-muted">This client has no campaign drafts to link to.</p>}
      </CardBody>
    </Card>
  );
}

// --- Follow-up safety: AI advice vs the real state ------------------------------------

export function FollowUpSafetyPanel({ record: r, contact, config, live }: { record: DemoReplyRecord; contact: LeadContact | null; config: LeadWorkspaceConfig; live: boolean }) {
  const { toast } = useToast();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const asksToStop = r.analysis.category === "unsubscribe";
  const suppressed = contact?.marketing === "suppressed" || contact?.marketing === "unsubscribed";
  const canRecord = live && config.canEdit && !!contact && asksToStop && !suppressed;

  async function recordSuppression() {
    if (!contact) return;
    setConfirm(false);
    setBusy(true);
    const res = await addSuppressionAction(contact.id, { reason: "unsubscribed", notes: "Customer asked to unsubscribe in a reply (recorded from Replies & Leads)." });
    if (res.ok) await config.backend.refresh(r.id).catch(() => undefined);
    setBusy(false);
    toast(res.ok
      ? { tone: "success", title: "Suppression recorded", description: "This customer can't be marketed to. Only an owner or admin can lift it, with a reason." }
      : { tone: "error", title: "Suppression not recorded", description: res.message });
  }

  return (
    <Card data-testid="lead-optout">
      <CardHeader title="Opt-out & marketing permission" description="What the AI recommends is not the same as what is recorded." icon={<ShieldAlert className="size-[18px]" />} />
      <CardBody className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-line p-3" data-testid="optout-ai">
          <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">AI recommendation</h3>
          <p className="mt-1 text-sm font-semibold text-navy">{asksToStop ? "The customer asked to unsubscribe" : "Stop automated follow-ups"}</p>
          <p className="mt-1 text-xs text-muted">A recommendation only. It hasn&rsquo;t changed any suppression, eligibility or automation. This app sends no follow-ups.</p>
        </section>
        <section className="rounded-xl border border-line p-3" data-testid="optout-actual">
          <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Recorded in the customer database</h3>
          {contact ? (
            <>
              <p className="mt-1 flex flex-wrap gap-1.5"><Badge tone={MARKETING_TONES[contact.marketing]}>{MARKETING_STATE_LABELS[contact.marketing]}</Badge>
                {contact.followupsStopped && <Badge tone="slate" dot={false}>Follow-ups stopped</Badge>}</p>
              {suppressed && <p className="mt-1 text-xs text-muted">Suppression always wins: no eligibility change or import can make this customer marketable again. Only an owner or admin can lift it, with a written reason.</p>}
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">No customer is linked, so there&rsquo;s nothing to check. Link the customer to see their real marketing state.</p>
          )}
        </section>
        {asksToStop && contact && !suppressed && (
          <div className="flex flex-col gap-2 rounded-xl border-2 border-[#f6cbc7] bg-[#fdeeee] p-3 text-[#7f1d16] md:col-span-2" data-testid="optout-pending">
            <p className="flex gap-2 text-sm"><Ban className="mt-0.5 size-4 shrink-0" aria-hidden /><span><strong>Suppression not recorded yet.</strong> The customer asked to unsubscribe, but their record isn&rsquo;t suppressed.</span></p>
            {canRecord
              ? <Button size="sm" variant="danger" className="self-start" loading={busy} onClick={() => setConfirm(true)} icon={<Ban className="size-4" aria-hidden />}>Record unsubscribe suppression</Button>
              : <p className="text-xs">{live ? "Ask someone with edit access to record it." : "Demo mode: suppression isn't recorded for fictional customers."}</p>}
          </div>
        )}
      </CardBody>
      <ConfirmDialog
        open={confirm}
        title="Record an unsubscribe suppression?"
        description="This customer will be excluded from all marketing for this client. Nothing is sent to them and Brevo isn't changed. Only an owner or admin can lift a suppression, with a written reason."
        confirmLabel="Record suppression"
        confirmVariant="danger"
        icon={<Ban className="size-5" />}
        onCancel={() => setConfirm(false)}
        onConfirm={recordSuppression}
      />
    </Card>
  );
}

// --- Manual actions ---------------------------------------------------------------

const localNow = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function LeadActionsPanel({ record: r, config }: { record: DemoReplyRecord; config: LeadWorkspaceConfig }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<LeadActivityKind>("phone_call");
  const [at, setAt] = useState(localNow);
  const [scheduled, setScheduled] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const ids = { kind: useId(), at: useId(), sched: useId(), sum: useId(), reason: useId() };
  const activities = r.activities ?? [];
  const available = config.phase4 && r.activities !== null;
  const input = { kind, occurredAt: at ? new Date(at).toISOString() : "", scheduledFor: kind === "appointment_booked" && scheduled ? new Date(scheduled).toISOString() : null, summary };
  const problem = at ? validateLeadActivity(input) : "Enter when it happened.";

  async function save() {
    if (problem) return;
    setBusy(true);
    try {
      await config.backend.addActivity(r.id, input);
      toast({ tone: "success", title: "Action recorded", description: "Saved to the lead's history. Nothing was sent to anyone." });
      setOpen(false); setSummary(""); setScheduled(""); setAt(localNow()); setKind("phone_call");
    } catch (e) {
      toast({ tone: "error", title: "Not recorded", description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function voidIt() {
    if (!voiding || voidReason.trim().length < 5) return;
    setBusy(true);
    try {
      await config.backend.voidActivity(r.id, voiding, voidReason.trim());
      toast({ tone: "success", title: "Action voided", description: "It stays in the history, marked as voided." });
      setVoiding(null); setVoidReason("");
    } catch (e) {
      toast({ tone: "error", title: "Not voided", description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-testid="lead-actions">
      <CardHeader title="Actions you've taken" description="Calls, personal emails, appointments and notes you record. The AI never contacts customers." icon={<ClipboardList className="size-[18px]" />}
        action={available && config.canEdit && !open ? <Button size="sm" onClick={() => setOpen(true)} icon={<PhoneCall className="size-4" aria-hidden />}>Record an action</Button> : undefined} />
      <CardBody className="space-y-4">
        {!available && <p className="text-sm text-muted" data-testid="actions-unavailable">Recording actions is {NEEDS_UPDATE.charAt(0).toLowerCase()}{NEEDS_UPDATE.slice(1)} Use the private note meanwhile.</p>}
        {open && (
          <div className="space-y-3 rounded-xl border border-line p-3" data-testid="action-form">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id={ids.kind} label="What happened" required>
                <Select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as LeadActivityKind)}>
                  {LEAD_ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{LEAD_ACTIVITY_LABELS[k]}</option>)}
                </Select>
              </Field>
              <Field id={ids.at} label="When" required>
                <Input id={ids.at} type="datetime-local" value={at} max={localNow()} onChange={(e) => setAt(e.target.value)} />
              </Field>
            </div>
            {kind === "appointment_booked" && (
              <Field id={ids.sched} label="Appointment date and time" hint="As arranged by you or the client. This is a record, not a booking-system confirmation.">
                <Input id={ids.sched} type="datetime-local" value={scheduled} onChange={(e) => setScheduled(e.target.value)} />
              </Field>
            )}
            <Field id={ids.sum} label="What was said or agreed" required hint={`${summary.length}/1000. Private to your team; never sent to the AI.`}>
              <Textarea id={ids.sum} rows={3} maxLength={1000} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="e.g. Rang the customer; they'd like a service in January." />
            </Field>
            {summary.trim().length >= 3 && problem && <p className="text-sm text-[#b42318]" role="alert">{problem}</p>}
            <div className="grid grid-cols-1 gap-2 sm:flex">
              <Button onClick={save} loading={busy} disabled={!!problem}>Save action</Button>
              <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {available && (activities.length === 0 ? (
          <p className="text-sm text-muted" data-testid="actions-empty">No actions recorded yet.</p>
        ) : (
          <ol className="space-y-2" data-testid="actions-list">
            {[...activities].reverse().map((a) => (
              <li key={a.id} className={cn("rounded-lg border border-line p-3 text-sm", a.voidedAt && "bg-canvas/70")}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={cn("font-semibold text-navy", a.voidedAt && "line-through")}>{LEAD_ACTIVITY_LABELS[a.kind]}</span>
                  <span className="text-xs text-muted tabular-nums">{formatDateTime(a.occurredAt)}</span>
                </div>
                {a.scheduledFor && <p className="mt-1 flex items-center gap-1.5 text-xs text-navy"><CalendarClock className="size-3.5" aria-hidden />Appointment {formatDateTime(a.scheduledFor)}</p>}
                <p className={cn("mt-1 text-ink [overflow-wrap:anywhere]", a.voidedAt && "text-muted line-through")}>{a.summary}</p>
                {a.voidedAt ? (
                  <p className="mt-1 text-xs text-muted">Voided {formatDateTime(a.voidedAt)}: {a.voidReason}</p>
                ) : config.canEdit && (
                  voiding === a.id ? (
                    <div className="mt-2 space-y-2">
                      <label htmlFor={ids.reason} className="text-xs font-semibold text-navy">Why void this action?</label>
                      <Input id={ids.reason} value={voidReason} maxLength={500} onChange={(e) => setVoidReason(e.target.value)} placeholder="e.g. Recorded on the wrong lead" />
                      <div className="grid grid-cols-2 gap-2 sm:flex">
                        <Button size="sm" variant="danger" disabled={busy || voidReason.trim().length < 5} onClick={voidIt}>Void</Button>
                        <Button size="sm" variant="secondary" onClick={() => { setVoiding(null); setVoidReason(""); }}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <Button size="sm" variant="secondary" className="mt-2" onClick={() => setVoiding(a.id)} icon={<XCircle className="size-4" aria-hidden />}>Void</Button>
                  )
                )}
              </li>
            ))}
          </ol>
        ))}
        <p className="text-xs text-muted">Recorded actions can&rsquo;t be edited or deleted. Void a mistake with a reason and record it again.</p>
      </CardBody>
    </Card>
  );
}

// --- Related sales ----------------------------------------------------------------

export function RelatedSalesPanel({ record: r, config }: { record: DemoReplyRecord; config: LeadWorkspaceConfig }) {
  const sales = config.sales ? salesForLead(config.sales.filter((s) => s.clientId === r.clientId), { id: r.id, contactId: r.contactId ?? null }) : null;
  return (
    <Card data-testid="lead-sales">
      <CardHeader title={config.ledgerActive ? "Related sales (history)" : "Related sales"}
        description={config.ledgerActive ? "Older sales linked to this reply or customer. New work is recorded as a job in Jobs & Payments." : "Sales linked to this reply or to the same customer."}
        icon={<PoundSterling className="size-[18px]" />}
        action={config.sales && config.canEdit
          ? config.ledgerActive
            ? <ButtonLink href={`/revenue-intelligence/jobs?reply=${encodeURIComponent(r.id)}#new-job`} size="sm" variant="secondary">Record a job</ButtonLink>
            : <ButtonLink href={`/revenue-commissions?reply=${encodeURIComponent(r.id)}`} size="sm" variant="secondary">Record a sale</ButtonLink>
          : undefined} />
      <CardBody>
        {!sales ? (
          <p className="text-sm text-muted">Sales are recorded in live mode only.</p>
        ) : sales.length === 0 ? (
          <p className="text-sm text-muted" data-testid="sales-none">No sales linked to this lead.</p>
        ) : (
          <ul className="divide-y divide-line" data-testid="sales-list">
            {sales.map((s) => {
              const via = config.attribution ? saleAttribution(s, config.attribution) : null;
              return (
                <li key={s.id} className="py-2.5 text-sm first:pt-0 last:pb-0">
                  <p className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-navy [overflow-wrap:anywhere]">{s.description}</span>
                    <Badge tone={s.paymentStatus === "paid" ? "teal" : s.paymentStatus === "pending_verification" ? "amber" : s.paymentStatus === "cancelled" ? "slate" : "sky"}>{PAYMENT_STATUS_LABELS[s.paymentStatus]}</Badge>
                  </p>
                  <p className="mt-0.5 text-ink tabular-nums">{formatPence(s.saleAmountPence, { alwaysShowPence: true })} × {formatPercent(s.commissionRate)} = {formatPence(s.commissionPence, { alwaysShowPence: true })} commission</p>
                  <p className="text-xs text-muted">Sale {formatDate(s.saleDate)}{s.replyId === r.id ? " · linked to this reply" : via?.customer.state !== "not_linked" ? " · same customer" : ""}</p>
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

// --- Contact history --------------------------------------------------------------

export function LeadTimelinePanel({ record }: { record: DemoReplyRecord }) {
  const entries = buildLeadTimeline(record);
  return (
    <Card data-testid="lead-timeline">
      <CardHeader title="Contact history" description="Everything recorded for this lead, oldest first." icon={<History className="size-[18px]" />} />
      <CardBody>
        <ol className="space-y-2.5">
          {entries.map((e) => (
            <li key={e.key} className="flex flex-col gap-0.5 text-sm sm:flex-row sm:gap-3">
              <span className="shrink-0 text-muted tabular-nums sm:w-40">{formatDateTime(e.at)}</span>
              <span className="min-w-0">
                <span className={cn("font-semibold text-navy", e.voided && "line-through")}>{e.title}</span>
                {e.detail && <span className={cn("block text-ink [overflow-wrap:anywhere]", e.voided && "text-muted line-through")}>{e.detail}</span>}
                {e.voided && <span className="block text-xs text-muted">Voided {formatDateTime(e.voided.at)}: {e.voided.reason}</span>}
              </span>
            </li>
          ))}
        </ol>
      </CardBody>
    </Card>
  );
}

export function campaignNameFor(record: DemoReplyRecord, campaigns: LeadWorkspaceConfig["campaigns"]): string | null {
  return record.campaignId ? campaigns.find((c) => c.id === record.campaignId)?.name ?? null : null;
}


