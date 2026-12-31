"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle, Ban, Bot, CircleUserRound, Clock, FileText, Filter, HandHeart, HardDrive, Loader2, MessageSquareReply, OctagonAlert,
  Archive, Database, RefreshCw, RotateCcw, Search, ShieldCheck, Sparkles, Tags, Trash2, UserCheck, UserPlus, X,
} from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { DEMO_CLIENTS, DEMO_CLIENT_IDS } from "@/lib/demo/seed";
import { listDrafts, subscribe as subscribeDrafts, type DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import { newReplyId, type DemoReplyRecord } from "@/lib/data/demo-reply-store";
import { createLiveReplyBackend, demoReplyBackend, type ReplyBackend } from "@/lib/data/reply-backend";
import type { LiveReplyResponse } from "@/lib/integrations/live-handlers";
import { containsContactDetails } from "@/lib/integrations/contact-details";
import type { ReplyResponse } from "@/lib/integrations/nrr04-handler";
import {
  LEAD_STATUS_KEYS, LEAD_STATUS_LABELS, REPLY_CATEGORY_KEYS, REPLY_CATEGORY_LABELS, type LeadStatus, type ReplyCategory,
} from "@/lib/replies/categories";
import { formatDateTime } from "@/lib/format";
import type { RevenueEntry } from "@/lib/data/workflow-mappers";
import type { InboundItem } from "@/lib/data/lead-mappers";
import { assignInboundAction, dismissInboundAction } from "@/lib/actions/workflow";
import { attributionContext } from "@/lib/attribution/attribution";
import { findDuplicateReply } from "@/lib/replies/lead-timeline";
import { contactName, type LeadContact } from "@/lib/replies/lead-types";
import {
  CampaignPanel, campaignNameFor, CustomerPanel, FollowUpSafetyPanel, LeadActionsPanel, LeadSummary, LeadTimelinePanel, RelatedSalesPanel,
  type LeadWorkspaceConfig,
} from "./lead-workspace";
import { cn } from "@/lib/utils";
import { isPlaceholderText } from "@/lib/conversations/placeholder";
import { INBOX_VIEWS, CLASSIFICATION_LABELS, PRIORITY_LABELS, matchesView, triageSort, type InboxView } from "@/lib/replies/triage";
import { ChannelBadge, LeadTriagePanel, PRIORITY_TONES, SafetyBanner } from "./lead-triage";

const NO_DRAFTS: DemoCampaignDraft[] = [];
const CLIENT_TIMEOUT_MS = 65_000;
export const ANALYSIS_LABEL = "AI-generated analysis — human decision required";

export const CATEGORY_TONES: Record<ReplyCategory, Tone> = {
  interested: "teal", question: "sky", not_interested: "slate", unsubscribe: "amber", complaint: "rose", other: "violet",
};
const STATUS_TONES: Record<LeadStatus, Tone> = {
  awaiting_review: "amber", contact_required: "blue", customer_contacted: "sky", appointment_booked: "teal", not_interested: "slate", closed: "navy",
};
const STATUS_HELP: Record<LeadStatus, string> = {
  awaiting_review: "Nobody has reviewed this reply yet.",
  contact_required: "A person needs to contact the customer or the client.",
  customer_contacted: "You (or the client) have personally contacted the customer.",
  appointment_booked: "Recorded manually after a person arranged it. Not a booking-system confirmation.",
  not_interested: "The customer isn't interested.",
  closed: "Nothing further to do.",
};

/** Live mode: real clients and campaigns, replies saved in the database. Omitted in demo mode. */
export interface LiveRepliesConfig {
  initialReplies: DemoReplyRecord[];
  clients: { id: string; businessName: string }[];
  campaigns: { id: string; clientId: string; name: string; targetSegment: string }[];
  canEdit: boolean;
  /** Open this reply first (e.g. from a notification). Ignored if it isn't one of the loaded replies. */
  initialReplyId?: string;
  /** The database has the Phase 4 update (customer links, lead actions). Defaults to false. */
  phase4?: boolean;
  /** Captured replies awaiting a person; null/undefined when automatic capture isn't installed. */
  inbound?: InboundItem[] | null;
  /** Recorded sales, for "Related sales". */
  sales?: RevenueEntry[] | null;
  /** The Revenue Intelligence ledger exists: new work is recorded as a job, older sales are history. */
  ledgerActive?: boolean;
  /** When the server read this data (ISO). */
  loadedAt?: string;
  /** Opened from a phone alert for a reply not yet classified: show its client and highlight it. */
  initialClientId?: string;
  highlightInboundId?: string;
  /** The signed-in team member (for "Assigned to me"). */
  currentUserId?: string;
}

/** A captured, routed reply still unclassified this long after capture is shown as needing a person. */
export const CLASSIFICATION_GRACE_MS = 10 * 60 * 1000;

/** What the analyse form starts with when analysing a captured reply. */
interface AnalysePrefill { inboundId: string; campaignName: string; replyText: string; receivedAt: string; contactId: string | null }

const DEMO_CHOICES = DEMO_CLIENTS.map((c) => ({ id: c.id, businessName: c.businessName }));

export function DemoRepliesLeads({ segments, live }: { segments: string[]; live?: LiveRepliesConfig }) {
  const [backend] = useState<ReplyBackend>(() => (live ? createLiveReplyBackend(live.initialReplies) : demoReplyBackend));
  // Next.js keeps visited pages alive (React Activity), so this component's state
  // survives navigation and Refresh. Each newer server render of the replies is
  // brought into the list in the same render ("adjust state when a prop changes"),
  // so newly captured and classified replies appear without a reload or deployment.
  const [seenReplies, setSeenReplies] = useState(live?.initialReplies);
  if (live && seenReplies !== live.initialReplies) {
    setSeenReplies(live.initialReplies);
    backend.sync?.(live.initialReplies, { notify: false });
  }
  const replies = useSyncExternalStore(backend.subscribe, backend.getSnapshot, backend.getServerSnapshot);
  const clients = live ? live.clients : DEMO_CHOICES;
  const canEdit = live ? live.canEdit : true;
  const linked = live?.initialReplyId ? live.initialReplies.find((r) => r.id === live.initialReplyId) : undefined;
  const [clientId, setClientId] = useState<string>(live
    ? (linked?.clientId ?? (live.initialClientId && live.clients.some((c) => c.id === live.initialClientId) ? live.initialClientId : live.clients[0]?.id) ?? "")
    : DEMO_CLIENT_IDS.abc);
  const [formOpen, setFormOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(linked?.id ?? null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [status, setStatus] = useState("");
  const [view, setView] = useState<InboxView>("");
  const ids = { client: useId(), q: useId(), cat: useId(), status: useId(), view: useId() };
  const client = clients.find((c) => c.id === clientId) ?? clients[0];
  const hasDatabase = live ? !!client : clientId === DEMO_CLIENT_IDS.abc;
  const clientCampaigns = live ? live.campaigns.filter((c) => c.clientId === clientId) : [];
  const formSegments = live ? [...new Set(clientCampaigns.map((c) => c.targetSegment).filter(Boolean))] : segments;
  const demoDrafts = useSyncExternalStore(subscribeDrafts, listDrafts, () => NO_DRAFTS);
  const [prefill, setPrefill] = useState<AnalysePrefill | null>(null);
  const [inbound, setInbound] = useState<InboundItem[] | null>(live?.inbound ?? null);
  const [seenInbound, setSeenInbound] = useState(live?.inbound);
  if (live && seenInbound !== live.inbound) {
    setSeenInbound(live.inbound);
    setInbound(live.inbound ?? null);
  }
  const workspace: LeadWorkspaceConfig = useMemo(() => {
    const campaigns = live
      ? live.campaigns.map((c) => ({ id: c.id, clientId: c.clientId, name: c.name }))
      : demoDrafts.map((d) => ({ id: d.id, clientId: d.clientId, name: d.campaignName }));
    const sales = live ? live.sales ?? null : null;
    const contacts = replies.flatMap((r) => (r.contact ? [{ id: r.contact.id, name: contactName(r.contact) }] : []));
    return {
      backend, canEdit, phase4: live ? !!live.phase4 : true, campaigns, sales, ledgerActive: !!live?.ledgerActive,
      attribution: sales ? attributionContext(replies, campaigns, contacts) : null,
    };
  }, [live, demoDrafts, replies, backend, canEdit]);

  const forClient = replies.filter((r) => r.clientId === clientId);
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    return forClient.filter((r) =>
      (!cat || r.analysis.category === cat) && (!status || r.status === status) && matchesView(r.triage, view, live?.currentUserId ?? null) &&
      (!t || `${r.campaignName} ${r.replyText} ${r.analysis.summary} ${r.analysis.recommended_action} ${r.triage?.classification ? CLASSIFICATION_LABELS[r.triage.classification] : ""} ${r.contact ? contactName(r.contact) : ""}`.toLowerCase().includes(t)))
      .sort(triageSort);
  }, [forClient, q, cat, status, view, live?.currentUserId]);
  const hasTriage = forClient.some((r) => r.triage);
  const selected = filtered.find((r) => r.id === selectedId) ?? filtered[0] ?? null;
  const awaiting = forClient.filter((r) => r.status === "awaiting_review").length;

  if (live && !client) {
    return (
      <Card>
        <EmptyState
          icon={<MessageSquareReply className="size-6" />}
          title="No clients yet"
          description="Add a client first. Replies and leads are recorded per client."
          action={live.canEdit ? <ButtonLink href="/clients/new" icon={<UserPlus className="size-4" aria-hidden />}>Add client</ButtonLink> : undefined}
        />
      </Card>
    );
  }

  return (
    <div className="space-y-6 lg:space-y-8">
      <div className="flex flex-col gap-1.5 rounded-2xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00] sm:p-5" data-testid="replies-banner">
        <p className="flex items-center gap-2 font-bold"><Sparkles className="size-4 shrink-0" aria-hidden />{live ? "Human decisions only — nothing here contacts customers" : "DEMO MODE — fictional replies only"}</p>
        <p className="text-sm">
          {live ? "Paste a customer reply you're authorised to process" : "Paste a fictional customer reply"} and NRR 04 suggests a category and next step. <strong>You decide and make all contact personally.</strong> Nothing here
          replies to customers, books appointments, updates Brevo or contacts, changes eligibility, or starts any automation.
        </p>
      </div>

      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div className="min-w-0 md:w-80">
            <label htmlFor={ids.client} className="text-sm font-semibold text-navy">Client</label>
            <Select id={ids.client} className="mt-1.5" value={clientId} onChange={(e) => { setClientId(e.target.value); setFormOpen(false); setSelectedId(null); }}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
            </Select>
          </div>
          {hasDatabase && (
            <div className="flex flex-wrap items-center gap-3">
              {forClient.length > 0 && <span className="text-sm text-muted"><strong className="text-navy">{forClient.length}</strong> analysed · <strong className="text-navy">{awaiting}</strong> awaiting review</span>}
              {live && <LiveRefresh loadedAt={live.loadedAt} />}
              {canEdit && <Button onClick={() => setFormOpen(true)} disabled={formOpen} icon={<MessageSquareReply className="size-4" aria-hidden />}>Analyse Customer Reply</Button>}
            </div>
          )}
        </div>
      </Card>

      {!hasDatabase ? (
        <Card>
          <EmptyState
            icon={<MessageSquareReply className="size-6" />}
            title={`No fictional replies for ${client.businessName}`}
            description="Only ABC Plumbing & Heating has a fictional customer database in this demo. Choose it to analyse demo replies."
            action={<Button variant="secondary" onClick={() => setClientId(DEMO_CLIENT_IDS.abc)}>Open ABC Plumbing &amp; Heating</Button>}
          />
        </Card>
      ) : (
        <>
          {formOpen && (
            <AnalyseReplyForm
              key={prefill?.inboundId ?? "manual"}
              clientName={client.businessName}
              clientId={clientId}
              segments={formSegments}
              live={!!live}
              campaigns={clientCampaigns}
              backend={backend}
              phase4={workspace.phase4}
              existing={forClient}
              prefill={prefill}
              onSaved={(r) => backend.add(r)}
              onCancel={() => { setFormOpen(false); setPrefill(null); }}
              onOpenExisting={(id) => { setFormOpen(false); setPrefill(null); setSelectedId(id); setQ(""); setCat(""); setStatus(""); }}
              onDone={(id) => {
                if (prefill) setInbound((l) => l?.filter((m) => m.id !== prefill.inboundId) ?? l);
                setFormOpen(false); setPrefill(null); setSelectedId(id); setQ(""); setCat(""); setStatus("");
              }}
            />
          )}

          {live && (
            <InboundQueue
              items={inbound?.filter((m) => m.clientId === clientId) ?? null}
              unmatched={inbound?.filter((m) => m.clientId === null).length ?? 0}
              unmatchedItems={inbound?.filter((m) => m.clientId === null) ?? []}
              clientName={clients.find((c) => c.id === clientId)?.businessName ?? "this client"}
              loadedAt={live.loadedAt}
              highlightId={live.highlightInboundId}
              onAssign={async (m) => {
                const res = await assignInboundAction(m.id, clientId);
                if (!res.ok) return res.message;
                setInbound((l) => l?.map((x) => (x.id === m.id ? { ...x, clientId, status: "pending_review" as const } : x)) ?? l);
                return null;
              }}
              canEdit={canEdit}
              campaigns={clientCampaigns}
              onAnalyse={(m) => {
                setPrefill({
                  inboundId: m.id, replyText: m.excerpt ?? "", receivedAt: m.receivedAt, contactId: m.contactId,
                  campaignName: clientCampaigns.find((c) => c.id === m.campaignId)?.name ?? "",
                });
                setFormOpen(true);
              }}
              onDismissed={(id) => setInbound((l) => l?.filter((m) => m.id !== id) ?? l)}
            />
          )}

          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[340px_minmax(0,1fr)] lg:items-start">
            <Card className="lg:sticky lg:top-6">
              <CardHeader title="Analysed replies" description={`${filtered.length} of ${forClient.length} shown`} icon={<Tags className="size-[18px]" />} />
              <div className="space-y-2 border-t border-line px-4 py-3">
                <div className="relative">
                  <label htmlFor={ids.q} className="sr-only">Search replies</label>
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
                  <Input id={ids.q} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search replies" className="pl-9" />
                </div>
                {hasTriage && (
                  <div>
                    <label htmlFor={ids.view} className="sr-only">Show</label>
                    <Select id={ids.view} name="view" value={view} onChange={(e) => setView(e.target.value as InboxView)}>
                      {INBOX_VIEWS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                    </Select>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-2">
                  <div>
                    <label htmlFor={ids.cat} className="sr-only">Filter by category</label>
                    <Select id={ids.cat} name="category" value={cat} onChange={(e) => setCat(e.target.value)}>
                      <option value="">All categories</option>
                      {REPLY_CATEGORY_KEYS.map((k) => <option key={k} value={k}>{REPLY_CATEGORY_LABELS[k]}</option>)}
                    </Select>
                  </div>
                  <div>
                    <label htmlFor={ids.status} className="sr-only">Filter by lead status</label>
                    <Select id={ids.status} name="status" value={status} onChange={(e) => setStatus(e.target.value)}>
                      <option value="">All statuses</option>
                      {LEAD_STATUS_KEYS.map((k) => <option key={k} value={k}>{LEAD_STATUS_LABELS[k]}</option>)}
                    </Select>
                  </div>
                </div>
              </div>
              {forClient.length === 0 ? (
                <p className="border-t border-line px-5 py-5 text-sm text-muted" data-testid="no-replies">
                  {live ? "No replies recorded for this client yet." : "No replies analysed yet."}{canEdit && <> Choose <strong>Analyse Customer Reply</strong> to add {live ? "one" : "a fictional one"}.</>}
                </p>
              ) : filtered.length === 0 ? (
                <p className="border-t border-line px-5 py-5 text-sm text-muted" data-testid="no-matches">No replies match. Clear the search or filters.</p>
              ) : (
                <ul className="max-h-[36rem] divide-y divide-line overflow-auto border-t border-line" data-testid="reply-list">
                  {filtered.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(r.id)}
                        aria-current={selected?.id === r.id ? "true" : undefined}
                        className={cn("block w-full px-4 py-3 text-left transition-colors hover:bg-canvas/70", selected?.id === r.id && "bg-ice/60")}
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          {r.triage && r.triage.readAt === null && <span className="size-2 rounded-full bg-brand" role="img" aria-label="Unread" />}
                          {r.triage && <ChannelBadge channel={r.triage.channel} />}
                          {r.triage?.safetyEmergency && <Badge tone="rose">Safety</Badge>}
                          {r.triage && !r.triage.safetyEmergency && r.triage.priority !== "normal" && r.triage.priority !== "low" && <Badge tone={PRIORITY_TONES[r.triage.priority]} dot={false}>{PRIORITY_LABELS[r.triage.priority]}</Badge>}
                          <Badge tone={CATEGORY_TONES[r.analysis.category]}>{r.triage?.classification ? CLASSIFICATION_LABELS[r.triage.classification] : REPLY_CATEGORY_LABELS[r.analysis.category]}</Badge>
                          <Badge tone={STATUS_TONES[r.status]} dot={false}>{LEAD_STATUS_LABELS[r.status].replace(" (recorded manually)", "")}</Badge>
                        </span>
                        {r.source === "inbox" && (r.subject || r.contact) && (
                          <span className="mt-1.5 block truncate text-xs font-semibold text-navy" data-testid="reply-list-email">
                            {[r.contact ? contactName(r.contact) : null, r.subject].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        <span className="mt-1.5 block truncate text-sm text-ink">{isPlaceholderText(r.replyText) ? "(email text not captured)" : r.replyText}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted">
                          {r.status === "awaiting_review"
                            ? `Analysed ${formatDateTime(r.createdAt)} · awaiting review`
                            : `Status updated ${formatDateTime(lastStatusAt(r))}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="flex gap-2 border-t border-line px-4 py-3 text-xs text-muted">
                {live ? <Database className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <HardDrive className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
                {live
                  ? "Replies, statuses and notes are saved in the database, so they're the same on every device you sign in from."
                  : "Demo replies and statuses are saved in this browser only. They aren\u2019t shared between devices or people and never go to the database."}
              </p>
            </Card>

            {selected ? (
              <ReplyDetail key={selected.id} record={selected} backend={backend} canEdit={canEdit} workspace={workspace} onDeleted={() => setSelectedId(null)}
                currentUserId={live?.currentUserId ?? null}
                related={selected.contactId ? forClient.filter((r) => r.contactId === selected.contactId && r.id !== selected.id) : []}
                onOpen={setSelectedId} />
            ) : (
              <Card>
                <EmptyState
                  icon={<Bot className="size-6" />}
                  title="Nothing to review yet"
                  description="Analysed replies appear here with the AI's suggestion and your manual lead status."
                />
              </Card>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// --- Analyse form -------------------------------------------------------------

type FormState = { kind: "idle" } | { kind: "loading"; startedAt: number } | { kind: "error"; message: string; detail?: string; missing?: string[] }
  | { kind: "duplicate"; existingId: string | null; existingAt: string | null };

/** "YYYY-MM-DDTHH:mm" in local time, for datetime-local inputs. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

function AnalyseReplyForm({ clientId, clientName, segments, live, campaigns, backend, phase4, existing, prefill, onSaved, onCancel, onDone, onOpenExisting }: {
  clientId: string; clientName: string; segments: string[]; live: boolean; campaigns: LiveRepliesConfig["campaigns"];
  backend: ReplyBackend; phase4: boolean; existing: DemoReplyRecord[]; prefill: AnalysePrefill | null;
  onSaved: (r: DemoReplyRecord) => void; onCancel: () => void; onDone: (id: string) => void; onOpenExisting: (id: string) => void;
}) {
  const { toast } = useToast();
  const demoDrafts = useSyncExternalStore(subscribeDrafts, listDrafts, () => NO_DRAFTS);
  const campaignNames = live ? campaigns.map((c) => c.name) : demoDrafts.map((d) => d.campaignName);
  const [campaignName, setCampaignName] = useState(prefill?.campaignName ?? "");
  const [segment, setSegment] = useState("");
  const [reply, setReply] = useState(prefill?.replyText ?? "");
  const [receivedAt, setReceivedAt] = useState(prefill ? toLocalInput(prefill.receivedAt) : "");
  const [customer, setCustomer] = useState<LeadContact | null>(null);
  const [customerQ, setCustomerQ] = useState("");
  const [customerResults, setCustomerResults] = useState<LeadContact[] | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [state, setState] = useState<FormState>({ kind: "idle" });
  const inFlight = useRef(false);
  const ids = { camp: useId(), seg: useId(), reply: useId(), conf: useId(), list: useId(), recv: useId(), cust: useId() };
  const loading = state.kind === "loading";
  const contactProblem = [campaignName, reply].some((t) => containsContactDetails(t))
    ? (live ? "Remove email addresses and telephone numbers before analysing. Only the reply text is needed." : "Remove email addresses and telephone numbers. Demo replies must be fictional.") : "";
  const [openedAt] = useState(() => Date.now());
  const receivedMs = receivedAt ? new Date(receivedAt).getTime() : null;
  const receivedProblem = receivedMs !== null && (Number.isNaN(receivedMs) || receivedMs > openedAt + 60_000) ? "The reply date can't be in the future." : "";
  const canSubmit = !loading && campaignName.trim() && reply.trim() && confirmed && !contactProblem && !receivedProblem;
  // A captured reply's customer was matched by the database; a person can still pick one when it wasn't.
  const prefillContact = prefill?.contactId ?? null;

  async function findCustomer() {
    if (customerQ.trim().length < 2) return;
    try {
      setCustomerResults(await backend.searchContacts(clientId, customerQ.trim()));
    } catch (e) {
      toast({ tone: "error", title: "Search failed", description: (e as Error).message });
    }
  }

  async function analyse(allowDuplicate = false) {
    if (inFlight.current || !canSubmit) return;
    if (!live && !allowDuplicate) {
      const dup = findDuplicateReply(existing, clientId, reply);
      if (dup) {
        setState({ kind: "duplicate", existingId: dup.id, existingAt: dup.createdAt });
        return;
      }
    }
    inFlight.current = true;
    setState({ kind: "loading", startedAt: Date.now() });
    const receivedIso = receivedMs !== null && !Number.isNaN(receivedMs) ? new Date(receivedMs).toISOString() : null;
    const contactId = customer?.id ?? prefillContact;
    try {
      const res = await fetch("/api/nrr04/analyse-reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(live
          ? {
              client_id: clientId, campaign_name: campaignName.trim(), target_segment: segment || null, reply_text: reply.trim(), confirmed,
              campaign_id: campaigns.find((c) => c.name === campaignName.trim())?.id ?? null,
              // Optional Phase 4 fields: only sent when used, so the request is unchanged otherwise.
              ...(contactId && phase4 && !prefill ? { contact_id: contactId } : {}),
              ...(prefill ? { inbound_message_id: prefill.inboundId } : receivedIso ? { received_at: receivedIso } : {}),
              ...(allowDuplicate ? { allow_duplicate: true } : {}),
            }
          : { client_id: clientId, campaign_name: campaignName.trim(), target_segment: segment || null, reply_text: reply.trim(), fictional_confirmed: confirmed }),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
        cache: "no-store",
      });
      let data: ReplyResponse | LiveReplyResponse | null = null;
      try {
        data = (await res.json()) as ReplyResponse | LiveReplyResponse;
      } catch {
        data = null;
      }
      if (data && data.ok && res.ok && "record" in data) {
        onSaved(data.record);
        toast({ tone: "success", title: "Reply analysed and saved", description: "Review the suggestion and record what you decide." });
        onDone(data.record.id);
        return;
      }
      if (data && data.ok && res.ok && "context" in data) {
        const now = new Date().toISOString();
        const demoCampaignId = demoDrafts.find((d) => d.clientId === data.context.client_id && d.campaignName === data.context.campaign_name)?.id ?? null;
        const record: DemoReplyRecord = {
          id: newReplyId(),
          clientId: data.context.client_id,
          clientName: data.context.client_name,
          campaignName: data.context.campaign_name,
          targetSegment: data.context.target_segment,
          replyText: reply.trim(),
          analysis: data.analysis,
          status: "awaiting_review",
          note: "",
          history: [{ status: "awaiting_review", at: now }],
          createdAt: now,
          updatedAt: now,
          meta: { durationMs: data.meta.duration_ms, completedAt: data.meta.completed_at },
          source: "manual",
          receivedAt: receivedIso,
          campaignId: demoCampaignId,
          campaignLinkedAt: demoCampaignId ? now : null,
          ...(customer ? { contactId: customer.id, contactLinkedAt: now, contact: customer } : {}),
          activities: [],
        };
        try {
          onSaved(record);
        } catch (e) {
          setState({ kind: "error", message: (e as Error).message });
          return;
        }
        toast({ tone: "success", title: "Reply analysed", description: "Review the suggestion and record what you decide." });
        onDone(record.id);
        return;
      }
      if (data && !data.ok && (data as { code?: string }).code === "duplicate_reply") {
        const ex = (data as { existing?: { id?: string; created_at?: string } }).existing;
        setState({ kind: "duplicate", existingId: ex?.id ?? null, existingAt: ex?.created_at ?? null });
        return;
      }
      if (data && !data.ok) setState({ kind: "error", message: data.message, detail: data.detail, missing: data.missing_fields });
      else setState({ kind: "error", message: res.status === 401 ? (live ? "Your session has ended. Please sign in again." : "Your demo session has ended. Please sign in again.") : "The analysis couldn't be completed. Please try again." });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      setState({ kind: "error", message: name === "TimeoutError" || name === "AbortError" ? "The AI analysis took too long and was stopped. Please try again." : "Network problem: the dashboard couldn't reach the server. Check your connection and try again." });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card data-testid="analyse-form">
      <CardHeader title="Analyse Customer Reply" description={live ? "NRR 04 – AI Reply Analyser · suggestions only · nothing is sent" : "NRR 04 – AI Reply Analyser · test mode · fictional replies only"} icon={<MessageSquareReply className="size-[18px]" />} />
      <CardBody className="space-y-4">
        <dl className="text-sm"><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Client</dt><dd className="mt-0.5 font-semibold text-navy">{clientName}</dd></dl>
        <div className="grid gap-4 md:grid-cols-2">
          <Field id={ids.camp} label="Campaign name" required>
            <Input id={ids.camp} list={ids.list} value={campaignName} maxLength={200} onChange={(e) => setCampaignName(e.target.value)} placeholder="e.g. Winter Boiler Service Reminder" disabled={loading} autoComplete="off" />
            <datalist id={ids.list}>{[...new Set(campaignNames)].map((n) => <option key={n} value={n} />)}</datalist>
          </Field>
          <Field id={ids.seg} label="Target segment">
            <Select id={ids.seg} value={segment} onChange={(e) => setSegment(e.target.value)} disabled={loading}>
              <option value="">None</option>
              {segments.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
        </div>
        {prefill && (
          <p className="rounded-lg border border-[#c4dcf7] bg-ice px-3 py-2 text-sm text-navy" data-testid="analyse-captured">
            Analysing a captured reply received {formatDateTime(prefill.receivedAt)}. Contact details were removed when it was captured; check the text before analysing.
            {prefillContact ? " The sender matched one customer record, which will be linked." : " The sender didn't match a single customer record; you can link one afterwards."}
          </p>
        )}
        <Field id={ids.reply} label={live ? "Customer reply" : "Customer reply (fictional)"} required hint={`${reply.length}/3000 characters. Don't include names, email addresses or phone numbers.`} error={contactProblem || undefined}>
          <Textarea id={ids.reply} value={reply} maxLength={3000} rows={5} onChange={(e) => setReply(e.target.value)} placeholder="e.g. Hi, I would be interested in booking a boiler service." disabled={loading} />
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field id={ids.recv} label="Date the customer replied" hint={prefill ? "From the captured email." : "Optional. Leave blank if you don't know; it's never guessed."} error={receivedProblem || undefined}>
            <Input id={ids.recv} type="datetime-local" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} disabled={loading || !!prefill} max={toLocalInput(new Date().toISOString())} />
          </Field>
          {phase4 && !prefill && (
            <div data-testid="analyse-customer">
              <label htmlFor={ids.cust} className="text-sm font-semibold text-navy">Customer (optional)</label>
              {customer ? (
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold text-navy [overflow-wrap:anywhere]">{contactName(customer)}</span>
                  <Button size="sm" variant="secondary" onClick={() => setCustomer(null)} disabled={loading}>Remove</Button>
                </p>
              ) : (
                <>
                  <div className="mt-1.5 flex gap-2">
                    <Input id={ids.cust} value={customerQ} onChange={(e) => setCustomerQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void findCustomer(); } }}
                      placeholder="Search name, email or reference" autoComplete="off" disabled={loading} />
                    <Button size="sm" variant="secondary" onClick={findCustomer} disabled={loading || customerQ.trim().length < 2} aria-label="Search customers" icon={<Search className="size-4" aria-hidden />} />
                  </div>
                  <p className="mt-1 text-xs text-muted">Only used to link the record. Customer details are never sent to the AI.</p>
                  {customerResults && (customerResults.length === 0
                    ? <p className="mt-1 text-xs text-muted">No match. You can link a customer later.</p>
                    : (
                      <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line">
                        {customerResults.map((c) => (
                          <li key={c.id}>
                            <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-canvas" onClick={() => { setCustomer(c); setCustomerResults(null); setCustomerQ(""); }}>
                              <span className="block font-semibold text-navy [overflow-wrap:anywhere]">{contactName(c)}</span>
                              {c.previousService && <span className="block text-xs text-muted">{c.previousService}</span>}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ))}
                </>
              )}
            </div>
          )}
        </div>
        <label htmlFor={ids.conf} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line px-3 py-2.5 text-sm text-ink">
          <input id={ids.conf} type="checkbox" className="mt-0.5 accent-[var(--color-brand)]" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} disabled={loading} />
          {live
            ? <span>I confirm I&rsquo;m <strong>authorised to process</strong> this reply for this client, and I&rsquo;ve removed names, email addresses and phone numbers.</span>
            : <span>I confirm this reply is <strong>fictional</strong> and contains no real customer information.</span>}
        </label>
        {state.kind === "loading" ? (
          <Loading startedAt={state.startedAt} />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:flex">
            <Button onClick={() => analyse()} disabled={!canSubmit} icon={<Bot className="size-4" aria-hidden />}>Analyse Reply</Button>
            <Button variant="secondary" onClick={onCancel} icon={<X className="size-4" aria-hidden />}>Cancel</Button>
          </div>
        )}
        {state.kind === "duplicate" && (
          <div role="alert" className="flex flex-col gap-3 rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00]" data-testid="reply-duplicate">
            <p className="flex gap-2 text-sm"><AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
              <span><strong>This reply has already been analysed for this client</strong>{state.existingAt ? ` (${formatDateTime(state.existingAt)})` : ""}. Analysing it again creates a second lead record.</span></p>
            <div className="grid grid-cols-1 gap-2 sm:flex">
              {state.existingId && <Button size="sm" onClick={() => onOpenExisting(state.existingId!)}>Open existing record</Button>}
              <Button size="sm" variant="secondary" onClick={() => analyse(true)} disabled={!canSubmit}>Analyse anyway</Button>
            </div>
          </div>
        )}
        {state.kind === "error" && (
          <div role="alert" className="flex flex-col gap-3 rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-4 sm:flex-row sm:items-start sm:justify-between" data-testid="reply-error">
            <div className="flex gap-3 text-sm text-[#7f1d16]">
              <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
              <div>
                <p className="font-semibold">Reply not analysed</p>
                <p>{state.message}</p>
                {state.detail && <p className="mt-1">NRR 04 said: {state.detail}</p>}
                {state.missing?.length ? <p className="mt-1">Details: {state.missing.join(", ")}</p> : null}
                <p className="mt-1 text-xs">{live ? "Nothing was recorded as a lead." : "Nothing was saved."}</p>
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={() => analyse()} disabled={!canSubmit} icon={<RotateCcw className="size-4" aria-hidden />}>Try again</Button>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

function Loading({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-[#c4dcf7] bg-ice px-4 py-3 text-sm text-navy">
      <Loader2 className="size-5 shrink-0 animate-spin text-brand" aria-hidden />
      <span className="font-semibold">AI is analysing the reply...</span>
      <span className="ml-auto flex items-center gap-1 text-xs text-muted tabular-nums"><Clock className="size-3.5" aria-hidden />{Math.max(0, Math.floor((now - startedAt) / 1000))}s</span>
    </div>
  );
}

// --- Detail + manual lead management ------------------------------------------

function ReplyDetail({ record: r, backend, canEdit, workspace, onDeleted, currentUserId = null, related = [], onOpen }: {
  record: DemoReplyRecord; backend: ReplyBackend; canEdit: boolean; workspace: LeadWorkspaceConfig; onDeleted: () => void;
  currentUserId?: string | null; related?: DemoReplyRecord[]; onOpen?: (id: string) => void;
}) {
  const { toast } = useToast();
  const live = backend.mode === "live";
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<void>, success: { title: string; description?: string }) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
      toast({ tone: "success", ...success });
    } catch (e) {
      toast({ tone: "error", title: "Not saved", description: (e as Error).message || "Please try again." });
    } finally {
      setBusy(false);
    }
  }
  const [note, setNote] = useState(r.note);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const noteId = useId();
  const a = r.analysis;
  const contact = backend.contactFor(r);

  return (
    <div className="space-y-5" data-testid="reply-detail">
      <div className="flex flex-col gap-1 rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00]">
        <p className="flex items-center gap-2 font-bold"><Sparkles className="size-4 shrink-0" aria-hidden />{ANALYSIS_LABEL}</p>
        <p className="text-sm">The AI only suggests. You decide what happens and contact the customer or client personally.</p>
      </div>

      {r.triage?.safetyEmergency && <SafetyBanner />}

      <LeadSummary record={r} contact={contact} campaignName={campaignNameFor(r, workspace.campaigns)} />

      {live && r.triage && <LeadTriagePanel replyId={r.id} triage={r.triage} canEdit={canEdit} currentUserId={currentUserId} />}

      {related.length > 0 && (
        <Card data-testid="customer-timeline">
          <CardHeader title="This customer's other replies" description="Email and SMS together, newest first." icon={<CircleUserRound className="size-[18px]" />} />
          <CardBody>
            <ul className="divide-y divide-line">
              {[...related].sort((a, b) => (b.receivedAt ?? b.createdAt).localeCompare(a.receivedAt ?? a.createdAt)).map((o) => (
                <li key={o.id}>
                  <button type="button" onClick={() => onOpen?.(o.id)} className="flex w-full flex-col gap-1 py-2 text-left hover:bg-canvas/70 sm:flex-row sm:items-center sm:justify-between">
                    <span className="flex min-w-0 items-center gap-2">
                      {o.triage && <ChannelBadge channel={o.triage.channel} />}
                      <span className="truncate text-sm text-ink">{o.replyText}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">{formatDateTime(o.receivedAt ?? o.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      {a.category === "unsubscribe" && (
        <div role="note" className="flex gap-3 rounded-xl border-2 border-[#f6cbc7] bg-[#fdeeee] p-4 text-[#7f1d16]" data-testid="flag-unsubscribe">
          <Ban className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p className="text-sm"><strong>Unsubscribe request.</strong> Marketing suppression must be recorded before any future communication with this customer.
            Nothing changes automatically: {live ? "link the customer and record the suppression under Opt-out & marketing permission below. Brevo isn't updated from here." : "in live mode the suppression is recorded on the customer's record. Brevo isn't updated from here."}</p>
        </div>
      )}
      {a.category === "complaint" && (
        <div role="note" className="flex gap-3 rounded-xl border-2 border-[#f6cbc7] bg-[#fdeeee] p-4 text-[#7f1d16]" data-testid="flag-complaint">
          <OctagonAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p className="text-sm"><strong>Complaint: personal escalation required.</strong> Discuss it with the client and respond personally. Do not send any automated or marketing message.</p>
        </div>
      )}

      <Card>
        <CardBody className="space-y-4">
          <Block letter="A" title="Classification" icon={<Tags className="size-4" />} testId="detail-category">
            <Badge tone={CATEGORY_TONES[a.category]} className="text-sm">{REPLY_CATEGORY_LABELS[a.category]}</Badge>
          </Block>
          <Block letter="B" title="AI summary" icon={<FileText className="size-4" />} testId="detail-summary"><p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{a.summary}</p></Block>
          <Block letter="C" title="Recommended action" icon={<HandHeart className="size-4" />} testId="detail-action"><p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">{a.recommended_action}</p></Block>
          <div className="grid gap-4 sm:grid-cols-2">
            <Block letter="D" title="Human review" icon={<UserCheck className="size-4" />} testId="detail-human">
              <p className="text-sm font-semibold text-navy">Human review required</p>
            </Block>
            <Block letter="E" title="Follow-up safety" icon={<ShieldCheck className="size-4" />} testId="detail-followups">
              <p className="text-sm font-semibold text-navy">Automated follow-ups stopped</p>
              <p className="mt-1 text-xs text-muted">This is the workflow&rsquo;s required safety state. It does not mean Brevo or any email platform has been updated.</p>
            </Block>
          </div>
          <Block letter="F" title="Warnings" icon={<AlertTriangle className="size-4" />} testId="detail-warnings">
            {a.warnings.length ? (
              <ul className="space-y-1.5">{a.warnings.map((w, i) => <li key={i} className="flex gap-2 text-sm text-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#e69100]" aria-hidden /><span className="[overflow-wrap:anywhere]">{w}</span></li>)}</ul>
            ) : <p className="text-sm text-muted">The AI returned no warnings.</p>}
          </Block>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={live ? "Customer reply" : "Fictional customer reply"} description={`${r.campaignName}${r.targetSegment ? ` · ${r.targetSegment}` : ""} · analysed ${formatDateTime(r.createdAt)}`} icon={<CircleUserRound className="size-[18px]" />} />
        <CardBody><p className="rounded-lg bg-canvas/70 p-3 text-sm leading-relaxed whitespace-pre-line text-ink [overflow-wrap:anywhere]" data-testid="detail-reply">{isPlaceholderText(r.replyText) ? "The text of this email wasn’t captured, so this classification isn’t based on the customer’s words. Check the email in Outlook." : r.replyText}</p></CardBody>
      </Card>

      <CustomerPanel record={r} contact={contact} config={workspace} live={live} />
      <CampaignPanel record={r} config={workspace} />
      <FollowUpSafetyPanel record={r} contact={contact} config={workspace} live={live} />

      <Card data-testid="lead-management">
        <CardHeader title="Manual lead management" description="Record what you decided and did. Nothing here contacts anyone." icon={<Filter className="size-[18px]" />} />
        <CardBody className="space-y-4">
          <fieldset>
            <legend className="text-sm font-semibold text-navy">Lead status</legend>
            <p className="mt-0.5 text-xs text-muted" data-testid="status-since">
              {r.history.length > 1
                ? <>Set to &ldquo;{LEAD_STATUS_LABELS[r.status]}&rdquo; on {formatDateTime(lastStatusAt(r))}. Reply analysed {formatDateTime(r.createdAt)}.</>
                : <>Reply analysed {formatDateTime(r.createdAt)}. No one has changed the status yet.</>}
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {LEAD_STATUS_KEYS.map((s) => (
                <label key={s} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm", r.status === s ? "border-brand/40 bg-ice/60" : "border-line")}>
                  <input
                    type="radio"
                    name={`status-${r.id}`}
                    className="mt-0.5 accent-[var(--color-brand)]"
                    checked={r.status === s}
                    disabled={!canEdit || busy}
                    onChange={() => run(() => backend.setStatus(r.id, s), {
                      title: "Status recorded",
                      description: live ? "Saved. No message or update was sent." : "Saved in this browser only. No message or update was sent.",
                    })}
                  />
                  <span><span className="font-semibold text-navy">{LEAD_STATUS_LABELS[s]}</span><span className="block text-xs text-muted">{STATUS_HELP[s]}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          {r.status === "appointment_booked" && a.category === "unsubscribe" && (
            <p className="rounded-lg bg-[#fdeeee] px-3 py-2 text-sm text-[#7f1d16]">This customer asked to unsubscribe. Make sure suppression is recorded and that any contact was at their request.</p>
          )}
          <div>
            <label htmlFor={noteId} className="text-sm font-semibold text-navy">Private note (optional)</label>
            <Textarea id={noteId} className="mt-1.5" rows={3} maxLength={2000} value={note} disabled={!canEdit} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called the client on Friday; they'll ring the customer." />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted" data-testid="note-saved">
                {r.note ? (r.noteSavedAt ? `Last saved ${formatDateTime(r.noteSavedAt)}` : "Saved") : "No note saved yet"}
              </span>
              <Button variant="secondary" size="sm" disabled={!canEdit || busy || note === r.note} onClick={() => run(() => backend.setNote(r.id, note), { title: "Note saved" })}>Save note</Button>
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">History</p>
            <ol className="mt-1 space-y-1 text-sm text-ink" data-testid="status-history">
              {r.history.map((h, i) => (
                <li key={i} className="flex flex-col sm:flex-row sm:gap-2">
                  <span className="shrink-0 text-muted tabular-nums">{formatDateTime(h.at)}</span>
                  <span>{i === 0 ? `Reply analysed by NRR 04 · ${LEAD_STATUS_LABELS[h.status]}` : `Status changed to ${LEAD_STATUS_LABELS[h.status]}`}</span>
                </li>
              ))}
            </ol>
          </div>
          <p className="rounded-lg bg-canvas px-3 py-2 text-xs text-muted">
            Changing a status only records it{live ? "" : " in this browser"}. It never sends an email, updates a contact or Brevo, changes eligibility or triggers automation.
            &ldquo;Appointment booked&rdquo; is your manual record, not a booking-platform confirmation.
          </p>
          {canEdit && (
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(true)} disabled={busy}
                icon={live ? <Archive className="size-4" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}>{live ? "Archive record" : "Delete demo record"}</Button>
            </div>
          )}
        </CardBody>
      </Card>

      <LeadActionsPanel record={r} config={workspace} />
      <RelatedSalesPanel record={r} config={workspace} />
      <LeadTimelinePanel record={r} />

      <ConfirmDialog
        open={confirmDelete}
        title={live ? "Archive this reply?" : "Delete this demo reply?"}
        description={live
          ? "The reply is hidden from this list. Nothing is deleted from the database, and nobody is contacted."
          : "The fictional reply, its analysis and your status history will be removed from this browser. This can't be undone."}
        confirmLabel={live ? "Archive record" : "Delete demo record"}
        confirmVariant={live ? "primary" : "danger"}
        icon={live ? <Archive className="size-5" /> : <Trash2 className="size-5" />}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void run(async () => { await backend.remove(r.id); onDeleted(); }, { title: live ? "Record archived" : "Demo record deleted" });
        }}
      />
    </div>
  );
}

/** When the current status was set (the latest history entry; the analysis time if never changed). */
function lastStatusAt(r: DemoReplyRecord): string {
  return r.history.length ? r.history[r.history.length - 1].at : r.createdAt;
}

function Block({ letter, title, icon, children, testId }: { letter: string; title: string; icon: ReactNode; children: ReactNode; testId: string }) {
  return (
    <section className="rounded-xl border border-line p-4" data-testid={testId}>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-navy">
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-ice text-brand" aria-hidden>{icon}</span>
        <span className="sr-only">{letter}. </span>{title}
      </h3>
      {children}
    </section>
  );
}

// --- Captured replies (automatic capture; not activated) ----------------------------

const ROUTING_WARNINGS: Record<string, string> = {
  no_route: "No reply mailbox route",
  unknown_mailbox: "Unknown forwarding address",
  retired_mailbox: "Sent to a retired forwarding address",
  recipient_mismatch: "Not addressed to the registered mailbox",
  campaign_other_client: "Campaign reference belonged to another client (ignored)",
};

/** Live: re-read replies and captured messages from the database (no reload, no deployment). */
function LiveRefresh({ loadedAt }: { loadedAt?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <span className="flex items-center gap-2 text-xs text-muted" data-testid="live-refresh">
      {loadedAt && <span className="tabular-nums">Updated {formatDateTime(loadedAt)}</span>}
      <Button size="sm" variant="secondary" loading={pending} onClick={() => startTransition(() => router.refresh())} icon={<RefreshCw className="size-4" aria-hidden />}>
        Refresh
      </Button>
    </span>
  );
}

/** Routed and still unclassified: being classified, or (after the grace period) needs a person. */
export function classificationState(m: InboundItem, loadedAt?: string): "classifying" | "needs_person" | null {
  if (m.status !== "pending_review" || !m.clientId) return null;
  const ref = loadedAt ? Date.parse(loadedAt) : NaN;
  const at = Date.parse(m.capturedAt ?? m.receivedAt);
  if (!Number.isFinite(ref) || !Number.isFinite(at)) return "needs_person";
  return ref - at > CLASSIFICATION_GRACE_MS ? "needs_person" : "classifying";
}

function InboundQueue({ items, unmatched, unmatchedItems = [], clientName, canEdit, campaigns, onAnalyse, onDismissed, onAssign, loadedAt, highlightId }: {
  items: InboundItem[] | null; unmatched: number; unmatchedItems?: InboundItem[]; clientName?: string; canEdit: boolean; campaigns: LiveRepliesConfig["campaigns"]; loadedAt?: string; highlightId?: string;
  onAnalyse: (m: InboundItem) => void; onDismissed: (id: string) => void;
  /** Owner/admin: assign an unrouted message to the current client. Returns an error message, or null. */
  onAssign?: (m: InboundItem) => Promise<string | null>;
}) {
  const [assigning, setAssigning] = useState<string | null>(null);
  const { toast } = useToast();
  useEffect(() => {
    if (highlightId) document.getElementById(`inbound-${highlightId}`)?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [highlightId]);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const reasonId = useId();
  if (items === null) {
    return (
      <p className="flex gap-2 rounded-xl border border-line bg-card px-4 py-3 text-xs text-muted" data-testid="inbound-status">
        <MessageSquareReply className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        Automatic reply capture: not activated. Paste replies in with Analyse Customer Reply.
      </p>
    );
  }
  async function dismiss() {
    if (!dismissing || reason.trim().length < 3) return;
    setBusy(true);
    const res = await dismissInboundAction(dismissing, reason.trim());
    setBusy(false);
    if (!res.ok) { toast({ tone: "error", title: "Not dismissed", description: res.message }); return; }
    onDismissed(dismissing);
    setDismissing(null); setReason("");
    toast({ tone: "success", title: "Captured reply dismissed", description: "It won't be analysed. Its text is deleted at the end of the retention period." });
  }
  return (
    <Card data-testid="inbound-queue">
      <CardHeader title="Captured replies awaiting review" description={`${items.length} for this client${unmatched ? ` · ${unmatched} not matched to a client (admins only)` : ""}. When automatic tracking is on, NRR 04 classifies routed replies; nobody is ever answered automatically.`} icon={<MessageSquareReply className="size-[18px]" />} />
      <CardBody>
        {items.length === 0 ? <p className="text-sm text-muted">No captured replies waiting.</p> : (
          <ul className="divide-y divide-line">
            {items.map((m) => (
              <li key={m.id} id={`inbound-${m.id}`} data-highlighted={m.id === highlightId ? "true" : undefined}
                className={cn("space-y-2 py-3 first:pt-0 last:pb-0", m.id === highlightId && "-mx-2 rounded-xl bg-ice/60 px-2 ring-2 ring-brand/40")}>
                {m.id === highlightId && <p className="text-xs font-semibold text-brand">From your phone alert</p>}
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  <span className="tabular-nums">Received {formatDateTime(m.receivedAt)}</span>
                  <Badge tone={m.contactMatch === "sender_email" ? "teal" : "slate"} dot={false}>{m.contactMatch === "sender_email" ? "Customer matched" : m.contactMatch === "ambiguous" ? "Customer ambiguous" : "Customer not matched"}</Badge>
                  <Badge tone={m.campaignId ? "teal" : "slate"} dot={false} className="max-w-full min-w-0 [overflow-wrap:anywhere]">{m.campaignId ? campaigns.find((c) => c.id === m.campaignId)?.name ?? "Campaign matched" : m.campaignMatch === "ambiguous" ? "Campaign ambiguous" : "Campaign not linked"}</Badge>
                  {m.redactions > 0 && <span>{m.redactions} contact detail{m.redactions === 1 ? "" : "s"} removed</span>}
                  {classificationState(m, loadedAt) === "needs_person" && <span data-testid="classification-incomplete"><Badge tone="amber" dot={false}>Automatic classification didn&rsquo;t complete: analyse it here</Badge></span>}
                  {classificationState(m, loadedAt) === "classifying" && <Badge tone="slate" dot={false}>Being classified</Badge>}
                </p>
                {m.subject && <p className="text-sm font-semibold text-navy [overflow-wrap:anywhere]" data-testid="inbound-subject">{m.subject}</p>}
                {m.textUnavailable
                  ? <p role="note" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">The text of this email wasn&apos;t captured, so it hasn&apos;t been analysed. Open it in Outlook; when it is captured again, its text appears here. Dismiss it if it isn&apos;t a customer reply.</p>
                  : <p className="line-clamp-3 text-sm text-ink [overflow-wrap:anywhere]">{m.excerpt ?? <span className="text-muted">Text deleted (retention period ended).</span>}</p>}
                {canEdit && (dismissing === m.id ? (
                  <div className="space-y-2">
                    <label htmlFor={reasonId} className="text-xs font-semibold text-navy">Why dismiss it?</label>
                    <Input id={reasonId} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Not a reply to a campaign" />
                    <div className="grid grid-cols-2 gap-2 sm:flex">
                      <Button size="sm" variant="danger" onClick={dismiss} disabled={busy || reason.trim().length < 3}>Dismiss</Button>
                      <Button size="sm" variant="secondary" onClick={() => { setDismissing(null); setReason(""); }}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    <Button size="sm" onClick={() => onAnalyse(m)} disabled={!m.excerpt || m.textUnavailable} icon={<Bot className="size-4" aria-hidden />}>Analyse</Button>
                    <Button size="sm" variant="secondary" onClick={() => setDismissing(m.id)}>Dismiss</Button>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        )}
        {canEdit && onAssign && unmatchedItems.length > 0 && (
          <div className="mt-4 border-t border-line pt-4" data-testid="unmatched-queue">
            <p className="text-sm font-semibold text-navy">Not matched to a client (admins only)</p>
            <p className="mt-0.5 text-xs text-muted">Check each one before assigning it. Only assign a message you&rsquo;re sure belongs to {clientName}.</p>
            <ul className="mt-2 divide-y divide-line">
              {unmatchedItems.map((m) => (
                <li key={m.id} className="space-y-2 py-3" data-testid="unmatched-item">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span className="tabular-nums">Received {formatDateTime(m.receivedAt)}</span>
                    {m.routingWarning && <Badge tone="amber" dot={false}>{ROUTING_WARNINGS[m.routingWarning] ?? "Not routed"}</Badge>}
                  </p>
                  {m.subject && <p className="text-sm font-semibold text-navy [overflow-wrap:anywhere]">{m.subject}</p>}
                  {m.textUnavailable
                    ? <p role="note" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">The text of this email wasn&apos;t captured, so it hasn&apos;t been analysed. Open it in Outlook; when it is captured again, its text appears here. Dismiss it if it isn&apos;t a customer reply.</p>
                    : <p className="line-clamp-3 text-sm text-ink [overflow-wrap:anywhere]">{m.excerpt ?? <span className="text-muted">Text deleted (retention period ended).</span>}</p>}
                  {dismissing === m.id ? (
                    <div className="space-y-2">
                      <label htmlFor={`${reasonId}-u`} className="text-xs font-semibold text-navy">Why dismiss it?</label>
                      <Input id={`${reasonId}-u`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Not a reply to a campaign" />
                      <div className="grid grid-cols-2 gap-2 sm:flex">
                        <Button size="sm" variant="danger" onClick={dismiss} disabled={busy || reason.trim().length < 3}>Dismiss</Button>
                        <Button size="sm" variant="secondary" onClick={() => { setDismissing(null); setReason(""); }}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    <Button size="sm" variant="secondary" loading={assigning === m.id} onClick={async () => {
                      setAssigning(m.id);
                      const err = await onAssign(m);
                      setAssigning(null);
                      toast(err ? { tone: "error", title: "Not assigned", description: err } : { tone: "success", title: `Assigned to ${clientName}`, description: "It now waits for analysis with this client's captured replies." });
                    }}>Assign to {clientName}</Button>
                    <Button size="sm" variant="secondary" onClick={() => setDismissing(m.id)}>Dismiss</Button>
                  </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
