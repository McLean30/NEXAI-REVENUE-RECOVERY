"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, Bot, Clock, FileText, Lightbulb, Loader2, Mail, MailPlus, MousePointerClick, RotateCcw, ShieldAlert,
  Sparkles, Target, Type,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form-controls";
import type { AnalyseResponse } from "@/lib/integrations/nrr01-handler";
import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";

type Success = Extract<AnalyseResponse, { ok: true }>;
type Failure = Extract<AnalyseResponse, { ok: false }>;
type State =
  | { kind: "idle" }
  | { kind: "loading"; startedAt: number }
  | { kind: "success"; result: Success }
  | { kind: "error"; error: Pick<Failure, "code" | "message" | "retryable" | "retry_after_seconds"> };

/** Slightly longer than the server's limit so the server's own timeout message wins. */
const CLIENT_TIMEOUT_MS = 65_000;

const FALLBACK: Record<number, Pick<Failure, "code" | "message" | "retryable">> = {
  401: { code: "unauthenticated", message: "Your demo session has ended. Please sign in again.", retryable: false },
  429: { code: "too_many_requests", message: "Too many requests. Please wait before trying again.", retryable: true },
  504: { code: "timeout", message: "The AI analysis took too long and was stopped. Please try again.", retryable: true },
};

export function Nrr01AnalysisPanel({
  clientId, totalContacts, verifiedEligible, payloadPreview,
}: { clientId: string; totalContacts: number; verifiedEligible: number; payloadPreview: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [offer, setOffer] = useState("");
  const inFlight = useRef(false);
  const offerId = useId();
  const loading = state.kind === "loading";

  async function analyse() {
    if (inFlight.current) return; // ignore repeated clicks
    inFlight.current = true;
    setState({ kind: "loading", startedAt: Date.now() });
    try {
      const res = await fetch("/api/nrr01/analyse", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: clientId, approved_offer: offer.trim() || null }),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
        cache: "no-store",
      });
      let data: AnalyseResponse | null = null;
      try {
        data = (await res.json()) as AnalyseResponse;
      } catch {
        data = null;
      }
      if (data && data.ok && res.ok) setState({ kind: "success", result: data });
      else if (data && !data.ok) setState({ kind: "error", error: data });
      else setState({ kind: "error", error: FALLBACK[res.status] ?? { code: "unavailable", message: "The analysis couldn't be completed. Please try again.", retryable: true } });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      setState({
        kind: "error",
        error: name === "TimeoutError" || name === "AbortError"
          ? FALLBACK[504]
          : { code: "unavailable", message: "Network problem: the dashboard couldn't reach the server. Check your connection and try again.", retryable: true },
      });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card>
      <CardHeader
        title="Analyse Customer Database"
        description="NRR 01 – AI Customer & Campaign Analyser (Make.com)"
        icon={<Bot className="size-[18px]" />}
        action={<Badge tone="amber">test_mode: true</Badge>}
      />
      <CardBody className="space-y-5">
        <p className="text-sm text-muted">
          Sends <strong className="text-navy">only the aggregate summary</strong> of the fictional database (segment counts and recency, no names,
          emails or individual records) to NRR 01 from the server, and shows the AI&rsquo;s recommendations here. Nothing is sent to customers.
        </p>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <Field id={offerId} label="Approved offer (optional)" hint="Only add an offer the business has already approved. Max 200 characters.">
            <Input
              id={offerId}
              value={offer}
              maxLength={200}
              onChange={(e) => setOffer(e.target.value)}
              placeholder="e.g. 10% off an annual boiler service"
              disabled={loading}
              autoComplete="off"
            />
          </Field>
          <Button onClick={analyse} disabled={loading} loading={loading} icon={<Sparkles className="size-4" aria-hidden />} aria-describedby="analyse-hint">
            {loading ? "Analysing…" : state.kind === "success" ? "Analyse again" : "Analyse Customer Database"}
          </Button>
        </div>
        <p id="analyse-hint" className="text-xs text-muted">
          Uses an AI model via Make.com and usually takes 10–40 seconds. Limited to a few runs every 10 minutes.
        </p>

        {state.kind === "loading" && <LoadingNotice startedAt={state.startedAt} />}
        {state.kind === "error" && (
          <div role="alert" className="flex flex-col gap-3 rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-[#a3261d]" aria-hidden />
              <div>
                <p className="font-semibold text-[#7f1d16]">Analysis not completed</p>
                <p className="text-sm text-[#7f1d16]" data-testid="analysis-error">
                  {state.error.message}
                  {state.error.retry_after_seconds ? ` (about ${Math.max(1, Math.ceil(state.error.retry_after_seconds / 60))} min)` : ""}
                </p>
              </div>
            </div>
            {state.error.code === "unauthenticated" ? (
              <ButtonLink href="/sign-in?reason=expired&next=%2Fcustomer-databases" variant="secondary" size="sm">Sign in again</ButtonLink>
            ) : (
              <Button variant="secondary" size="sm" onClick={analyse} icon={<RotateCcw className="size-4" aria-hidden />}>Try again</Button>
            )}
          </div>
        )}
        {state.kind === "success" && (
          <AnalysisResults analysis={state.result.analysis} meta={state.result.meta} totalContacts={totalContacts} verifiedEligible={verifiedEligible} />
        )}

        <details className="rounded-xl border border-line bg-canvas/50">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-navy">Preview the aggregate payload</summary>
          <pre className="max-h-96 overflow-auto border-t border-line px-4 py-3 text-xs leading-relaxed text-ink" data-testid="nrr01-payload">{payloadPreview}</pre>
        </details>
      </CardBody>
    </Card>
  );
}

function LoadingNotice({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-[#c4dcf7] bg-ice px-4 py-3.5 text-sm text-navy">
      <Loader2 className="size-5 shrink-0 animate-spin text-brand" aria-hidden />
      <span className="font-semibold">AI is analysing customer segments...</span>
      <span className="ml-auto flex items-center gap-1 text-xs text-muted tabular-nums">
        <Clock className="size-3.5" aria-hidden />
        {Math.max(0, Math.floor((now - startedAt) / 1000))}s
      </span>
    </div>
  );
}

function Section({ letter, title, icon, children, className, testId }: { letter: string; title: string; icon: ReactNode; children: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={`rounded-xl border border-line bg-surface p-4 sm:p-5 ${className ?? ""}`} data-testid={testId}>
      <h4 className="mb-2.5 flex items-center gap-2 text-sm font-bold text-navy">
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-ice text-brand" aria-hidden>{icon}</span>
        <span className="sr-only">{letter}. </span>
        {title}
      </h4>
      {children}
    </section>
  );
}

const prose = "text-sm leading-relaxed whitespace-pre-line text-ink [overflow-wrap:anywhere]";

function AnalysisResults({
  analysis: a, meta, totalContacts, verifiedEligible,
}: { analysis: Nrr01Analysis; meta: Success["meta"]; totalContacts: number; verifiedEligible: number }) {
  return (
    <div className="space-y-4" data-testid="analysis-results">
      <div className="flex flex-col gap-2 rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00]">
        <p className="flex items-center gap-2 font-bold"><Sparkles className="size-4 shrink-0" aria-hidden />AI-generated recommendations — human review required</p>
        <p className="flex gap-2 text-sm">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong>Sending is not authorised.</strong> {verifiedEligible} of {totalContacts} fictional contacts are verified eligible for marketing.
            These drafts are for review only: this dashboard cannot send, schedule or approve campaigns, and the AI cannot change eligibility.
          </span>
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section letter="A" title="Recommended customer segment" icon={<Target className="size-4" />} className="border-brand/30 bg-ice/40 lg:col-span-2" testId="result-segment">
          <p className="text-base font-semibold text-navy [overflow-wrap:anywhere]">{a.recommended_segment}</p>
        </Section>
        <Section letter="B" title="AI reasoning" icon={<Lightbulb className="size-4" />} testId="result-reasoning">
          <p className={prose}>{a.reasoning}</p>
        </Section>
        <Section letter="C" title="Campaign strategy" icon={<FileText className="size-4" />} testId="result-strategy">
          <p className={prose}>{a.campaign_strategy}</p>
        </Section>
        <Section letter="D" title="Email subject lines" icon={<Type className="size-4" />} className="lg:col-span-2" testId="result-subjects">
          <ol className="space-y-2">
            {a.subject_lines.map((s, i) => (
              <li key={i} className="flex gap-3 rounded-lg bg-canvas/70 px-3 py-2 text-sm text-ink">
                <span className="font-bold text-brand tabular-nums">{i + 1}</span>
                <span className="[overflow-wrap:anywhere]">{s}</span>
              </li>
            ))}
          </ol>
        </Section>
        <Section letter="E" title="Suggested email" icon={<Mail className="size-4" />} testId="result-email">
          <div className={`${prose} rounded-lg bg-canvas/70 p-3`}>{a.email_draft}</div>
        </Section>
        <Section letter="F" title="Optional follow-up" icon={<MailPlus className="size-4" />} testId="result-followup">
          {a.follow_up_draft ? <div className={`${prose} rounded-lg bg-canvas/70 p-3`}>{a.follow_up_draft}</div> : <p className="text-sm text-muted">No follow-up suggested.</p>}
        </Section>
        <Section letter="G" title="Call to action" icon={<MousePointerClick className="size-4" />} testId="result-cta">
          <p className={`${prose} font-semibold text-navy`}>{a.call_to_action}</p>
        </Section>
        <Section letter="H" title="Warnings and risks" icon={<AlertTriangle className="size-4" />} className="border-[#fbdca4]" testId="result-warnings">
          <ul className="space-y-2">
            <li className="flex gap-2 text-sm font-semibold text-[#8a4b00]"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />No contacts are verified eligible. Do not send any campaign.</li>
            {a.warnings.map((w, i) => (
              <li key={i} className="flex gap-2 text-sm text-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#e69100]" aria-hidden /><span className="[overflow-wrap:anywhere]">{w}</span></li>
            ))}
          </ul>
        </Section>
      </div>
      <p className="text-xs text-muted">
        Generated {new Date(meta.completed_at).toLocaleString("en-GB")} in {Math.round(meta.duration_ms / 1000)}s from {meta.segments_sent} aggregate segments
        ({meta.contacts_summarised} fictional contacts) · test mode. Results aren&rsquo;t saved; they disappear when you leave this page.
      </p>
    </div>
  );
}
