"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Clock, Eye, FlaskConical, Loader2, PlugZap, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { saveDraft, type DemoCampaignDraft, type PreparationRecord } from "@/lib/data/demo-campaign-store";
import { useCampaignBackendContext } from "@/lib/data/campaign-backend";
import {
  BLOCKED_MESSAGE, NO_EMAILS_LABEL, PREPARATION_STATUSES, SIMULATED_LABEL, contentStatus, type DatabaseFacts, type SegmentFacts,
} from "@/lib/campaigns/preparation";
import { matchSegmentIn } from "@/lib/demo/segment-match";
import type { PrepareResponse } from "@/lib/integrations/nrr03-handler";
import { formatDateTime, formatNumber } from "@/lib/format";
import { EmailText } from "./email-text";
import type { BrevoRoutes } from "./demo-campaign-studio";

const CLIENT_TIMEOUT_MS = 65_000;

type Phase =
  | { kind: "idle" }
  | { kind: "preview" }
  | { kind: "loading"; startedAt: number }
  | { kind: "error"; message: string; detail?: string; missing?: string[]; code: string };

const statusTone: Record<keyof typeof PREPARATION_STATUSES, Tone> = {
  draft: "slate",
  ready_for_review: "sky",
  blocked_eligibility: "rose",
  awaiting_brevo: "amber",
};

export function BrevoPreparation({
  draft, editing, dirty, flagCount, segments, database, onBackToEditing, brevoRoutes,
}: {
  brevoRoutes?: BrevoRoutes;
  draft: DemoCampaignDraft;
  editing: boolean;
  dirty: boolean;
  flagCount: number;
  segments: SegmentFacts[];
  database: DatabaseFacts;
  onBackToEditing: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const backend = useCampaignBackendContext();
  const live = backend?.mode === "live";
  const noEmailsLabel = live ? "TEST MODE — NO EMAILS WILL BE SENT" : NO_EMAILS_LABEL;
  const inFlight = useRef(false);
  const seg = matchSegmentIn(segments, draft.targetSegment);
  const content = contentStatus({ dirty, flagCount });
  const prep = draft.preparation ?? null;
  const canPrepare = !editing && !dirty;

  async function run() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPhase({ kind: "loading", startedAt: Date.now() });
    try {
      const res = await fetch("/api/nrr03/prepare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(backend ? backend.prepareBody(draft) : {
          client_id: draft.clientId,
          draft: {
            campaign_name: draft.campaignName,
            subject_line: draft.subject,
            email_body: draft.emailBody,
            follow_up_email: draft.followUpEmail || null,
            call_to_action: draft.callToAction,
            target_segment: draft.targetSegment,
          },
        }),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
        cache: "no-store",
      });
      let data: PrepareResponse | null = null;
      try {
        data = (await res.json()) as PrepareResponse;
      } catch {
        data = null;
      }
      if (data && data.ok && res.ok) {
        const record: PreparationRecord = {
          outcome: data.outcome,
          at: data.meta.completed_at,
          durationMs: data.meta.duration_ms,
          httpStatus: data.meta.http_status,
          reasons: data.outcome === "blocked" ? data.reasons : [],
          fields: data.outcome === "simulated" ? data.fields : [],
          markedSimulated: data.outcome === "simulated" ? data.marked_simulated : false,
          responseFields: data.meta.response_fields,
        };
        if (backend) backend.recordResult(draft, { preparation: record });
        else {
          try {
            saveDraft({ ...draft, preparation: record });
          } catch {
            /* result still shown below via state */
          }
        }
        setPhase({ kind: "idle" });
        return;
      }
      if (data && !data.ok) {
        setPhase({ kind: "error", code: data.code, message: data.message, detail: data.detail, missing: data.missing_fields });
      } else {
        setPhase({
          kind: "error",
          code: res.status === 401 ? "unauthenticated" : "unavailable",
          message: res.status === 401 ? (live ? "Your session has ended. Please sign in again." : "Your demo session has ended. Please sign in again.") : "The preparation couldn't be completed. Please try again.",
        });
      }
    } catch (e) {
      const name = (e as { name?: string })?.name;
      setPhase({
        kind: "error",
        code: name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable",
        message: name === "TimeoutError" || name === "AbortError"
          ? "NRR 03 took too long and the request was stopped. Please try again."
          : "Network problem: the dashboard couldn't reach the server. Check your connection and try again.",
      });
    } finally {
      inFlight.current = false;
    }
  }

  const segmentLine = live
    ? `${formatNumber(database.verifiedEligible)} of this client's ${formatNumber(database.total)} contacts are verified eligible. No recipients are attached to the draft.`
    : seg
      ? `${formatNumber(seg.count)} fictional customers in “${seg.label}”: ${formatNumber(seg.verifiedEligible)} verified eligible, ${formatNumber(seg.unverified)} unverified, ${formatNumber(seg.ineligible)} suppressed/ineligible`
      : "The target segment doesn't match a known demo segment.";

  return (
    <Card id="brevo-preparation" className="scroll-mt-24" data-testid="brevo-preparation">
      <CardHeader
        title="Brevo Campaign Preparation"
        description="NRR 03 – Brevo Campaign Manager · test mode only"
        icon={<PlugZap className="size-[18px]" />}
        action={<Badge tone="amber">{noEmailsLabel}</Badge>}
      />
      <CardBody className="space-y-5">
        <div className="flex flex-wrap gap-2" data-testid="preparation-statuses">
          <Badge tone={statusTone[content]}>Content: {PREPARATION_STATUSES[content]}</Badge>
          <Badge tone={statusTone.blocked_eligibility}>{PREPARATION_STATUSES.blocked_eligibility}</Badge>
          <Badge tone={statusTone.awaiting_brevo}>{PREPARATION_STATUSES.awaiting_brevo}</Badge>
          <Badge tone="slate">Not approved for sending</Badge>
        </div>

        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Row label={live ? "Client" : "Fictional client"}>{draft.clientName}</Row>
          <Row label="Campaign name">{draft.campaignName}</Row>
          <Row label="Selected subject line">{draft.subject || "None chosen"}</Row>
          <Row label="Target customer segment">{draft.targetSegment}</Row>
          <Row label="Call to action">{draft.callToAction}</Row>
          <Row label="Follow-up email">{draft.followUpEmail ? "Included" : "None"}</Row>
          <Row label="Campaign warnings">{draft.warnings.length ? `${draft.warnings.length} (see Warnings above)` : "None returned"}</Row>
          <Row label="Content review status">
            {PREPARATION_STATUSES[content]}
            <span className="block text-xs text-muted">
              {dirty ? "Unsaved edits." : flagCount > 0 ? `${flagCount} automatic check${flagCount === 1 ? "" : "s"} to resolve.` : "Saved, no automatic flags. Review is not approval."}
            </span>
          </Row>
          <Row label="Marketing eligibility status">
            {live ? "Not verified for this campaign" : "Not verified"} · {formatNumber(database.verifiedEligible)} of {formatNumber(database.total)}{live ? " contacts" : ""} verified eligible
            <span className="block text-xs text-muted">
              {formatNumber(database.unverified)} unverified, {formatNumber(database.ineligible)} suppressed/ineligible. Eligibility can&rsquo;t be changed here.
            </span>
          </Row>
          <Row label="Brevo on this server">
            {live ? bulkLine(brevoRoutes) : "Demo mode · no Brevo connection"}
            <span className="block text-xs text-muted">{live
              ? `Bulk campaign: NRR 03 creates an unsent draft; sending happens only after owner approval (Live campaign, below). Individually personalised emails are a separate route, ${brevoRoutes?.individual ? "switched on" : "switched off"} on this server. This reflects the server's settings, not a live check.`
              : "Nothing is sent and no Brevo calls are made in demo mode."}</span>
          </Row>
        </dl>
        <details className="rounded-xl border border-line bg-canvas/50">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-navy">Main email and follow-up</summary>
          <div className="space-y-3 border-t border-line px-4 py-3">
            <EmailText text={draft.emailBody} />
            {draft.followUpEmail && <EmailText text={draft.followUpEmail} className="border-t border-line pt-3" />}
          </div>
        </details>

        {phase.kind !== "preview" && phase.kind !== "loading" && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button onClick={() => setPhase({ kind: "preview" })} disabled={!canPrepare} icon={<Eye className="size-4" aria-hidden />}>
              Prepare Campaign
            </Button>
            <span className="text-xs text-muted">
              {canPrepare ? "Shows a preview first. Nothing is sent or scheduled." : "Save or cancel your edits first."}
            </span>
          </div>
        )}

        {(phase.kind === "preview" || phase.kind === "loading") && (
          <section className="space-y-4 rounded-xl border-2 border-[#fbdca4] bg-[#fffaf0] p-4 sm:p-5" aria-labelledby="prep-preview-title" data-testid="preparation-preview">
            <p className="flex items-center gap-2 text-sm font-extrabold tracking-wide text-[#8a4b00]">
              <ShieldCheck className="size-4 shrink-0" aria-hidden />{noEmailsLabel}
            </p>
            <h4 id="prep-preview-title" className="font-bold text-navy">Preview: information sent to NRR 03 (test mode)</h4>
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <Row label="Campaign name">{draft.campaignName}</Row>
              <Row label="Subject line">{draft.subject}</Row>
              <Row label="Target segment">{draft.targetSegment}</Row>
              <Row label={live ? "Customer count" : "Fictional customer count"}>{live ? "No recipients attached" : seg ? formatNumber(seg.count) : "Unknown segment"}</Row>
              <Row label="Eligibility status">{segmentLine}</Row>
              <Row label="Approval status">Not approved for sending (human_approved: false)</Row>
            </dl>
            <div>
              <p className="text-xs font-semibold tracking-wide text-muted uppercase">Email content</p>
              <div className="mt-1 max-h-64 overflow-auto rounded-lg bg-surface p-3"><EmailText text={draft.emailBody} /></div>
            </div>
            <p className="text-xs text-muted">
              NRR 03 runs in test mode and checks approval and eligibility. {live ? "Without final approval, expect it to block preparation." : "With no verified-eligible contacts and no approval, expect it to block preparation."}{" "}
              No contacts or names are sent.
            </p>
            {phase.kind === "loading" ? (
              <LoadingLine startedAt={phase.startedAt} />
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:flex">
                <Button onClick={run} icon={<FlaskConical className="size-4" aria-hidden />}>Run test preparation (NRR 03)</Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setPhase({ kind: "idle" });
                    onBackToEditing();
                  }}
                  icon={<ArrowLeft className="size-4" aria-hidden />}
                >
                  Back to editing
                </Button>
                <Button variant="ghost" onClick={() => setPhase({ kind: "idle" })}>Close preview</Button>
              </div>
            )}
          </section>
        )}

        {phase.kind === "error" && (
          <div role="alert" className="flex flex-col gap-3 rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-4 sm:flex-row sm:items-start sm:justify-between" data-testid="preparation-error">
            <div className="flex gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-[#a3261d]" aria-hidden />
              <div className="text-sm text-[#7f1d16]">
                <p className="font-semibold">{phase.code === "rejected" ? "Invalid request" : "Preparation not completed"}</p>
                <p>{phase.message}</p>
                {phase.detail && <p className="mt-1" data-testid="preparation-detail">NRR 03 said: {phase.detail}</p>}
                {phase.missing?.length ? <p className="mt-1">Fields reported: {phase.missing.join(", ")}</p> : null}
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setPhase({ kind: "preview" })} icon={<RotateCcw className="size-4" aria-hidden />}>Try again</Button>
          </div>
        )}

        {prep && phase.kind !== "loading" && <PreparationResult record={prep} />}
      </CardBody>
    </Card>
  );
}

function PreparationResult({ record }: { record: PreparationRecord }) {
  if (record.outcome === "blocked") {
    return (
      <div className="rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00]" data-testid="preparation-blocked">
        <p className="flex items-start gap-2 font-bold"><ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />{BLOCKED_MESSAGE}</p>
        <p className="mt-1 text-sm">This is an expected safety block from NRR 03, not a system error. Nothing was created, sent or scheduled.</p>
        {record.reasons.length > 0 && (
          <div className="mt-2 text-sm">
            <p className="text-xs font-semibold tracking-wide uppercase">NRR 03&rsquo;s own message (from Make.com)</p>
            <ul className="mt-1 list-disc space-y-1 pl-5" data-testid="preparation-reasons">
              {record.reasons.map((r, i) => <li key={i} className="[overflow-wrap:anywhere]">{r}</li>)}
            </ul>
          </div>
        )}
        <p className="mt-2 text-xs">Checked {formatDateTime(record.at)} · {Math.round(record.durationMs / 1000)}s · HTTP {record.httpStatus} · test mode</p>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-[#c4dcf7] bg-ice/50 p-4" data-testid="preparation-simulated">
      <p className="font-extrabold tracking-wide text-navy">{SIMULATED_LABEL}</p>
      <p className="mt-1 text-sm text-muted">
        NRR 03 returned a simulated draft in test mode. No campaign exists in Brevo, and nothing was sent or scheduled.
      </p>
      {!record.markedSimulated && (
        <p className="mt-2 rounded-lg bg-[#fff6e5] px-3 py-2 text-sm text-[#6b3a00]">
          NRR 03 didn&rsquo;t explicitly mark this response as simulated. Brevo isn&rsquo;t connected, so treat it as simulated.
        </p>
      )}
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {record.fields.map((f, i) => <Row key={i} label={f.label}>{f.value}</Row>)}
      </dl>
      <p className="mt-2 text-xs text-muted">Prepared {formatDateTime(record.at)} · {Math.round(record.durationMs / 1000)}s · HTTP {record.httpStatus} · test mode</p>
    </div>
  );
}

function LoadingLine({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border border-[#c4dcf7] bg-ice px-4 py-3 text-sm text-navy">
      <Loader2 className="size-5 shrink-0 animate-spin text-brand" aria-hidden />
      <span className="font-semibold">NRR 03 is checking the campaign in test mode...</span>
      <span className="ml-auto flex items-center gap-1 text-xs text-muted tabular-nums"><Clock className="size-3.5" aria-hidden />{Math.max(0, Math.floor((now - startedAt) / 1000))}s</span>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="mt-0.5 text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** One line for the bulk Brevo route, from this server's settings (never a live check). */
function bulkLine(r: BrevoRoutes | undefined): string {
  if (!r || !r.apiKey) return "Brevo isn\u2019t set up on this server · bulk drafts can\u2019t be checked or sent";
  if (!r.bulkSending) return "Set up · bulk sending switched off on this server (drafts and checks only)";
  return "Set up · bulk sending available after owner approval";
}
