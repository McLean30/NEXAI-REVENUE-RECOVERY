"use client";

import type { ReactNode } from "react";
import {
  AlertTriangle, ArrowRight, BadgeCheck, Bot, ChevronDown, ClipboardCheck, Database, FileText, Info, Lightbulb, ListChecks, Mail, MailPlus,
  MousePointerClick, ShieldAlert, Sparkles, Target, TrendingUp, Type, Upload, Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { buildAnalysisView, type AnalysisFacts, type Notice, type SegmentFact } from "@/lib/campaigns/analysis-view";
import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";
import { cn } from "@/lib/utils";

export interface AnalysisMeta {
  completed_at: string;
  duration_ms: number;
  segments_sent: number;
  contacts_summarised: number;
}

const prose = "text-sm leading-relaxed whitespace-pre-line text-ink [overflow-wrap:anywhere]";
const n = (v: number) => v.toLocaleString("en-GB");

/** "AI" and "Database" labels, so facts and recommendations are never confused. */
export function SourceTag({ source }: { source: "ai" | "database" }) {
  return source === "ai" ? (
    <Badge tone="violet" dot={false} className="shrink-0"><Bot className="size-3" aria-hidden />AI-generated</Badge>
  ) : (
    <Badge tone="teal" dot={false} className="shrink-0"><Database className="size-3" aria-hidden />From your database</Badge>
  );
}

function Panel({ title, icon, source, children, className, testId }: {
  title: string; icon: ReactNode; source?: "ai" | "database"; children: ReactNode; className?: string; testId?: string;
}) {
  return (
    <section className={cn("min-w-0 rounded-xl border border-line bg-surface p-4 sm:p-5", className)} data-testid={testId}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-bold text-navy">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-ice text-brand" aria-hidden>{icon}</span>
          {title}
        </h4>
        {source && <SourceTag source={source} />}
      </div>
      {children}
    </section>
  );
}

function Fact({ label, value, note, tone = "navy", testId }: { label: string; value: string; note?: string; tone?: "navy" | "teal" | "amber"; testId?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface p-3.5" data-testid={testId}>
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className={cn("mt-1 text-xl font-bold tabular-nums", tone === "teal" ? "text-teal-700" : tone === "amber" ? "text-[#8a4b00]" : "text-navy")}>{value}</p>
      {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
    </div>
  );
}

function Points({ items, empty }: { items: string[]; empty: string }) {
  if (!items.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-2">
      {items.map((p, i) => (
        <li key={i} className="flex gap-2.5 text-sm leading-relaxed text-ink">
          <span className="mt-2 size-1.5 shrink-0 rounded-full bg-brand" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">{p}</span>
        </li>
      ))}
    </ul>
  );
}

function segmentLine(s: SegmentFact) {
  return `${n(s.customers)} customer${s.customers === 1 ? "" : "s"} · ${n(s.eligible)} verified eligible`;
}

export function AnalysisResults({
  analysis: a, meta, totalContacts, verifiedEligible, live = false, facts, clientId,
}: {
  analysis: Nrr01Analysis; meta: AnalysisMeta; totalContacts: number; verifiedEligible: number; live?: boolean;
  /** Aggregate figures for this analysis. Without them, segment counts are simply not shown. */
  facts?: Partial<Pick<AnalysisFacts, "segments" | "segmentsAsOf" | "purchaseDateKnown" | "approvedOffer">>;
  clientId?: string;
}) {
  const f: AnalysisFacts = {
    totalContacts, eligibleContacts: verifiedEligible, purchaseDateKnown: facts?.purchaseDateKnown ?? null,
    segments: facts?.segments ?? [], segmentsAsOf: facts?.segmentsAsOf ?? "analysis", approvedOffer: facts?.approvedOffer ?? null,
  };
  const view = buildAnalysisView(a, f);
  const asOf = f.segmentsAsOf === "current" ? "Today's figures" : "Figures at the time of this analysis";
  const contactsWord = live ? "contacts" : "fictional contacts";
  const q = clientId ? `?client=${encodeURIComponent(clientId)}` : "";

  return (
    <div className="space-y-4" data-testid="analysis-results">
      <div className="flex flex-col gap-1.5 rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00]">
        <p className="flex items-center gap-2 font-bold"><Sparkles className="size-4 shrink-0" aria-hidden />AI recommendations — human review required</p>
        <p className="flex gap-2 text-sm">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong>Nothing is sent from here.</strong> The AI only suggests; it can&rsquo;t send, approve or change anyone&rsquo;s eligibility. A friendly
            re-engagement email is still direct marketing, so only verified-eligible, unsuppressed contacts may ever receive it.
          </span>
        </p>
      </div>

      {/* 1. Executive summary */}
      <section className="rounded-xl border border-brand/30 bg-ice/40 p-4 sm:p-5" data-testid="result-summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-bold tracking-wide text-muted uppercase">Summary</h4>
          <SourceTag source="ai" />
        </div>
        <p className="mt-2 flex items-start gap-2 text-lg font-bold text-navy [overflow-wrap:anywhere]" data-testid="result-segment">
          <Target className="mt-1 size-5 shrink-0 text-brand" aria-hidden />
          <span><span className="sr-only">Recommended segment: </span>{view.segment}</span>
        </p>
        {view.summary && <p className="mt-2 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]" data-testid="result-summary-text">{view.summary}</p>}
      </section>

      {/* 2. Database facts */}
      <section aria-labelledby="facts-title" data-testid="result-facts">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h4 id="facts-title" className="flex items-center gap-2 text-sm font-bold text-navy"><Database className="size-4 text-teal-700" aria-hidden />Your database</h4>
          <SourceTag source="database" />
        </div>
        <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
          <Fact label="Total contacts" value={n(totalContacts)} note={live ? "Stored for this client" : "Fictional demo data"} testId="fact-total" />
          <Fact label="Eligible for marketing" value={n(verifiedEligible)} tone={verifiedEligible ? "teal" : "amber"} note="Verified and not suppressed" testId="fact-eligible" />
          <div className="min-w-0 rounded-xl border border-line bg-surface p-3.5 min-[420px]:col-span-2 lg:col-span-1" data-testid="fact-segment">
            <p className="text-xs font-semibold text-muted">Recommended segment in your database</p>
            {view.match.kind === "one" ? (
              <>
                <p className="mt-1 text-xl font-bold text-navy tabular-nums">{n(view.match.segment.customers)}</p>
                <p className="text-xs text-muted">{view.match.segment.name} · {n(view.match.segment.eligible)} verified eligible</p>
              </>
            ) : view.match.kind === "several" ? (
              <>
                <p className="mt-1 text-sm font-semibold text-navy">Could be one of {view.match.segments.length} segments</p>
                <ul className="mt-1 space-y-0.5 text-xs text-muted">
                  {view.match.segments.map((s) => <li key={s.name} className="[overflow-wrap:anywhere]">{s.name}: {segmentLine(s)}</li>)}
                </ul>
              </>
            ) : (
              <>
                <p className="mt-1 text-sm font-semibold text-navy">Not matched</p>
                <p className="text-xs text-muted">{f.segments.length ? "No count is shown, rather than guessing one." : "Segment figures aren't available for this analysis."}</p>
              </>
            )}
          </div>
        </div>
        {f.segments.length > 0 && <p className="mt-2 text-xs text-muted">{asOf}. Groups under 5 customers are merged or left out to protect privacy.</p>}
      </section>

      {/* 3. Why + strategy */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Why this segment" icon={<Lightbulb className="size-4" />} source="ai" testId="result-reasoning">
          <Points items={view.why} empty="The AI gave no reasoning." />
        </Panel>
        <Panel title="Suggested campaign strategy" icon={<FileText className="size-4" />} source="ai" testId="result-strategy">
          <Points items={view.strategy} empty="The AI gave no strategy." />
        </Panel>
      </div>

      {/* 4. Opportunities (facts) */}
      {view.opportunities.length > 0 && (
        <Panel title="Key opportunities" icon={<TrendingUp className="size-4" />} source="database" testId="result-opportunities">
          <p className="mb-2 text-xs text-muted">Your largest segments with verified-eligible customers. Counts only; no revenue estimate is made.</p>
          <ul className="grid gap-2 sm:grid-cols-3">
            {view.opportunities.map((s) => (
              <li key={s.name} className="min-w-0 rounded-lg bg-canvas/70 p-3">
                <p className="text-sm font-semibold text-navy [overflow-wrap:anywhere]">{s.name}</p>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted"><Users className="size-3.5" aria-hidden />{segmentLine(s)}</p>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {/* 5. Missing information and risks */}
      <Panel title="Missing information and risks" icon={<AlertTriangle className="size-4" />} className="border-[#fbdca4]" testId="result-warnings">
        <ul className="space-y-2">
          {view.notices.map((x, i) => <NoticeRow key={i} notice={x} />)}
        </ul>
      </Panel>

      {/* 6. Next action */}
      <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5" data-testid="result-next">
        <div className="min-w-0">
          <p className="text-xs font-bold tracking-wide text-muted uppercase">Next step</p>
          <p className="mt-1 font-bold text-navy">{view.next.title}</p>
          <p className="text-sm text-muted">{view.next.detail}</p>
        </div>
        {view.next.kind === "review_eligibility" ? (
          <ButtonLink href={`/customer-databases/review${q}`} variant="secondary" icon={<ClipboardCheck className="size-4" aria-hidden />} className="shrink-0">Marketing eligibility</ButtonLink>
        ) : view.next.kind === "import" ? (
          <ButtonLink href={`/customer-databases/import${q}`} variant="secondary" icon={<Upload className="size-4" aria-hidden />} className="shrink-0">Upload database</ButtonLink>
        ) : (
          <ButtonLink href="#create-draft-title" variant="secondary" icon={<ArrowRight className="size-4" aria-hidden />} className="shrink-0">Go to campaign draft</ButtonLink>
        )}
      </section>

      {/* 7. Details */}
      <Expandable title="Detailed reasoning" icon={<ListChecks className="size-4" />} hint={view.hasMore ? "The full text from the AI" : "The AI's full text"} testId="result-details">
        <h5 className="text-xs font-bold tracking-wide text-muted uppercase">Reasoning</h5>
        <p className={cn(prose, "mt-1")}>{a.reasoning}</p>
        <h5 className="mt-4 text-xs font-bold tracking-wide text-muted uppercase">Campaign strategy</h5>
        <p className={cn(prose, "mt-1")}>{a.campaign_strategy}</p>
      </Expandable>

      <Expandable title="First draft ideas from the analysis" icon={<Mail className="size-4" />} hint="Subject lines, email and call to action. Create a campaign draft to edit them." testId="result-draft-ideas">
        <div className="space-y-4">
          <div data-testid="result-subjects">
            <h5 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-muted uppercase"><Type className="size-3.5" aria-hidden />Subject lines</h5>
            <ol className="mt-1.5 space-y-1.5">
              {a.subject_lines.map((s, i) => (
                <li key={i} className="flex gap-3 rounded-lg bg-canvas/70 px-3 py-2 text-sm text-ink">
                  <span className="font-bold text-brand tabular-nums">{i + 1}</span><span className="[overflow-wrap:anywhere]">{s}</span>
                </li>
              ))}
            </ol>
          </div>
          <div data-testid="result-email">
            <h5 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-muted uppercase"><Mail className="size-3.5" aria-hidden />Suggested email</h5>
            <div className={cn(prose, "mt-1.5 rounded-lg bg-canvas/70 p-3")}>{a.email_draft}</div>
          </div>
          <div data-testid="result-followup">
            <h5 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-muted uppercase"><MailPlus className="size-3.5" aria-hidden />Optional follow-up</h5>
            {a.follow_up_draft ? <div className={cn(prose, "mt-1.5 rounded-lg bg-canvas/70 p-3")}>{a.follow_up_draft}</div> : <p className="mt-1 text-sm text-muted">No follow-up suggested.</p>}
          </div>
          <div data-testid="result-cta">
            <h5 className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-muted uppercase"><MousePointerClick className="size-3.5" aria-hidden />Call to action</h5>
            <p className={cn(prose, "mt-1 font-semibold text-navy")}>{a.call_to_action}</p>
          </div>
        </div>
      </Expandable>

      <p className="text-xs text-muted">
        Generated {new Date(meta.completed_at).toLocaleString("en-GB")} in {Math.round(meta.duration_ms / 1000)}s from {meta.segments_sent} aggregate segments
        ({n(meta.contacts_summarised)} {contactsWord}) · test mode. {live ? "Saved in the database." : "The latest analysis is kept in this browser only."}
      </p>
    </div>
  );
}

function NoticeRow({ notice }: { notice: Notice }) {
  const Icon = notice.tone === "risk" ? AlertTriangle : notice.source === "database" ? Info : BadgeCheck;
  return (
    <li className="flex flex-col gap-1.5 rounded-lg bg-canvas/60 px-3 py-2.5 sm:flex-row sm:items-start sm:gap-3">
      <span className="flex min-w-0 flex-1 gap-2 text-sm text-ink">
        <Icon className={cn("mt-0.5 size-4 shrink-0", notice.tone === "risk" ? "text-[#e69100]" : "text-brand")} aria-hidden />
        <span className="[overflow-wrap:anywhere]">{notice.text}</span>
      </span>
      <span className="pl-6 sm:pl-0"><SourceTag source={notice.source} /></span>
    </li>
  );
}

function Expandable({ title, icon, hint, children, testId }: { title: string; icon: ReactNode; hint: string; children: ReactNode; testId?: string }) {
  return (
    <details className="group rounded-xl border border-line bg-surface" data-testid={testId}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-ice text-brand" aria-hidden>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-navy">{title}</span>
          <span className="block text-xs text-muted">{hint}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="border-t border-line px-4 py-4 sm:px-5">{children}</div>
    </details>
  );
}
