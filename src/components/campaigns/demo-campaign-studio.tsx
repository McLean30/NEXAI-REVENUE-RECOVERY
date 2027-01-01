"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import {
  AlertTriangle, ArrowLeft, CalendarDays, ClipboardCheck, FileText, HardDrive, Mail, MailPlus, MousePointerClick, PenLine,
  Save, ShieldAlert, Smartphone, Sparkles, Trash2, Type, Workflow, X, ChevronLeft, ChevronRight, Loader2,
} from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Select, Textarea } from "@/components/ui/form-controls";
import { CampaignAudiencePanel } from "./campaign-audience";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import { CampaignBackendProvider, useCampaignBackend, type CampaignBackend } from "@/lib/data/campaign-backend";
import { issueCount, reviewFlags, unresolvedPlaceholders, wordCount, SEVERITY_LABELS, MAX_SUBJECT_CHARS, MAX_WORDS, type FlagSeverity, type ReviewFlag } from "@/lib/campaigns/review-checks";
import { campaignWorkflow } from "@/lib/campaigns/workflow-status";
import { CampaignProgress } from "./campaign-progress";
import { BREVO_FIRSTNAME_TOKEN, containsBrevoToken, previewPersonalisation, withoutApprovedTokens } from "@/lib/campaigns/personalisation";
import { formatDateTime } from "@/lib/format";
import type { DatabaseFacts, SegmentFacts } from "@/lib/campaigns/preparation";
import { BrevoPreparation } from "./brevo-preparation";
import { BrevoDraftCreation } from "./brevo-draft";
import { LiveCampaignDelivery } from "./live-delivery";
import { replyReference } from "@/lib/replies/mailboxes";
import { EmailText } from "./email-text";
import { cn } from "@/lib/utils";

export interface ScenarioStatus {
  id: string;
  name: string;
  label: string;
  tone: Tone;
  /** What the verified test proved, and its limits. */
  detail?: string;
  /** Whether this server has the scenario's setting (read from settings, not a connection test). */
  server?: string;
}

/** This server's Brevo routes, read from its settings (no Brevo call). */
export interface BrevoRoutes { apiKey: boolean; bulkSending: boolean; individual: boolean }

export const DRAFT_STATUS_LABEL = "DEMO DRAFT — NOT APPROVED FOR SENDING";
export const LIVE_DRAFT_STATUS_LABEL = "DRAFT — NOT APPROVED FOR SENDING";

/** The status shown for a campaign: from its real send state, so a sent campaign is never called a draft. */
export function campaignStatusLabel(live: boolean, sendStatus: string | null | undefined): { label: string; tone: "amber" | "teal" | "rose" | "sky" } {
  if (!live) return { label: DRAFT_STATUS_LABEL, tone: "amber" };
  switch (sendStatus) {
    case "sent": return { label: "SENT", tone: "teal" };
    case "sending": return { label: "SENDING", tone: "sky" };
    case "uncertain": return { label: "SEND OUTCOME TO CHECK", tone: "rose" };
    case "failed": return { label: "SEND FAILED — NOTHING SENT", tone: "rose" };
    default: return { label: LIVE_DRAFT_STATUS_LABEL, tone: "amber" };
  }
}

/** Campaign Studio. Storage comes from the backend: browser (demo) or the Supabase database (live). */
export function DemoCampaignStudio({ scenarios, segments = [], database = { total: 0, verifiedEligible: 0, unverified: 0, ineligible: 0 }, backend: given, brevoRoutes }: {
  scenarios: ScenarioStatus[]; segments?: SegmentFacts[]; database?: DatabaseFacts; backend?: CampaignBackend; brevoRoutes?: BrevoRoutes;
}) {
  const fallback = useCampaignBackend(segments, database);
  const backend = given ?? fallback;
  const live = backend.mode === "live";
  const drafts = useSyncExternalStore(backend.subscribe, backend.getSnapshot, backend.getServerSnapshot);
  const params = useSearchParams();
  const router = useRouter();
  const requested = params.get("draft") || null;
  // Phase 6: one client at a time when there are several (?client=…); a linked draft always opens.
  const clients = [...new Map(drafts.map((d) => [d.clientId, d.clientName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const requestedDraft = drafts.find((d) => d.id === requested) ?? null;
  const clientFilter = requestedDraft?.clientId ?? params.get("client") ?? "";
  const visible = clientFilter ? drafts.filter((d) => d.clientId === clientFilter) : drafts;
  // A requested campaign opens exactly; it never silently falls back to another one.
  const selected = requested ? requestedDraft : visible[0] ?? null;
  const missing = !!requested && !requestedDraft;
  // Live: a campaign saved elsewhere may not be in this page's data yet, so fetch the latest once.
  const [refreshedFor, setRefreshedFor] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const needsRefresh = live && missing && !!requested && refreshedFor !== requested;
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    if (!needsRefresh || !requested || attempted.current.has(requested)) return;
    attempted.current.add(requested);
    startRefresh(() => {
      setRefreshedFor(requested);
      router.refresh();
    });
  }, [needsRefresh, requested, router]);
  const opening = live && missing && (refreshedFor !== requested || refreshing);
  const position = selected ? visible.findIndex((d) => d.id === selected.id) : -1;
  const nav = { prev: position > 0 ? visible[position - 1] : null, next: position >= 0 && position < visible.length - 1 ? visible[position + 1] : null, position, count: visible.length };

  return (
    <CampaignBackendProvider backend={backend}>
    <div className="space-y-6 lg:space-y-8">
      <div className="flex flex-col gap-2 rounded-2xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00] sm:p-5" data-testid="studio-banner">
        <p className="flex items-center gap-2 font-bold"><Sparkles className="size-4 shrink-0" aria-hidden />AI-generated campaign — human review required</p>
        <p className="flex gap-2 text-sm">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {live ? (
              <>
                <strong>Nothing is sent from this dashboard.</strong> Drafts can be reviewed, edited and prepared as unsent Brevo drafts only. There is no
                sending, scheduling, recipient import or approval, and marketing eligibility can&rsquo;t be changed here.
              </>
            ) : (
              <>
                <strong>No campaign may be sent.</strong> None of the fictional contacts are verified eligible for marketing. Drafts here can be reviewed and
                edited only. There is no sending, scheduling, recipient import or approval, and eligibility can&rsquo;t be changed.
              </>
            )}
          </span>
        </p>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start">
        <Card className="lg:sticky lg:top-6">
          <CardHeader title={live ? "Campaign drafts" : "Demo drafts"} description={live ? `${visible.length} saved${clientFilter ? "" : ` across ${clients.length} client${clients.length === 1 ? "" : "s"}`}` : `${drafts.length} saved in this browser`} icon={<FileText className="size-[18px]" />} />
          {live && clients.length > 1 && (
            <div className="border-t border-line px-5 py-3">
              <label htmlFor="studio-client" className="text-xs font-semibold text-muted">Client</label>
              <Select id="studio-client" value={clientFilter} onChange={(e) => router.push(e.target.value ? `/campaign-studio?client=${encodeURIComponent(e.target.value)}` : "/campaign-studio", { scroll: false })}>
                <option value="">All clients</option>
                {clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </Select>
            </div>
          )}
          {visible.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-muted">No drafts yet.</p>
          ) : (
            <ul className="divide-y divide-line border-t border-line" data-testid="draft-list">
              {visible.map((d) => (
                <li key={d.id}>
                  <Link
                    href={`/campaign-studio?draft=${encodeURIComponent(d.id)}`}
                    scroll={false}
                    aria-current={selected?.id === d.id ? "true" : undefined}
                    className={cn("block px-5 py-3.5 transition-colors hover:bg-canvas/70", selected?.id === d.id && "bg-ice/60")}
                  >
                    <span className="block truncate text-sm font-semibold text-navy">{d.campaignName}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted">{d.clientName} · {formatDateTime(d.updatedAt)}</span>
                    {live && (
                      <span className="mt-1.5 flex flex-wrap gap-1.5">
                        {d.segmentId
                          ? <Badge tone="violet" className="max-w-full truncate" dot={false}>{d.segmentName ?? d.targetSegment}</Badge>
                          : <Badge tone="slate" dot={false}>No segment linked</Badge>}
                        {d.brevoDraft ? <Badge tone="teal" dot={false}>Brevo draft</Badge> : d.audienceSync ? <Badge tone="blue" dot={false}>Brevo list ready</Badge> : d.audienceExport ? <Badge tone="blue" dot={false}>Audience reviewed</Badge> : <Badge tone="amber" dot={false}>Draft</Badge>}
                        {d.brevoDraft && d.audienceSync && <Badge tone="blue" dot={false}>Brevo list ready</Badge>}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="flex gap-2 border-t border-line px-5 py-3 text-xs text-muted">
            <HardDrive className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {live
              ? "Saved in the Revenue Recovery database, so it's the same on every device you sign in from."
              : "Demo drafts are saved in this browser only. They aren\u2019t shared between devices or people, and they never go to the database."}
          </p>
        </Card>

        {selected ? (
          <DraftEditor
            brevoRoutes={brevoRoutes}
            key={selected.id}
            draft={selected}
            backend={backend}
            nav={nav}
            onDiscarded={() => router.replace("/campaign-studio", { scroll: false })}
          />
        ) : opening ? (
          <Card data-testid="draft-opening">
            <p className="flex items-center gap-2 p-6 text-sm text-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Opening campaign…</p>
          </Card>
        ) : missing ? (
          <Card data-testid="draft-missing">
            <EmptyState
              icon={<PenLine className="size-6" />}
              title="This campaign isn't available"
              description="It may have been discarded, or it isn't one you can see. Choose a campaign from the list instead."
              action={<ButtonLink href="/campaign-studio" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Show all campaigns</ButtonLink>}
            />
          </Card>
        ) : (
          <Card>
            <EmptyState
              icon={<PenLine className="size-6" />}
              title="No campaign drafts yet"
              description={live
                ? "Analyse a client's customer database on Customer Databases, then choose Create Campaign Draft. The draft opens here for review and editing."
                : "Run the AI analysis on Customer Databases, then choose Create Campaign Draft. The draft opens here for review and editing."}
              action={<ButtonLink href="/customer-databases" icon={<ArrowLeft className="size-4" aria-hidden />}>Go to Customer Databases</ButtonLink>}
            />
          </Card>
        )}
      </div>

      <Card>
        <CardHeader title="Make.com scenarios" description={live ? "Dated results are past test runs, not live checks. \u201cOn this server\u201d only says whether its setting is present. For a recent connection check, use Settings \u2192 Integrations." : "Past test results only. Demo mode never contacts Make.com."} icon={<Workflow className="size-[18px]" />} />
        <ul className="grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4" data-testid="scenario-status">
          {scenarios.map((s) => (
            <li key={s.id} className="border-line p-5 sm:border-t xl:border-t-0 xl:border-l xl:first:border-l-0">
              <Badge tone={s.tone} className="max-w-full whitespace-normal">{s.label}</Badge>
              <p className="mt-2 text-sm font-semibold text-navy">{s.name}</p>
              {s.detail && <p className="mt-1 text-xs leading-relaxed text-muted">{s.detail}</p>}
              {live && s.server && <p className="mt-1.5 text-xs font-medium text-navy" data-testid="scenario-server">{s.server}</p>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
    </CampaignBackendProvider>
  );
}

interface Working {
  campaignName: string;
  subject: string;
  emailBody: string;
  followUpEmail: string;
  callToAction: string;
}
const pickWorking = (d: DemoCampaignDraft): Working => ({
  campaignName: d.campaignName, subject: d.subject, emailBody: d.emailBody, followUpEmail: d.followUpEmail, callToAction: d.callToAction,
});

interface DraftNav { prev: DemoCampaignDraft | null; next: DemoCampaignDraft | null; position: number; count: number }

function DraftEditor({ draft, backend, onDiscarded, nav, brevoRoutes }: { draft: DemoCampaignDraft; backend: CampaignBackend; onDiscarded: () => void; nav?: DraftNav; brevoRoutes?: BrevoRoutes }) {
  const { toast } = useToast();
  const live = backend.mode === "live";
  const { segments, database } = backend.facts(draft);
  const status = campaignStatusLabel(live, draft.sendStatus);
  const statusLabel = status.label;
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [w, setW] = useState<Working>(() => pickWorking(draft));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const ids = { name: useId(), subject: useId(), email: useId(), follow: useId(), cta: useId() };
  const dirty = JSON.stringify(w) !== JSON.stringify(pickWorking(draft));
  const flags = useMemo(() => reviewFlags(w, { approvedOffer: draft.approvedOffer, ctaUrl: draft.ctaUrl, businessName: draft.clientName }), [w, draft.approvedOffer, draft.ctaUrl, draft.clientName]);
  const issues = issueCount(flags);
  const workflow = campaignWorkflow(draft, { dirty, issues, live });
  const set = (k: keyof Working) => (e: { target: { value: string } }) => setW((cur) => ({ ...cur, [k]: e.target.value }));

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save() {
    if (!w.campaignName.trim()) {
      toast({ tone: "error", title: "Not saved", description: "Give the campaign a name." });
      return;
    }
    setSaving(true);
    try {
      // Changed content needs a fresh preparation check; editing is never approval.
      await backend.saveContent(draft, w);
      setEditing(false);
      toast(live
        ? { tone: "success", title: "Draft saved", description: "Saved to the database. It is still not approved for sending." }
        : { tone: "success", title: "Demo draft saved", description: "Saved in this browser. It is still not approved for sending." });
    } catch (e) {
      toast({ tone: "error", title: "Not saved", description: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  function cancel() {
    setW(pickWorking(draft));
    setEditing(false);
  }

  return (
    <div className="space-y-5 scroll-mt-24" id="draft-top" data-testid="draft-editor">
      {/* H. Actions */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Badge tone={status.tone} className="self-start whitespace-normal">{statusLabel}</Badge>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
            {editing ? (
              <>
                <Button onClick={save} disabled={!dirty || saving} loading={saving} icon={<Save className="size-4" aria-hidden />}>{live ? "Save draft" : "Save demo draft"}</Button>
                <Button variant="secondary" onClick={cancel} icon={<X className="size-4" aria-hidden />}>Cancel edits</Button>
              </>
            ) : (
              <Button onClick={() => setEditing(true)} icon={<PenLine className="size-4" aria-hidden />}>Edit draft</Button>
            )}
            <Button variant="secondary" onClick={() => setConfirmDiscard(true)} icon={<Trash2 className="size-4" aria-hidden />}>Discard draft</Button>
            <ButtonLink href="/customer-databases#analysis" variant="ghost" icon={<ArrowLeft className="size-4" aria-hidden />}>Return to analysis</ButtonLink>
          </div>
        </div>
        {dirty && <p className="mt-3 text-xs font-semibold text-[#8a4b00]">You have unsaved changes.</p>}
        {nav && nav.count > 1 && (
          <nav aria-label="Campaigns" className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3 text-sm" data-testid="campaign-nav">
            {nav.prev ? <Link href={`/campaign-studio?draft=${encodeURIComponent(nav.prev.id)}`} scroll={false} className="inline-flex min-h-10 items-center gap-1 font-semibold text-brand hover:underline"><ChevronLeft className="size-4" aria-hidden /> Previous</Link> : <span />}
            <span className="text-muted tabular">Campaign {nav.position + 1} of {nav.count}</span>
            {nav.next ? <Link href={`/campaign-studio?draft=${encodeURIComponent(nav.next.id)}`} scroll={false} className="inline-flex min-h-10 items-center gap-1 font-semibold text-brand hover:underline">Next <ChevronRight className="size-4" aria-hidden /></Link> : <span />}
          </nav>
        )}
      </Card>

      <CampaignProgress steps={workflow.steps} badges={workflow.badges} />

      {/* A. Overview */}
      <Section title="Campaign overview" icon={<ClipboardCheck className="size-4" />} testId="section-overview">
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <Item label="Campaign name" full>
            {editing ? (
              <Input id={ids.name} aria-label="Campaign name" value={w.campaignName} maxLength={200} onChange={set("campaignName")} />
            ) : (
              <span className="text-base font-semibold text-navy" data-testid="campaign-name">{draft.campaignName}</span>
            )}
          </Item>
          <Item label={live ? "Client" : "Fictional client"}>{draft.clientName}</Item>
          <Item label="Status"><span className={`font-bold tracking-wide ${status.tone === "teal" ? "text-[#0f6e5c]" : status.tone === "rose" ? "text-[#9f1c13]" : "text-[#8a4b00]"}`}>{statusLabel}{draft.sendStatus === "sent" && draft.sentAt ? ` · ${new Date(draft.sentAt).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}</span></Item>
          <Item label="Target customer segment">
            {draft.segmentId ? (
              <Link href={`/customer-databases/segments/${draft.segmentId}`} className="font-semibold text-brand hover:underline" data-testid="linked-segment">{draft.segmentName ?? draft.targetSegment}</Link>
            ) : draft.targetSegment}
            {draft.segmentId && <span className="block text-xs text-muted">Permanently linked segment{draft.segmentArchived ? " (archived)" : ""}</span>}
            {live && !draft.segmentId && <span className="block text-xs text-muted">Text only: this older draft isn&rsquo;t linked to a segment, so it has no audience</span>}
            {draft.targetSegmentSource === "nrr01" && <span className="block text-xs text-muted">From the NRR 01 analysis (NRR 02 didn&rsquo;t name one)</span>}
          </Item>
          {live && replyReference(draft.replyRef) && (
            <Item label="Reply reference" full>
              <span className="font-mono text-sm" data-testid="reply-reference">{replyReference(draft.replyRef)}</span>
              <span className="block text-xs text-muted">Include it in the email (for example in the footer) so replies are tracked to this campaign. It only works within this client.</span>
            </Item>
          )}
          {draft.campaignStrategy && <Item label="Campaign strategy" full><span className="whitespace-pre-wrap">{draft.campaignStrategy}</span></Item>}
          <Item label="Campaign goal">{draft.campaignGoal}</Item>
          <Item label="Date created"><span className="inline-flex items-center gap-1.5"><CalendarDays className="size-3.5 text-muted" aria-hidden />{formatDateTime(draft.createdAt)}</span></Item>
          <Item label="Last saved">{formatDateTime(draft.updatedAt)}</Item>
          {draft.approvedOffer && <Item label="Approved offer">{draft.approvedOffer}</Item>}
          {draft.ctaUrl && <Item label="Booking page">{draft.ctaUrl}</Item>}
          <Item label="Your edits" full>
            <span data-testid="edits-protected">New AI runs always create a separate draft, so they never replace changes you&rsquo;ve saved here.</span>
          </Item>
        </dl>
      </Section>

      {/* B. Subject lines */}
      <Section title="Subject line" icon={<Type className="size-4" />} testId="section-subjects">
        <p className="mb-3 text-sm text-muted">
          {editing ? "Compare the suggestions, pick one, then adjust the wording if you like." : "The AI suggested these. Choose Edit draft to pick a different one or change the wording."}
        </p>
        {draft.subjectLines.length === 0 && <p className="mb-2 text-sm text-muted" data-testid="no-subject-suggestions">The AI returned no subject suggestions. Write one below.</p>}
        <fieldset disabled={!editing} className="grid gap-2 md:grid-cols-3">
          <legend className="sr-only">Choose a subject line</legend>
          {draft.subjectLines.map((s, i) => (
            <SubjectOption
              key={i}
              index={i}
              name={`subject-${draft.id}`}
              text={s}
              checked={w.subject === s}
              editing={editing}
              onSelect={() => setW((cur) => ({ ...cur, subject: s }))}
            />
          ))}
        </fieldset>
        <div className="mt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor={ids.subject} className="text-sm font-semibold text-navy">Chosen subject line</label>
            <span className={cn("text-xs tabular-nums", w.subject.trim().length > MAX_SUBJECT_CHARS ? "font-semibold text-[#8a4b00]" : "text-muted")} data-testid="subject-count">
              {w.subject.trim().length}/{MAX_SUBJECT_CHARS} characters
            </span>
          </div>
          {editing ? (
            <Input id={ids.subject} className="mt-1.5" value={w.subject} maxLength={200} onChange={set("subject")} />
          ) : (
            <p id={ids.subject} className="mt-1 text-sm text-ink [overflow-wrap:anywhere]" data-testid="chosen-subject">{draft.subject || "None chosen"}</p>
          )}
          {w.subject.trim() && !draft.subjectLines.includes(w.subject) && (
            <p className="mt-1.5 text-xs text-muted" data-testid="subject-own-wording">Your own wording (not one of the AI suggestions).</p>
          )}
        </div>
      </Section>

      {/* C, D */}
      <div className="grid gap-5 xl:grid-cols-2">
        <Section title="Main email" icon={<Mail className="size-4" />} testId="section-email">
          <EditableText id={ids.email} label="Main email" editing={editing} value={w.emailBody} onChange={set("emailBody")} rows={16} maxWords={MAX_WORDS["Main email"]} />
        </Section>
        <Section title="Follow-up email (optional)" icon={<MailPlus className="size-4" />} testId="section-followup">
          {!editing && !w.followUpEmail ? (
            <p className="text-sm text-muted">No follow-up email was suggested.</p>
          ) : (
            <EditableText id={ids.follow} label="Follow-up email" editing={editing} value={w.followUpEmail} onChange={set("followUpEmail")} rows={12} maxWords={MAX_WORDS["Follow-up email"]} />
          )}
        </Section>
      </div>

      <PersonalisedPreview emailBody={w.emailBody} followUpEmail={w.followUpEmail} subject={w.subject} callToAction={w.callToAction} sender={draft.clientName} />

      {/* E. CTA */}
      <Section title="Call to action" icon={<MousePointerClick className="size-4" />} testId="section-cta">
        {editing ? (
          <Input id={ids.cta} aria-label="Call to action" value={w.callToAction} maxLength={500} onChange={set("callToAction")} />
        ) : (
          <p className="text-sm font-semibold text-navy [overflow-wrap:anywhere]">{draft.callToAction}</p>
        )}
      </Section>

      {/* F. Warnings */}
      <Section title="Warnings and review checks" icon={<AlertTriangle className="size-4" />} testId="section-warnings" className="border-[#fbdca4]">
        <ul className="space-y-2">
          <li className="flex gap-2 text-sm font-semibold text-[#8a4b00]"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />No contacts are verified eligible. This campaign must not be sent.</li>
          {draft.warnings.map((x, i) => (
            <li key={i} className="flex gap-2 text-sm text-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#e69100]" aria-hidden /><span className="[overflow-wrap:anywhere]">{x}</span></li>
          ))}
          {draft.warnings.length === 0 && <li className="text-sm text-muted">The AI returned no additional warnings.</li>}
        </ul>
        <h4 className="mt-5 text-sm font-bold text-navy">Automatic copy checks</h4>
        <p className="text-xs text-muted">These point out things to look at. They never change your text or approve anything, and style suggestions never block anything.</p>
        {issues === 0 ? (
          <p className="mt-2 text-sm text-teal-700" data-testid="review-flags-none">No issues found by the automatic checks. A person still needs to review the copy.</p>
        ) : (
          <FlagGroups flags={flags.filter((f) => f.severity !== "tip")} testId="review-flags" />
        )}
        {flags.some((f) => f.severity === "tip") && (
          <div className="mt-4">
            <h5 className="text-xs font-bold tracking-wide text-muted uppercase">Style suggestions</h5>
            <FlagGroups flags={flags.filter((f) => f.severity === "tip")} testId="review-tips" />
          </div>
        )}
      </Section>

      {live && <CampaignAudiencePanel draft={draft} />}

      <BrevoPreparation
        draft={draft}
        editing={editing}
        dirty={dirty}
        flagCount={issues}
        segments={segments}
        database={database}
        brevoRoutes={brevoRoutes}
        onBackToEditing={() => {
          setEditing(true);
          document.getElementById("draft-top")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }}
      />

      <BrevoDraftCreation draft={draft} editing={editing} dirty={dirty} segments={segments} database={database} />

      {live && <LiveCampaignDelivery campaignId={draft.id} editing={editing} dirty={dirty} />}

      <p className="text-xs text-muted">
        {live
          ? "Created by NRR 02 (test mode). AI output was not changed automatically."
          : `Created by NRR 02 in ${Math.round(draft.source.nrr02DurationMs / 1000)}s · test mode · fictional data. AI output was not changed automatically.`}
      </p>

      <ConfirmDialog
        open={confirmDiscard}
        title={live ? "Archive this draft?" : "Discard this demo draft?"}
        description={live
          ? "It will be archived and removed from Campaign Studio. Nothing is deleted, and any Brevo draft already created stays in Brevo."
          : "It will be removed from this browser. This can't be undone. Your analysis on Customer Databases is not affected."}
        confirmLabel="Discard draft"
        confirmVariant="danger"
        icon={<Trash2 className="size-5" />}
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={async () => {
          setConfirmDiscard(false);
          try {
            await backend.discard(draft);
            toast({ tone: "success", title: live ? "Draft archived" : "Demo draft discarded" });
            onDiscarded();
          } catch (e) {
            toast({ tone: "error", title: "Not changed", description: (e as Error).message });
          }
        }}
      />
    </div>
  );
}

function Section({ title, icon, children, testId, className }: { title: string; icon: ReactNode; children: ReactNode; testId?: string; className?: string }) {
  return (
    <Card className={className} data-testid={testId}>
      <CardBody>
        <h3 className="mb-3 flex items-center gap-2 text-[15px] font-bold text-navy">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-ice text-brand" aria-hidden>{icon}</span>
          {title}
        </h3>
        {children}
      </CardBody>
    </Card>
  );
}

function Item({ label, children, full }: { label: string; children: ReactNode; full?: boolean }) {
  return (
    <div className={cn("min-w-0", full && "sm:col-span-2")}>
      <dt className="text-xs font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="mt-1 text-sm text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function EditableText({ id, label, editing, value, onChange, rows, maxWords }: {
  id: string; label: string; editing: boolean; value: string; onChange: (e: { target: { value: string } }) => void; rows: number; maxWords: number;
}) {
  const words = wordCount(withoutApprovedTokens(value));
  const counter = (
    <p className={cn("mt-1.5 text-xs tabular-nums", words > maxWords ? "font-semibold text-[#8a4b00]" : "text-muted")} data-testid={`${id}-words`}>
      {words} word{words === 1 ? "" : "s"} · aim for under {maxWords}
    </p>
  );
  return editing ? (
    <>
      <Textarea id={id} aria-label={label} value={value} onChange={onChange} rows={rows} maxLength={10_000} className="font-[inherit] leading-relaxed" />
      {counter}
    </>
  ) : (
    <>
      <EmailText text={value} className="rounded-lg bg-canvas/70 p-3" />
      {counter}
    </>
  );
}

const subjectTone = (n: number) => (n === 0 ? "bg-line" : n <= 50 ? "bg-teal" : n <= MAX_SUBJECT_CHARS ? "bg-[#e69100]" : "bg-[#d64545]");

/** One AI subject suggestion as a comparable card: text, length and any checks for it alone. */
function SubjectOption({ index, name, text, checked, editing, onSelect }: {
  index: number; name: string; text: string; checked: boolean; editing: boolean; onSelect: () => void;
}) {
  const len = text.trim().length;
  const own = reviewFlags({ subject: text, emailBody: "", followUpEmail: "", callToAction: "" }, { approvedOffer: null, ctaUrl: null })
    .filter((f) => f.part === "Subject line" && f.code !== "empty_subject");
  return (
    <label
      className={cn(
        "flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl border p-3 text-sm transition-colors",
        checked ? "border-brand bg-ice/60 ring-1 ring-brand/30" : "border-line hover:bg-canvas/60",
        !editing && "cursor-default hover:bg-transparent",
      )}
      data-testid={`subject-option-${index}`}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-bold text-muted">
          <input type="radio" name={name} aria-label={text} className="accent-[var(--color-brand)]" checked={checked} onChange={onSelect} />
          Option {index + 1}
        </span>
        {checked && <Badge tone="blue" dot={false}>Selected</Badge>}
      </span>
      <span className="font-semibold text-navy [overflow-wrap:anywhere]">{text}</span>
      <span className="mt-auto space-y-1">
        <span className="block h-1.5 overflow-hidden rounded-full bg-canvas" aria-hidden>
          <span className={cn("block h-full rounded-full", subjectTone(len))} style={{ width: `${Math.min(100, (len / MAX_SUBJECT_CHARS) * 100)}%` }} />
        </span>
        <span className="block text-xs text-muted tabular-nums">{len} characters{len > MAX_SUBJECT_CHARS ? " · may be cut off on phones" : ""}</span>
        {own.map((f) => <span key={f.code} className="block text-xs text-[#8a4b00]">{f.severity === "tip" ? "Tip" : SEVERITY_LABELS[f.severity]}: {f.message}</span>)}
      </span>
    </label>
  );
}

const SEVERITY_STYLE: Record<FlagSeverity, string> = {
  fix: "border-[#f6cbc7] bg-[#fdeeee] text-[#7f1d16]",
  review: "border-[#fbdca4] bg-[#fff6e5] text-[#6b3a00]",
  tip: "border-line bg-canvas/70 text-ink",
};

function FlagGroups({ flags, testId }: { flags: ReviewFlag[]; testId: string }) {
  const order: FlagSeverity[] = ["fix", "review", "tip"];
  return (
    <ul className="mt-2 space-y-1.5" data-testid={testId}>
      {order.flatMap((sev) => flags.filter((f) => f.severity === sev)).map((f, i) => (
        <li key={i} className={cn("rounded-lg border px-3 py-2 text-sm", SEVERITY_STYLE[f.severity])} data-severity={f.severity}>
          <span className="mb-0.5 flex flex-wrap items-center gap-x-2 text-xs font-bold tracking-wide uppercase">
            <span>{SEVERITY_LABELS[f.severity]}</span><span aria-hidden>·</span><span>{f.part}</span>
          </span>
          <span className="block [overflow-wrap:anywhere]">{f.message}</span>
          {f.suggestion && <span className="mt-1 block text-xs opacity-90"><strong>Suggestion:</strong> {f.suggestion}</span>}
        </li>
      ))}
    </ul>
  );
}

const PREVIEW_PEOPLE = [
  { id: "sarah", label: "Example name: Sarah", firstName: "Sarah" },
  { id: "none", label: "Customer with no first name", firstName: null },
] as const;

/**
 * Display-only preview as a customer would see it on a phone. The stored draft
 * keeps Brevo's placeholder unchanged; the exact Brevo-ready text is available below.
 */
function PersonalisedPreview({ emailBody, followUpEmail, subject, callToAction, sender }: {
  emailBody: string; followUpEmail: string; subject: string; callToAction: string; sender: string;
}) {
  const [who, setWho] = useState<(typeof PREVIEW_PEOPLE)[number]["id"]>("sarah");
  const person = PREVIEW_PEOPLE.find((p) => p.id === who)!;
  const hasToken = containsBrevoToken(emailBody) || containsBrevoToken(followUpEmail);
  const unresolved = [...new Set([...unresolvedPlaceholders(emailBody), ...unresolvedPlaceholders(followUpEmail)])];
  return (
    <Section title="Email preview (example names)" icon={<Smartphone className="size-4" />} testId="section-personalised-preview">
      <p className="text-sm text-muted">
        How the email reads on a phone. Brevo replaces <code className="rounded bg-canvas px-1 py-0.5 text-xs text-navy [overflow-wrap:anywhere]">{BREVO_FIRSTNAME_TOKEN}</code> with
        each contact&rsquo;s first name when a campaign is sent, or &ldquo;there&rdquo; if none is recorded. This preview uses example names only; the saved
        draft keeps the placeholder unchanged.
      </p>
      <div role="radiogroup" aria-label="Preview as" className="mt-3 flex flex-wrap gap-2">
        {PREVIEW_PEOPLE.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={who === p.id}
            onClick={() => setWho(p.id)}
            className={cn(
              "min-h-11 rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors",
              who === p.id ? "border-brand bg-ice text-brand" : "border-line text-muted hover:bg-canvas",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {!hasToken && <p className="mt-3 text-sm text-[#8a4b00]">This draft doesn&rsquo;t use the first-name placeholder, so every contact would see the same greeting.</p>}
      {unresolved.length > 0 && (
        <p className="mt-3 text-sm font-semibold text-[#7f1d16]" data-testid="preview-unresolved">
          Unresolved placeholder{unresolved.length === 1 ? "" : "s"} {unresolved.join(", ")} would be shown to customers exactly as written. Fix before use.
        </p>
      )}
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <PhoneFrame label="Main email" sender={sender} subject={subject}>
          <EmailText mode="preview" text={previewPersonalisation(emailBody, person.firstName)} testId="preview-email" />
          {callToAction.trim() && <p className="mt-3 rounded-lg bg-ice px-3 py-2 text-sm font-semibold text-brand [overflow-wrap:anywhere]" data-testid="preview-cta">{callToAction}</p>}
        </PhoneFrame>
        {followUpEmail && (
          <PhoneFrame label="Follow-up (sent separately, later)" sender={sender} subject={subject ? `Re: ${subject}` : ""} subjectNote="Subject shown for illustration">
            <EmailText mode="preview" text={previewPersonalisation(followUpEmail, person.firstName)} testId="preview-followup" />
          </PhoneFrame>
        )}
      </div>
      <details className="mt-4 rounded-xl border border-line">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold text-navy">Brevo-ready text (exactly as saved)</summary>
        <div className="space-y-3 border-t border-line px-4 py-3">
          <pre className="text-xs leading-relaxed whitespace-pre-wrap text-ink [overflow-wrap:anywhere]" data-testid="brevo-ready-email">{emailBody}</pre>
          {followUpEmail && <pre className="border-t border-line pt-3 text-xs leading-relaxed whitespace-pre-wrap text-ink [overflow-wrap:anywhere]" data-testid="brevo-ready-followup">{followUpEmail}</pre>}
        </div>
      </details>
    </Section>
  );
}

function PhoneFrame({ label, sender, subject, subjectNote, children }: { label: string; sender: string; subject: string; subjectNote?: string; children: ReactNode }) {
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{label}</figcaption>
      <div className="mx-auto w-full max-w-[400px] overflow-hidden rounded-[1.25rem] border border-line bg-surface shadow-sm">
        <div className="border-b border-line bg-canvas/70 px-4 py-3">
          <p className="truncate text-sm font-bold text-navy">{sender || "Your business"}</p>
          <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{subject || <span className="text-muted">No subject chosen</span>}</p>
          {subjectNote && <p className="text-[11px] text-muted">{subjectNote}</p>}
        </div>
        <div className="px-4 py-4">{children}</div>
      </div>
    </figure>
  );
}
