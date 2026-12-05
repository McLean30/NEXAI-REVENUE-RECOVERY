"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { AlertTriangle, Bot, PenLine, RotateCcw, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form-controls";
import { LoadingNotice } from "@/components/contacts/demo/nrr01-analysis-panel";
import { AnalysisResults, type AnalysisMeta } from "@/components/contacts/analysis-results";
import { segmentFactsFromPayload, type SegmentFact } from "@/lib/campaigns/analysis-view";
import { containsContactDetails } from "@/lib/integrations/contact-details";
import { BRAND_TONE_MAX, RECOMMENDED_BRAND_TONE } from "@/lib/campaigns/writing-style";
import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";
import type { LiveAnalyseResponse, LiveCampaignResponse } from "@/lib/integrations/live-handlers";

/** Slightly longer than the server's limit so the server's own timeout message wins. */
const CLIENT_TIMEOUT_MS = 65_000;

export interface ShownAnalysis {
  id: string;
  analysis: Nrr01Analysis;
  meta: AnalysisMeta;
  targetCustomer: string;
  campaignGoal: string;
  approvedOffer: string | null;
  /** Aggregate segment figures for this analysis (absent → segment counts aren't shown). */
  segments?: SegmentFact[];
  segmentsAsOf?: "analysis" | "current";
  purchaseDateKnown?: number | null;
}

interface Failure { ok: false; code: string; message: string; retry_after_seconds?: number; missing_fields?: string[] }

const STATUS_FALLBACK: Record<number, { code: string; message: string }> = {
  401: { code: "unauthenticated", message: "Your session has ended. Please sign in again." },
  403: { code: "forbidden", message: "Your role can't run analyses for this client." },
  429: { code: "too_many_requests", message: "Too many requests. Please wait before trying again." },
  504: { code: "timeout", message: "The AI took too long and was stopped. Please try again." },
};

export async function postJson<T extends { ok: true }>(url: string, body: unknown): Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string; missing?: string[] } }> {
  try {
    const res = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS), cache: "no-store",
    });
    let data: T | Failure | null = null;
    try {
      data = (await res.json()) as T | Failure;
    } catch {
      data = null;
    }
    if (data && data.ok && res.ok) return { ok: true, data: data as T };
    if (data && !data.ok) {
      const f = data as Failure;
      const wait = f.retry_after_seconds ? ` (about ${Math.max(1, Math.ceil(f.retry_after_seconds / 60))} min)` : "";
      return { ok: false, error: { code: f.code, message: `${f.message}${wait}`, missing: f.missing_fields } };
    }
    return { ok: false, error: STATUS_FALLBACK[res.status] ?? { code: "unavailable", message: "The request couldn't be completed. Please try again." } };
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return {
      ok: false,
      error: name === "TimeoutError" || name === "AbortError"
        ? STATUS_FALLBACK[504]
        : { code: "unavailable", message: "Network problem: the dashboard couldn't reach the server. Check your connection and try again." },
    };
  }
}

type Phase = { kind: "idle" } | { kind: "loading"; startedAt: number } | { kind: "error"; code: string; message: string; missing?: string[] };

/**
 * NRR 01 on a real client database. The server builds an aggregate summary
 * (no names, emails or individual records), calls NRR 01 and saves the
 * result before returning it. Nothing is sent to customers.
 */
export function LiveAnalysisPanel({ clientId, clientName, totalContacts, verifiedEligible, latest, canEdit, savedUnreadable = false }: {
  clientId: string; clientName: string; totalContacts: number; verifiedEligible: number; latest: ShownAnalysis | null; canEdit: boolean;
  /** A saved analysis exists but its stored result isn't in the expected shape. */
  savedUnreadable?: boolean;
}) {
  const [shown, setShown] = useState<ShownAnalysis | null>(latest);
  const [targetCustomer, setTargetCustomer] = useState(latest?.targetCustomer ?? "");
  const [campaignGoal, setCampaignGoal] = useState(latest?.campaignGoal ?? "");
  const [offer, setOffer] = useState(latest?.approvedOffer ?? "");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const inFlight = useRef(false);
  const ids = { target: useId(), goal: useId(), offer: useId() };
  const loading = phase.kind === "loading";
  const contactProblem = [targetCustomer, campaignGoal, offer].some((t) => containsContactDetails(t))
    ? "Remove email addresses and telephone numbers. Only describe the customers and goal." : "";
  const noContacts = totalContacts === 0;
  const canRun = canEdit && !noContacts && !loading && targetCustomer.trim() && campaignGoal.trim() && !contactProblem;

  async function analyse() {
    if (inFlight.current || !canRun) return;
    inFlight.current = true;
    setPhase({ kind: "loading", startedAt: Date.now() });
    const r = await postJson<LiveAnalyseResponse>("/api/nrr01/analyse", {
      client_id: clientId, target_customer: targetCustomer.trim(), campaign_goal: campaignGoal.trim(), approved_offer: offer.trim() || null,
    });
    inFlight.current = false;
    if (!r.ok) {
      setPhase({ kind: "error", ...r.error });
      return;
    }
    setShown({
      id: r.data.analysis_id, analysis: r.data.analysis, meta: r.data.meta,
      targetCustomer: targetCustomer.trim(), campaignGoal: campaignGoal.trim(), approvedOffer: offer.trim() || null,
      segments: segmentFactsFromPayload(r.data.meta.customer_segments), segmentsAsOf: "analysis",
      purchaseDateKnown: typeof r.data.meta.purchase_date_known_contacts === "number" ? r.data.meta.purchase_date_known_contacts : null,
    });
    setPhase({ kind: "idle" });
  }

  return (
    <Card id="analysis" className="scroll-mt-24" data-testid="live-analysis">
      <CardHeader
        title="Analyse Customer Database"
        description={`NRR 01 – AI Customer & Campaign Analyser · ${clientName}`}
        icon={<Bot className="size-[18px]" />}
        action={<Badge tone="amber">Recommendations only</Badge>}
      />
      <CardBody className="space-y-5">
        <p className="text-sm text-muted">
          Sends <strong className="text-navy">only an aggregate summary</strong> of this client&rsquo;s database (segment counts and recency, no names,
          emails or individual records) to NRR 01 from the server. The result is saved for this client. Nothing is sent to customers.
        </p>
        {noContacts ? (
          <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted" data-testid="analysis-no-contacts">
            This client has no contacts yet. Import a customer list first, then analyse it here.
          </p>
        ) : !canEdit ? (
          <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted">Your role is read-only, so you can view saved analyses but not run new ones.</p>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <Field id={ids.target} label="Target customer" required hint="Who this campaign is for, e.g. homeowners whose boiler service is overdue.">
                <Input id={ids.target} value={targetCustomer} maxLength={500} onChange={(e) => setTargetCustomer(e.target.value)} disabled={loading} autoComplete="off" />
              </Field>
              <Field id={ids.goal} label="Campaign goal" required hint="What the business wants, e.g. book annual services before winter.">
                <Input id={ids.goal} value={campaignGoal} maxLength={500} onChange={(e) => setCampaignGoal(e.target.value)} disabled={loading} autoComplete="off" />
              </Field>
            </div>
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
              <Field id={ids.offer} label="Approved offer" hint="Only an offer the business has already approved. Max 200 characters." error={contactProblem || undefined}>
                <Input id={ids.offer} value={offer} maxLength={200} onChange={(e) => setOffer(e.target.value)} disabled={loading} autoComplete="off" />
              </Field>
              <Button onClick={analyse} disabled={!canRun} loading={loading} icon={<Sparkles className="size-4" aria-hidden />}>
                {loading ? "Analysing…" : shown ? "Analyse again" : "Analyse Customer Database"}
              </Button>
            </div>
            <p className="text-xs text-muted">Uses an AI model via Make.com and usually takes 10–40 seconds. Limited to a few runs every 10 minutes.</p>
          </>
        )}

        {savedUnreadable && !shown && (
          <p className="rounded-lg bg-canvas px-3 py-2 text-sm text-muted" data-testid="analysis-unreadable">
            The latest saved analysis couldn&rsquo;t be displayed because its content isn&rsquo;t in the expected format. It hasn&rsquo;t been changed or deleted. Run a new analysis to continue.
          </p>
        )}
        {phase.kind === "loading" && <LoadingNotice startedAt={phase.startedAt} />}
        {phase.kind === "error" && <ErrorBox title="Analysis not completed" error={phase} onRetry={analyse} />}

        {shown && (
          <>
            {shown === latest && (
              <p className="rounded-lg bg-canvas px-3 py-2 text-xs text-muted">
                Showing the latest saved analysis for this client{shown.targetCustomer ? ` (target: ${shown.targetCustomer})` : ""}.
              </p>
            )}
            <AnalysisResults
              analysis={shown.analysis} meta={shown.meta} totalContacts={totalContacts} verifiedEligible={verifiedEligible} live clientId={clientId}
              facts={{ segments: shown.segments, segmentsAsOf: shown.segmentsAsOf, purchaseDateKnown: shown.purchaseDateKnown, approvedOffer: shown.approvedOffer }}
            />
            {canEdit && <CreateLiveCampaignDraft key={shown.id} clientId={clientId} analysisId={shown.id} />}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function ErrorBox({ title, error, onRetry }: { title: string; error: { code: string; message: string; missing?: string[] }; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-[#a3261d]" aria-hidden />
        <div>
          <p className="font-semibold text-[#7f1d16]">{title}</p>
          <p className="text-sm text-[#7f1d16]" data-testid="analysis-error">{error.message}</p>
          {error.missing?.length ? <p className="mt-1 text-sm text-[#7f1d16]">Fields reported: {error.missing.join(", ")}</p> : null}
        </div>
      </div>
      {error.code === "unauthenticated" ? (
        <ButtonLink href="/sign-in?reason=expired&next=%2Fcustomer-databases" variant="secondary" size="sm">Sign in again</ButtonLink>
      ) : (
        <Button variant="secondary" size="sm" onClick={onRetry} icon={<RotateCcw className="size-4" aria-hidden />}>Try again</Button>
      )}
    </div>
  );
}

function CreateLiveCampaignDraft({ clientId, analysisId }: { clientId: string; analysisId: string }) {
  const router = useRouter();
  // Pre-filled with the recommended writing brief; edit it to suit the client.
  const [brandTone, setBrandTone] = useState(RECOMMENDED_BRAND_TONE);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const inFlight = useRef(false);
  const toneId = useId();
  const loading = phase.kind === "loading";
  const contactProblem = containsContactDetails(brandTone) ? "Remove email addresses and telephone numbers." : "";
  const canCreate = !loading && brandTone.trim() && !contactProblem;

  async function create() {
    if (inFlight.current || !canCreate) return; // explicit click only; no duplicates
    inFlight.current = true;
    setPhase({ kind: "loading", startedAt: Date.now() });
    const r = await postJson<LiveCampaignResponse>("/api/nrr02/campaign", { client_id: clientId, analysis_id: analysisId, brand_tone: brandTone.trim() });
    inFlight.current = false;
    if (!r.ok) {
      setPhase({ kind: "error", ...r.error });
      return;
    }
    router.push(`/campaign-studio?draft=${encodeURIComponent(r.data.campaign_id ?? "")}`);
  }

  return (
    <section className="space-y-4 rounded-xl border border-brand/30 bg-ice/40 p-4 sm:p-5" aria-labelledby="create-draft-title" data-testid="create-draft">
      <h4 id="create-draft-title" className="flex items-center gap-2 font-bold text-navy">
        <PenLine className="size-4 text-brand" aria-hidden /> Next step: create a campaign draft
      </h4>
      <p className="text-sm text-muted">
        NRR 02 turns this saved analysis into campaign copy you can review and edit in Campaign Studio. It sends only the business details, target
        segment, strategy and brand tone. The draft is saved for this client and is <strong>not approved for sending</strong>.
      </p>
      <Field id={toneId} label="Brand tone and writing style" required
        hint={`Sent to NRR 02 as the brand tone. Pre-filled with Nexai's recommended plain, conversational style; adjust it for this client. ${brandTone.length}/${BRAND_TONE_MAX} characters.`}
        error={contactProblem || undefined}>
        <Textarea id={toneId} rows={6} value={brandTone} maxLength={BRAND_TONE_MAX} onChange={(e) => setBrandTone(e.target.value)} disabled={loading} />
      </Field>
      {brandTone !== RECOMMENDED_BRAND_TONE && (
        <Button variant="ghost" size="sm" onClick={() => setBrandTone(RECOMMENDED_BRAND_TONE)} disabled={loading}>Restore recommended style</Button>
      )}
      <Button onClick={create} disabled={!canCreate} loading={loading} icon={<PenLine className="size-4" aria-hidden />}>
        {loading ? "Creating…" : "Create Campaign Draft"}
      </Button>
      {phase.kind === "loading" && <LoadingNotice startedAt={phase.startedAt} text="AI is creating your campaign..." />}
      {phase.kind === "error" && <ErrorBox title="Campaign draft not created" error={phase} onRetry={create} />}
    </section>
  );
}
