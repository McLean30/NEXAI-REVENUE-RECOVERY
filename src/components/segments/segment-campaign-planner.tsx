"use client";

import Link from "next/link";
import { useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Layers, Loader2, Megaphone, Save, Target, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { postJson } from "@/components/contacts/live-analysis-panel";
import { containsContactDetails } from "@/lib/integrations/contact-details";
import { BRAND_TONE_MAX, RECOMMENDED_BRAND_TONE } from "@/lib/campaigns/writing-style";
import { matchRecommendation, OPPORTUNITIES, strategyForSegment } from "@/lib/segmentation/engine";
import type { SavedSegment } from "@/lib/data/segments";
import type { LiveCampaignResponse } from "@/lib/integrations/live-handlers";
import type { Nrr02Campaign } from "@/lib/integrations/nrr02-response";
import { saveSegmentCampaignAction } from "@/lib/actions/segment-campaigns";
import { BucketCounts } from "./segment-counts";

/** At most this many drafts per run: NRR 02 is rate-limited and each draft needs a careful review. */
export const MAX_DRAFTS_PER_RUN = 3;

export interface PlannerAnalysis { id: string; recommendedSegment: string; reasoning: string; strategy: string; campaignGoal: string }

type Draft =
  | { segmentId: string; state: "waiting" }
  | { segmentId: string; state: "generating" }
  | { segmentId: string; state: "error"; message: string }
  | { segmentId: string; state: "review"; campaign: Nrr02Campaign; strategy: string; name: string; saving?: boolean }
  | { segmentId: string; state: "saved"; campaignId: string; name: string }
  | { segmentId: string; state: "discarded" };

/**
 * Phase 6: one database, several campaigns. NRR 01's recommendation is linked
 * to a real segment; the owner picks segments, NRR 02 writes one draft per
 * segment, and nothing is saved until the owner reviews and saves each draft.
 */
export function SegmentCampaignPlanner({ clientId, analysis, segments, labels, limitations, preselected, canEdit }: {
  clientId: string; analysis: PlannerAnalysis | null; segments: SavedSegment[]; labels: Record<string, string>;
  limitations: string[]; preselected: string[]; canEdit: boolean;
}) {
  const ids = { tone: useId() };
  const refs = useMemo(() => segments.map((s) => ({ ...s, valueLabels: (s.rule?.values ?? []).map((k) => labels[k] ?? k) })), [segments, labels]);
  const recommended = analysis ? matchRecommendation(refs, analysis.recommendedSegment) : null;
  const campaignable = (s: SavedSegment) => s.counts.total > 0 && s.opportunity?.key !== "data_cleanup";
  const [selected, setSelected] = useState<string[]>(() => {
    const pre = preselected.filter((id) => segments.some((s) => s.id === id && campaignable(s)));
    return (pre.length ? pre : recommended && campaignable(recommended) ? [recommended.id] : []).slice(0, MAX_DRAFTS_PER_RUN);
  });
  const defaultStrategy = (s: SavedSegment) => s.id === recommended?.id && analysis
    ? analysis.strategy.slice(0, 3000)
    : strategyForSegment({ name: s.name, ruleText: s.ruleText, opportunity: s.opportunity?.key ?? "check_in", goal: analysis?.campaignGoal });
  const [strategies, setStrategies] = useState<Record<string, string>>({});
  const [tone, setTone] = useState(RECOMMENDED_BRAND_TONE);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const running = useRef(false);
  const busy = drafts.some((d) => d.state === "generating" || d.state === "waiting");
  const strategyOf = (s: SavedSegment) => strategies[s.id] ?? defaultStrategy(s);
  const chosen = segments.filter((s) => selected.includes(s.id));
  const problem = [tone, ...chosen.map(strategyOf)].some(containsContactDetails) ? "Remove email addresses and telephone numbers from the tone and strategies." : "";

  const toggle = (id: string) => setSelected((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= MAX_DRAFTS_PER_RUN ? cur : [...cur, id]);
  const update = (segmentId: string, d: Draft) => setDrafts((cur) => cur.map((x) => (x.segmentId === segmentId ? d : x)));

  async function generate() {
    if (!analysis || running.current || chosen.length === 0 || problem) return;
    running.current = true;
    const queue = chosen.map((s) => ({ s, strategy: strategyOf(s).trim() }));
    setDrafts(queue.map(({ s }) => ({ segmentId: s.id, state: "waiting" })));
    // One at a time: each run is a separate, explicit NRR 02 call.
    for (const { s, strategy } of queue) {
      update(s.id, { segmentId: s.id, state: "generating" });
      const r = await postJson<LiveCampaignResponse>("/api/nrr02/campaign", {
        client_id: clientId, analysis_id: analysis.id, brand_tone: tone.trim(), segment_id: s.id, campaign_strategy: strategy, preview: true,
      });
      update(s.id, r.ok
        ? { segmentId: s.id, state: "review", campaign: r.data.campaign, strategy: r.data.campaign_strategy, name: r.data.campaign.campaign_name.slice(0, 200) }
        : { segmentId: s.id, state: "error", message: r.error.message });
    }
    running.current = false;
  }

  return (
    <Card id="segment-campaigns" className="scroll-mt-24" data-testid="segment-campaign-planner">
      <CardHeader
        title="Campaigns by segment"
        description="One database, several campaigns: each draft is written for one segment and stays linked to it"
        icon={<Layers className="size-[18px]" />}
        action={<Badge tone="amber">Drafts only</Badge>}
      />
      <CardBody className="space-y-6">
        <RecommendationBlock analysis={analysis} recommended={recommended} limitations={limitations} hasSegments={segments.length > 0} clientId={clientId} />

        {segments.length === 0 ? (
          <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">
            No segments are saved for this client yet. <Link className="font-semibold text-brand hover:underline" href={`/customer-databases/segments?client=${clientId}`}>Save segments</Link> from the suggested groups first.
          </p>
        ) : !analysis ? (
          <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">Run the analysis above first: NRR 02 uses its saved campaign goal.</p>
        ) : !canEdit ? (
          <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">Your role is read-only, so you can view segments but not create campaigns.</p>
        ) : (
          <>
            <fieldset disabled={busy}>
              <legend className="text-sm font-semibold text-navy">1. Choose segments <span className="font-normal text-muted">(up to {MAX_DRAFTS_PER_RUN} per run)</span></legend>
              <ul className="mt-3 grid gap-3 md:grid-cols-2">
                {segments.map((s) => {
                  const on = selected.includes(s.id);
                  const ok = campaignable(s);
                  return (
                    <li key={s.id} className={cn("rounded-2xl border p-4", on ? "border-brand bg-ice/40" : "border-line", !ok && "opacity-70")}>
                      <label className="flex cursor-pointer items-start gap-3">
                        <input type="checkbox" className="mt-1 size-5" checked={on} disabled={!ok || (!on && selected.length >= MAX_DRAFTS_PER_RUN)} onChange={() => toggle(s.id)} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2 font-semibold text-navy">
                            {s.name}
                            {s.id === recommended?.id && <Badge tone="violet">NRR 01 recommended</Badge>}
                            {s.campaigns.length > 0 && <Badge tone="blue">{s.campaigns.length} existing</Badge>}
                          </span>
                          <span className="mt-1 block text-xs text-muted">{s.opportunity?.label ?? s.ruleText}</span>
                        </span>
                      </label>
                      <BucketCounts counts={s.counts} compact className="mt-3" />
                      {!ok && <p className="mt-2 text-xs text-[#8a4b00]">Not offered for campaigns: {s.counts.total === 0 ? "no members" : OPPORTUNITIES.data_cleanup.label.toLowerCase()}.</p>}
                      {ok && s.counts.eligible === 0 && <p className="mt-2 text-xs text-[#8a4b00]">No member is verified eligible yet: you can draft this campaign, but nobody can be included in a send until eligibility is reviewed.</p>}
                      {s.changedSince > 0 && <p className="mt-1 text-xs text-[#8a4b00]">Records changed since this segment was calculated. Recalculate it on the Segments page first.</p>}
                    </li>
                  );
                })}
              </ul>
            </fieldset>

            {chosen.length > 0 && (
              <div className="space-y-4">
                <p className="text-sm font-semibold text-navy">2. Review each segment&rsquo;s strategy <span className="font-normal text-muted">(sent to NRR 02; no names, emails or counts)</span></p>
                {chosen.map((s) => (
                  <Field key={s.id} id={`strategy-${s.id}`} label={`Strategy for ${s.name}`} hint={`${strategyOf(s).length}/3000 characters`}>
                    <Textarea id={`strategy-${s.id}`} rows={4} maxLength={3000} value={strategyOf(s)} disabled={busy}
                      onChange={(e) => setStrategies((x) => ({ ...x, [s.id]: e.target.value }))} />
                  </Field>
                ))}
                <Field id={ids.tone} label="3. Brand tone and writing style" required hint={`${tone.length}/${BRAND_TONE_MAX} characters`} error={problem || undefined}>
                  <Textarea id={ids.tone} rows={4} maxLength={BRAND_TONE_MAX} value={tone} disabled={busy} onChange={(e) => setTone(e.target.value)} />
                </Field>
                <Button onClick={generate} loading={busy} disabled={busy || !tone.trim() || !!problem || chosen.some((s) => !strategyOf(s).trim())} icon={<Megaphone className="size-4" aria-hidden />}>
                  {busy ? "Writing drafts…" : `Write ${chosen.length} draft${chosen.length > 1 ? "s" : ""} for review`}
                </Button>
                <p className="text-xs text-muted">Each draft is one NRR 02 run (10–40 seconds). Drafts are shown here first and are only saved when you choose Save. Nothing is sent to customers.</p>
              </div>
            )}

            {drafts.length > 0 && (
              <div className="space-y-4" aria-live="polite">
                <p className="text-sm font-semibold text-navy">4. Review and save</p>
                {drafts.map((d) => (
                  <DraftReview key={d.segmentId} draft={d} segment={segments.find((s) => s.id === d.segmentId)!} clientId={clientId} analysisId={analysis.id} tone={tone.trim()} onChange={(x) => update(d.segmentId, x)} />
                ))}
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function RecommendationBlock({ analysis, recommended, limitations, hasSegments, clientId }: {
  analysis: PlannerAnalysis | null; recommended: SavedSegment | null; limitations: string[]; hasSegments: boolean; clientId: string;
}) {
  return (
    <section className="space-y-3 rounded-xl border border-line bg-canvas p-4" aria-labelledby="rec-title" data-testid="nrr01-recommended-segment">
      <h3 id="rec-title" className="flex items-center gap-2 font-semibold text-navy"><Target className="size-4 text-brand" aria-hidden /> NRR 01 recommended segment</h3>
      {!analysis ? (
        <p className="text-sm text-muted">No analysis saved yet.</p>
      ) : (
        <>
          <p className="text-sm text-navy">&ldquo;{analysis.recommendedSegment}&rdquo;</p>
          {recommended ? (
            <>
              <p className="text-sm text-muted">Matches your segment <Link href={`/customer-databases/segments/${recommended.id}`} className="font-semibold text-brand hover:underline">{recommended.name}</Link>. Actual figures:</p>
              <BucketCounts counts={recommended.counts} compact />
            </>
          ) : (
            <p className="text-sm text-[#8a4b00]">
              This doesn&rsquo;t match a saved segment{hasSegments ? "" : " (none saved yet)"}, so its size isn&rsquo;t claimed.{" "}
              <Link href={`/customer-databases/segments?client=${clientId}`} className="font-semibold text-brand hover:underline">Save a matching segment</Link> or choose segments below.
            </p>
          )}
          <dl className="grid gap-2 text-sm">
            <div><dt className="font-semibold text-navy">Reason</dt><dd className="text-muted">{analysis.reasoning}</dd></div>
            <div><dt className="font-semibold text-navy">Strategy</dt><dd className="text-muted">{analysis.strategy}</dd></div>
          </dl>
        </>
      )}
      {limitations.length > 0 && (
        <div>
          <p className="flex items-center gap-1.5 text-sm font-semibold text-[#8a4b00]"><AlertTriangle className="size-4" aria-hidden /> Missing information</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-[#6b3a00]">{limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
      )}
    </section>
  );
}

function DraftReview({ draft, segment, clientId, analysisId, tone, onChange }: {
  draft: Draft; segment: SavedSegment; clientId: string; analysisId: string; tone: string; onChange: (d: Draft) => void;
}) {
  const { toast } = useToast();
  const id = useId();
  const head = <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-navy">Segment: {segment.name}</p>;
  if (draft.state === "waiting" || draft.state === "generating") {
    return (
      <div className="rounded-2xl border border-line p-4">{head}
        <p className="mt-2 flex items-center gap-2 text-sm text-muted">{draft.state === "generating" ? <><Loader2 className="size-4 animate-spin" aria-hidden /> NRR 02 is writing this draft…</> : "Waiting…"}</p>
      </div>
    );
  }
  if (draft.state === "error") return <div role="alert" className="rounded-2xl border border-[#f6cbc7] bg-[#fdeeee] p-4">{head}<p className="mt-1 text-sm text-[#7f1d16]">Not written: {draft.message}</p></div>;
  if (draft.state === "discarded") return <div className="rounded-2xl border border-line p-4 text-sm text-muted">{head}Discarded. Nothing was saved.</div>;
  if (draft.state === "saved") {
    return (
      <div className="rounded-2xl border border-teal/40 bg-teal-50 p-4" data-testid="planner-saved">
        {head}
        <p className="mt-1 flex items-center gap-2 text-sm text-teal-700"><CheckCircle2 className="size-4" aria-hidden /> Saved as &ldquo;{draft.name}&rdquo;, linked to this segment.</p>
        <ButtonLink href={`/campaign-studio?draft=${draft.campaignId}`} variant="secondary" size="sm" className="mt-2" icon={<ArrowRight className="size-4" aria-hidden />}>Open in Campaign Studio</ButtonLink>
      </div>
    );
  }
  return <ReviewCard draft={draft} head={head} segment={segment} clientId={clientId} analysisId={analysisId} tone={tone} onChange={onChange} toast={toast} id={id} />;
}

type ReviewDraft = Extract<Draft, { state: "review" }>;

function ReviewCard({ draft, head, segment, clientId, analysisId, tone, onChange, toast, id }: {
  draft: ReviewDraft; head: React.ReactNode; segment: SavedSegment; clientId: string; analysisId: string; tone: string;
  onChange: (d: Draft) => void; toast: ReturnType<typeof useToast>["toast"]; id: string;
}) {
  const c = draft.campaign;
  async function save() {
    onChange({ ...draft, saving: true });
    const r = await saveSegmentCampaignAction({
      clientId, analysisId, segmentId: segment.id, brandTone: tone, strategy: draft.strategy,
      campaign: { campaign_name: draft.name.trim() || c.campaign_name, subject_lines: c.subject_lines.slice(0, 10), email_body: c.email_body, follow_up_email: c.follow_up_email, call_to_action: c.call_to_action, warnings: c.warnings.slice(0, 20) },
    });
    if (!r.ok) {
      onChange({ ...draft, saving: false });
      return toast({ tone: "error", title: "Draft not saved", description: r.message });
    }
    onChange({ segmentId: draft.segmentId, state: "saved", campaignId: r.data.id, name: draft.name });
  }
  return (
    <article className="space-y-3 rounded-2xl border border-brand/40 p-4" data-testid="planner-draft">
      {head}
      <Badge tone="amber">Not saved yet: review it, then save or discard</Badge>
      <Field id={`${id}-n`} label="Campaign name"><Input id={`${id}-n`} value={draft.name} maxLength={200} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></Field>
      <div>
        <p className="text-sm font-semibold text-navy">Subject lines</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm text-navy">{c.subject_lines.map((l, i) => <li key={i}>{l}</li>)}</ol>
      </div>
      <div>
        <p className="text-sm font-semibold text-navy">Main email</p>
        <div className="mt-1 max-h-72 overflow-auto rounded-xl bg-canvas p-3 text-sm whitespace-pre-wrap text-navy">{c.email_body}</div>
      </div>
      {c.follow_up_email && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-navy">Follow-up email</summary>
          <div className="mt-1 max-h-60 overflow-auto rounded-xl bg-canvas p-3 text-sm whitespace-pre-wrap text-navy">{c.follow_up_email}</div>
        </details>
      )}
      <p className="text-sm"><strong className="text-navy">Call to action:</strong> <span className="text-muted">{c.call_to_action || "None"}</span></p>
      {c.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 rounded-xl bg-[#fff6e5] py-2 pr-3 pl-7 text-xs text-[#6b3a00]">{c.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
      )}
      <p className="text-xs text-muted">After saving, edit the copy and check the review warnings in Campaign Studio.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={save} loading={draft.saving} icon={<Save className="size-4" aria-hidden />}>Save draft</Button>
        <Button variant="ghost" disabled={draft.saving} onClick={() => onChange({ segmentId: draft.segmentId, state: "discarded" })} icon={<Trash2 className="size-4" aria-hidden />}>Discard</Button>
      </div>
    </article>
  );
}
