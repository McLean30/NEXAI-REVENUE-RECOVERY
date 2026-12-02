"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, FileCheck2, Loader2, Mail, OctagonAlert, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { saveDraft, type DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import { useCampaignBackendContext } from "@/lib/data/campaign-backend";
import {
  BLOCKED_MESSAGE, BREVO_DRAFT_SENDER, DRAFT_CONFIRMATION_TOKEN, DRAFT_CONFIRM_LABEL, DRAFT_TEST_MODE_WARNING, contentFingerprint,
  type DatabaseFacts, type SegmentFacts,
} from "@/lib/campaigns/preparation";
import { matchSegmentIn } from "@/lib/demo/segment-match";
import type { DraftResponse } from "@/lib/integrations/nrr03-draft-handler";
import { formatDateTime, formatNumber } from "@/lib/format";

const CLIENT_TIMEOUT_MS = 65_000;

type Phase =
  | { kind: "idle" }
  | { kind: "confirm" }
  | { kind: "loading"; startedAt: number }
  | { kind: "blocked"; reasons: string[] }
  | { kind: "not_created"; message: string; detail?: string; missing?: string[] };

export function BrevoDraftCreation({ draft, editing, dirty, segments, database }: {
  draft: DemoCampaignDraft; editing: boolean; dirty: boolean; segments: SegmentFacts[]; database: DatabaseFacts;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [ack, setAck] = useState(false);
  const inFlight = useRef(false);
  const ackId = useId();
  const seg = matchSegmentIn(segments, draft.targetSegment);
  const created = draft.brevoDraft ?? null;
  const attempt = draft.brevoDraftAttempt ?? null;
  const fingerprint = contentFingerprint(draft);
  const changedSinceCreated = created ? created.contentFingerprint !== fingerprint : false;
  const blockedByHistory = Boolean(created || attempt) && !ack;
  const canStart = !editing && !dirty && !blockedByHistory && phase.kind !== "loading";

  const backend = useCampaignBackendContext();
  const live = backend?.mode === "live";

  function record(patch: Partial<DemoCampaignDraft>) {
    if (backend) {
      if (patch.brevoDraftAttempt && !patch.brevoDraft) void backend.recordUncertain(draft, patch.brevoDraftAttempt);
      else backend.recordResult(draft, patch);
      return;
    }
    try {
      saveDraft({ ...draft, ...patch });
    } catch {
      /* storage failure: the on-screen state still shows the outcome */
    }
  }

  async function create() {
    if (inFlight.current) return; // ignore repeated clicks
    inFlight.current = true;
    setPhase({ kind: "loading", startedAt: Date.now() });
    const uncertain = (message: string, possibleCampaignId: string | null = null, critical = false) => {
      record({ brevoDraftAttempt: { state: critical ? "critical" : "uncertain", at: new Date().toISOString(), message, possibleCampaignId } });
      setAck(false);
      setPhase({ kind: "idle" });
    };
    try {
      const res = await fetch("/api/nrr03/create-draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(backend ? backend.createDraftBody(draft, ack) : {
          client_id: draft.clientId,
          confirmation: DRAFT_CONFIRMATION_TOKEN,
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
      let data: DraftResponse | null = null;
      try {
        data = (await res.json()) as DraftResponse;
      } catch {
        data = null;
      }
      if (data && data.ok && res.ok && data.outcome === "created") {
        record({
          brevoDraft: {
            campaignId: data.draft.campaign_id, campaignName: data.draft.campaign_name, status: "draft", sender: BREVO_DRAFT_SENDER,
            createdAt: data.meta.completed_at, contentFingerprint: fingerprint, testMode: true, recipientsAttached: false, sent: false, scheduled: false,
          },
          brevoDraftAttempt: null,
        });
        setAck(false);
        setPhase({ kind: "idle" });
        return;
      }
      if (data && data.ok && data.outcome === "blocked") {
        setPhase({ kind: "blocked", reasons: data.reasons });
        return;
      }
      if (data && !data.ok) {
        if (data.draft_may_exist) return uncertain(data.message, data.possible_campaign_id ?? null, Boolean(data.critical));
        setPhase({ kind: "not_created", message: data.message, detail: data.detail, missing: data.code === "rejected" ? data.missing_fields : undefined });
        return;
      }
      uncertain("The server's response couldn't be read. A draft may already exist in Brevo. Check Brevo before trying again.");
    } catch {
      uncertain("The request didn't complete (timeout or network problem). A draft may already exist in Brevo. Check Brevo before trying again.");
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card id="brevo-draft" className="scroll-mt-24" data-testid="brevo-draft">
      <CardHeader
        title="Create Brevo Draft"
        description="NRR 03 → Brevo · test mode · creates one unsent draft, never sends"
        icon={<FileCheck2 className="size-[18px]" />}
        action={<Badge tone="amber">Test mode</Badge>}
      />
      <CardBody className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2" data-testid="draft-statuses">
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Brevo preparation status</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge tone="sky">{live ? "Draft saved in database" : "Demo draft saved locally"}</Badge>
              {created ? <Badge tone="teal">Brevo draft created</Badge> : attempt ? <Badge tone="rose">Brevo outcome uncertain</Badge> : <Badge tone="slate">No Brevo draft yet</Badge>}
              <Badge tone="amber">Human review pending</Badge>
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Email sending status</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge tone="rose">Marketing eligibility unverified</Badge>
              <Badge tone="slate">Not approved for sending</Badge>
              <Badge tone="slate" dot={false}>Sending not available in this dashboard</Badge>
            </div>
          </div>
        </div>

        {created && (
          <div className="rounded-xl border border-[#bfe8e2] bg-teal-50 p-4" data-testid="draft-created">
            <p className="flex items-center gap-2 font-bold text-teal-700"><CheckCircle2 className="size-5 shrink-0" aria-hidden />Brevo draft created successfully</p>
            <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <Row label="Brevo campaign ID"><span data-testid="brevo-campaign-id">{created.campaignId}</span></Row>
              <Row label="Campaign name">{created.campaignName}</Row>
              <Row label="Status">Draft</Row>
              <Row label="Sender">{created.sender}</Row>
              <Row label="Created">{formatDateTime(created.createdAt)}</Row>
              <Row label="Mode">Test mode</Row>
            </dl>
            <ul className="mt-3 space-y-1 text-sm text-teal-700">
              <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />No recipients were attached.</li>
              <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />No emails were sent or scheduled.</li>
            </ul>
            <p className="mt-2 text-xs text-muted">The draft is not approved for sending. The campaign content above stays available for editing and review.</p>
            {changedSinceCreated && (
              <p className="mt-3 rounded-lg bg-[#fff6e5] px-3 py-2 text-sm text-[#6b3a00]" data-testid="draft-content-changed">
                The content has changed since this Brevo draft was created. The draft in Brevo has <strong>not</strong> been updated.
              </p>
            )}
          </div>
        )}

        {attempt && !created && (
          <div role="alert" className={`rounded-xl border-2 p-4 ${attempt.state === "critical" ? "border-[#d1453b] bg-[#fdeeee] text-[#7f1d16]" : "border-[#fbdca4] bg-[#fff6e5] text-[#6b3a00]"}`} data-testid="draft-uncertain">
            <p className="flex items-center gap-2 font-bold"><OctagonAlert className="size-5 shrink-0" aria-hidden />
              {attempt.state === "critical" ? "Unexpected Brevo state: check Brevo now" : "Outcome uncertain: a draft may already exist in Brevo"}</p>
            <p className="mt-1 text-sm">{attempt.message}</p>
            {attempt.possibleCampaignId && <p className="mt-1 text-sm">Possible Brevo campaign ID: <strong>{attempt.possibleCampaignId}</strong></p>}
            <p className="mt-1 text-xs">Recorded {formatDateTime(attempt.at)}. Verify in Brevo before trying again.</p>
          </div>
        )}

        {(created || attempt) && phase.kind !== "loading" && (
          <label htmlFor={ackId} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line px-3 py-2.5 text-sm text-ink">
            <input id={ackId} type="checkbox" className="mt-0.5 accent-[var(--color-brand)]" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <span>{created
              ? <>A Brevo draft (ID {created.campaignId}) already exists. I want to deliberately create <strong>another</strong> unsent draft.</>
              : <>I have checked Brevo and understand that trying again may create a duplicate draft.</>}</span>
          </label>
        )}

        {phase.kind === "idle" || phase.kind === "blocked" || phase.kind === "not_created" ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button onClick={() => setPhase({ kind: "confirm" })} disabled={!canStart} icon={<FileCheck2 className="size-4" aria-hidden />}>
              Create Brevo Draft
            </Button>
            <span className="text-xs text-muted">
              {editing || dirty ? "Save or cancel your edits first." : blockedByHistory ? "Tick the box above to allow another attempt." : "Shows a confirmation first. Nothing runs automatically."}
            </span>
          </div>
        ) : null}

        {(phase.kind === "confirm" || phase.kind === "loading") && (
          <section className="space-y-4 rounded-xl border-2 border-[#fbdca4] bg-[#fffaf0] p-4 sm:p-5" aria-labelledby="draft-confirm-title" data-testid="draft-confirm">
            <p className="flex items-start gap-2 text-sm font-extrabold tracking-wide text-[#8a4b00]" data-testid="draft-warning">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{DRAFT_TEST_MODE_WARNING}
            </p>
            <h4 id="draft-confirm-title" className="font-bold text-navy">Confirm the unsent Brevo draft</h4>
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <Row label="Campaign name">{draft.campaignName}</Row>
              <Row label="Selected subject line">{draft.subject}</Row>
              <Row label="Sender and reply-to"><span className="inline-flex items-center gap-1.5"><Mail className="size-3.5 text-muted" aria-hidden />{BREVO_DRAFT_SENDER}</span></Row>
              <Row label="Target customer segment">{draft.targetSegment}{!live && seg ? ` (${formatNumber(seg.count)} fictional customers)` : live ? " (no recipients attached)" : ""}</Row>
              <Row label="Marketing eligibility status">Unverified: {formatNumber(seg ? seg.verifiedEligible : database.verifiedEligible)} verified eligible</Row>
              <Row label="Human approval status">Not approved for sending (human_approved: false)</Row>
            </dl>
            <div>
              <p className="text-xs font-semibold tracking-wide text-muted uppercase">Email content (as stored, with the Brevo first-name placeholder)</p>
              <div className="mt-1 max-h-64 overflow-auto rounded-lg bg-surface p-3 text-sm leading-relaxed whitespace-pre-line text-ink [overflow-wrap:anywhere]" data-testid="draft-confirm-email">{draft.emailBody}</div>
            </div>
            {phase.kind === "loading" ? (
              <Loading startedAt={phase.startedAt} />
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:flex">
                <Button onClick={create} icon={<FileCheck2 className="size-4" aria-hidden />}>{DRAFT_CONFIRM_LABEL}</Button>
                <Button variant="secondary" onClick={() => setPhase({ kind: "idle" })} icon={<X className="size-4" aria-hidden />}>Cancel</Button>
              </div>
            )}
          </section>
        )}

        {phase.kind === "blocked" && (
          <div className="rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-[#6b3a00]" data-testid="draft-blocked">
            <p className="flex items-start gap-2 font-bold"><ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />{BLOCKED_MESSAGE}</p>
            <p className="mt-1 text-sm">NRR 03 took its safety route, so no Brevo draft was created.</p>
            {phase.reasons.length > 0 && <ul className="mt-2 list-disc pl-5 text-sm">{phase.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
          </div>
        )}
        {phase.kind === "not_created" && (
          <div role="alert" className="flex gap-3 rounded-xl border border-[#f6cbc7] bg-[#fdeeee] p-4 text-sm text-[#7f1d16]" data-testid="draft-error">
            <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
            <div>
              <p className="font-semibold">No Brevo draft was created</p>
              <p>{phase.message}</p>
              {phase.detail && <p className="mt-1">NRR 03 said: {phase.detail}</p>}
              {phase.missing?.length ? <p className="mt-1">Fields reported: {phase.missing.join(", ")}</p> : null}
              <p className="mt-1 text-xs">You can try again manually with Create Brevo Draft. Nothing retries automatically.</p>
            </div>
          </div>
        )}

        <p className="text-xs text-muted">
          Brevo is reached only through the NRR 03 Make.com scenario (no Brevo API key is used here). There are no send, schedule, recipient or contact-list
          controls. Webhook authentication is still to be added before routine or real-client use.
        </p>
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
      <span className="font-semibold">Creating an unsent draft in Brevo (test mode)...</span>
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
