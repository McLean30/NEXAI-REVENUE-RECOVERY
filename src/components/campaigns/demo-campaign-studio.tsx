"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  AlertTriangle, ArrowLeft, CalendarDays, ClipboardCheck, FileText, HardDrive, Mail, MailPlus, MousePointerClick, PenLine,
  Save, ShieldAlert, Sparkles, Trash2, Type, UserRound, Workflow, X,
} from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Textarea } from "@/components/ui/form-controls";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import { CampaignBackendProvider, useCampaignBackend, type CampaignBackend } from "@/lib/data/campaign-backend";
import { reviewFlags } from "@/lib/campaigns/review-checks";
import { BREVO_FIRSTNAME_TOKEN, containsBrevoToken, previewPersonalisation } from "@/lib/campaigns/personalisation";
import { formatDateTime } from "@/lib/format";
import type { DatabaseFacts, SegmentFacts } from "@/lib/campaigns/preparation";
import { BrevoPreparation } from "./brevo-preparation";
import { BrevoDraftCreation } from "./brevo-draft";
import { EmailText } from "./email-text";
import { cn } from "@/lib/utils";

export interface ScenarioStatus {
  id: string;
  name: string;
  label: string;
  tone: Tone;
  /** What the verified test proved, and its limits. */
  detail?: string;
}

export const DRAFT_STATUS_LABEL = "DEMO DRAFT — NOT APPROVED FOR SENDING";
export const LIVE_DRAFT_STATUS_LABEL = "DRAFT — NOT APPROVED FOR SENDING";

/** Campaign Studio. Storage comes from the backend: browser (demo) or the Supabase database (live). */
export function DemoCampaignStudio({ scenarios, segments = [], database = { total: 0, verifiedEligible: 0, unverified: 0, ineligible: 0 }, backend: given }: {
  scenarios: ScenarioStatus[]; segments?: SegmentFacts[]; database?: DatabaseFacts; backend?: CampaignBackend;
}) {
  const fallback = useCampaignBackend(segments, database);
  const backend = given ?? fallback;
  const live = backend.mode === "live";
  const drafts = useSyncExternalStore(backend.subscribe, backend.getSnapshot, backend.getServerSnapshot);
  const params = useSearchParams();
  const router = useRouter();
  const requested = params.get("draft");
  const selected = drafts.find((d) => d.id === requested) ?? drafts[0] ?? null;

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
          <CardHeader title={live ? "Campaign drafts" : "Demo drafts"} description={live ? `${drafts.length} saved` : `${drafts.length} saved in this browser`} icon={<FileText className="size-[18px]" />} />
          {drafts.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-muted">No drafts yet.</p>
          ) : (
            <ul className="divide-y divide-line border-t border-line" data-testid="draft-list">
              {drafts.map((d) => (
                <li key={d.id}>
                  <Link
                    href={`/campaign-studio?draft=${encodeURIComponent(d.id)}`}
                    scroll={false}
                    aria-current={selected?.id === d.id ? "true" : undefined}
                    className={cn("block px-5 py-3.5 transition-colors hover:bg-canvas/70", selected?.id === d.id && "bg-ice/60")}
                  >
                    <span className="block truncate text-sm font-semibold text-navy">{d.campaignName}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted">{d.clientName} · {formatDateTime(d.updatedAt)}</span>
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
            key={selected.id}
            draft={selected}
            backend={backend}
            onDiscarded={() => router.replace("/campaign-studio", { scroll: false })}
          />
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
        <CardHeader title="Make.com scenarios" description="Last verified test results. Live connectivity isn't monitored here: a scenario switched off in Make.com still shows its last result." icon={<Workflow className="size-[18px]" />} />
        <ul className="grid divide-y divide-line sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4" data-testid="scenario-status">
          {scenarios.map((s) => (
            <li key={s.id} className="border-line p-5 sm:border-t xl:border-t-0 xl:border-l xl:first:border-l-0">
              <Badge tone={s.tone} className="max-w-full whitespace-normal">{s.label}</Badge>
              <p className="mt-2 text-sm font-semibold text-navy">{s.name}</p>
              {s.detail && <p className="mt-1 text-xs leading-relaxed text-muted">{s.detail}</p>}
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

function DraftEditor({ draft, backend, onDiscarded }: { draft: DemoCampaignDraft; backend: CampaignBackend; onDiscarded: () => void }) {
  const { toast } = useToast();
  const live = backend.mode === "live";
  const { segments, database } = backend.facts(draft);
  const statusLabel = live ? LIVE_DRAFT_STATUS_LABEL : DRAFT_STATUS_LABEL;
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [w, setW] = useState<Working>(() => pickWorking(draft));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const ids = { name: useId(), subject: useId(), email: useId(), follow: useId(), cta: useId() };
  const dirty = JSON.stringify(w) !== JSON.stringify(pickWorking(draft));
  const flags = useMemo(() => reviewFlags(w, { approvedOffer: draft.approvedOffer, ctaUrl: draft.ctaUrl, businessName: draft.clientName }), [w, draft.approvedOffer, draft.ctaUrl, draft.clientName]);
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
          <Badge tone="amber" className="self-start whitespace-normal" >{statusLabel}</Badge>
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
      </Card>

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
          <Item label="Status"><span className="font-bold tracking-wide text-[#8a4b00]">{statusLabel}</span></Item>
          <Item label="Target customer segment">
            {draft.targetSegment}
            {draft.targetSegmentSource === "nrr01" && <span className="block text-xs text-muted">From the NRR 01 analysis (NRR 02 didn&rsquo;t name one)</span>}
          </Item>
          <Item label="Campaign goal">{draft.campaignGoal}</Item>
          <Item label="Date created"><span className="inline-flex items-center gap-1.5"><CalendarDays className="size-3.5 text-muted" aria-hidden />{formatDateTime(draft.createdAt)}</span></Item>
          <Item label="Last saved">{formatDateTime(draft.updatedAt)}</Item>
          {draft.approvedOffer && <Item label="Approved offer">{draft.approvedOffer}</Item>}
          {draft.ctaUrl && <Item label="Booking page">{draft.ctaUrl}</Item>}
        </dl>
      </Section>

      {/* B. Subject lines */}
      <Section title="Subject lines" icon={<Type className="size-4" />} testId="section-subjects">
        <fieldset disabled={!editing} className="space-y-2">
          <legend className="sr-only">Choose a subject line</legend>
          {draft.subjectLines.map((s, i) => (
            <label key={i} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm", w.subject === s ? "border-brand/40 bg-ice/60" : "border-line", !editing && "cursor-default")}>
              <input type="radio" name={`subject-${draft.id}`} className="mt-0.5 accent-[var(--color-brand)]" checked={w.subject === s} onChange={() => setW((cur) => ({ ...cur, subject: s }))} />
              <span className="[overflow-wrap:anywhere]">{s}</span>
            </label>
          ))}
        </fieldset>
        <div className="mt-3">
          <label htmlFor={ids.subject} className="text-sm font-semibold text-navy">Chosen subject line</label>
          {editing ? (
            <Input id={ids.subject} className="mt-1.5" value={w.subject} maxLength={200} onChange={set("subject")} />
          ) : (
            <p id={ids.subject} className="mt-1 text-sm text-ink [overflow-wrap:anywhere]" data-testid="chosen-subject">{draft.subject || "None chosen"}</p>
          )}
        </div>
      </Section>

      {/* C, D */}
      <div className="grid gap-5 xl:grid-cols-2">
        <Section title="Main email" icon={<Mail className="size-4" />} testId="section-email">
          <EditableText id={ids.email} label="Main email" editing={editing} value={w.emailBody} onChange={set("emailBody")} rows={16} />
        </Section>
        <Section title="Follow-up email (optional)" icon={<MailPlus className="size-4" />} testId="section-followup">
          {!editing && !w.followUpEmail ? (
            <p className="text-sm text-muted">No follow-up email was suggested.</p>
          ) : (
            <EditableText id={ids.follow} label="Follow-up email" editing={editing} value={w.followUpEmail} onChange={set("followUpEmail")} rows={12} />
          )}
        </Section>
      </div>

      <PersonalisedPreview emailBody={w.emailBody} followUpEmail={w.followUpEmail} />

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
        <p className="text-xs text-muted">These flag things to review. They never change the text.</p>
        {flags.length === 0 ? (
          <p className="mt-2 text-sm text-teal-700" data-testid="review-flags-none">No issues found by the automatic checks. A person still needs to review the copy.</p>
        ) : (
          <ul className="mt-2 space-y-1.5" data-testid="review-flags">
            {flags.map((f, i) => (
              <li key={i} className="rounded-lg bg-[#fff6e5] px-3 py-2 text-sm text-[#6b3a00]"><strong>{f.part}:</strong> {f.message}</li>
            ))}
          </ul>
        )}
      </Section>

      <BrevoPreparation
        draft={draft}
        editing={editing}
        dirty={dirty}
        flagCount={flags.length}
        segments={segments}
        database={database}
        onBackToEditing={() => {
          setEditing(true);
          document.getElementById("draft-top")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }}
      />

      <BrevoDraftCreation draft={draft} editing={editing} dirty={dirty} segments={segments} database={database} />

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

function EditableText({ id, label, editing, value, onChange, rows }: { id: string; label: string; editing: boolean; value: string; onChange: (e: { target: { value: string } }) => void; rows: number }) {
  return editing ? (
    <Textarea id={id} aria-label={label} value={value} onChange={onChange} rows={rows} maxLength={10_000} className="font-[inherit] leading-relaxed" />
  ) : (
    <EmailText text={value} className="rounded-lg bg-canvas/70 p-3" />
  );
}

const PREVIEW_PEOPLE = [
  { id: "sarah", label: "Example name: Sarah", firstName: "Sarah" },
  { id: "none", label: "Customer with no first name", firstName: null },
] as const;

/** Display-only personalisation preview. The stored draft keeps the Brevo placeholder unchanged. */
function PersonalisedPreview({ emailBody, followUpEmail }: { emailBody: string; followUpEmail: string }) {
  const [who, setWho] = useState<(typeof PREVIEW_PEOPLE)[number]["id"]>("sarah");
  const person = PREVIEW_PEOPLE.find((p) => p.id === who)!;
  const hasToken = containsBrevoToken(emailBody) || containsBrevoToken(followUpEmail);
  return (
    <Section title="Personalised preview (example names)" icon={<UserRound className="size-4" />} testId="section-personalised-preview">
      <p className="text-sm text-muted">
        Brevo replaces <code className="rounded bg-canvas px-1 py-0.5 text-xs text-navy [overflow-wrap:anywhere]">{BREVO_FIRSTNAME_TOKEN}</code> with each
        contact&rsquo;s first name when a campaign is sent, or &ldquo;there&rdquo; if none is recorded. This preview uses example names only; the saved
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
              "rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors",
              who === p.id ? "border-brand bg-ice text-brand" : "border-line text-muted hover:bg-canvas",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {!hasToken && <p className="mt-3 text-sm text-[#8a4b00]">This draft doesn&rsquo;t use the first-name placeholder, so every contact would see the same greeting.</p>}
      <div className="mt-3 grid gap-3 xl:grid-cols-2">
        <div>
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">Main email · example preview</p>
          <EmailText mode="preview" text={previewPersonalisation(emailBody, person.firstName)} className="mt-1 rounded-lg border border-dashed border-line bg-canvas/60 p-3" testId="preview-email" />
        </div>
        {followUpEmail && (
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Follow-up · example preview</p>
            <EmailText mode="preview" text={previewPersonalisation(followUpEmail, person.firstName)} className="mt-1 rounded-lg border border-dashed border-line bg-canvas/60 p-3" testId="preview-followup" />
          </div>
        )}
      </div>
    </Section>
  );
}
