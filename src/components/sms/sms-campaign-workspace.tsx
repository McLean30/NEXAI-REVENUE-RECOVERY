"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, FlaskConical, Pause, Send, ShieldCheck, Users, XCircle } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { approveSmsCampaignAction, moveSmsCampaignAction, runSmsBatchAction, updateSmsCampaignAction } from "@/lib/actions/sms";
import { checkSmsBody, DEFAULT_OPT_OUT, personalise, SMS_PLACEHOLDERS } from "@/lib/sms/compose";
import { toGsmFriendly } from "@/lib/sms/segments";
import { SMS_STATE_LABELS, type SmsState } from "@/lib/sms/workflow";
import { formatDateTime, formatNumber } from "@/lib/format";
import type { SmsCampaignDetail, SmsSwitches } from "@/lib/data/sms";
import { SmsPhonePreview } from "./sms-phone-preview";
import { SmsReconcilePanel, SmsSchedulePanel } from "./sms-schedule-panel";

export const EXCLUSION_LABELS: Record<string, string> = {
  no_mobile: "No mobile number",
  sms_opt_out: "Opted out of SMS",
  not_verified_for_sms: "Not confirmed for SMS marketing",
  followups_stopped: "Follow-ups stopped (already replied)",
  opt_out_under_review: "Possible opt-out awaiting review",
  duplicate_number: "Same number as another customer",
};

export const STATE_TONES: Record<SmsState, Tone> = {
  draft: "slate", audience: "sky", review: "sky", approval: "amber", preparing: "violet", queued: "violet", sending: "blue",
  completed: "teal", failed: "rose", paused: "amber", uncertain: "rose", cancelled: "slate",
};

const STEPS: { state: SmsState; label: string }[] = [
  { state: "draft", label: "Message" },
  { state: "audience", label: "Audience" },
  { state: "review", label: "Review" },
  { state: "approval", label: "Approval" },
  { state: "queued", label: "Batches" },
];
const STEP_INDEX: Partial<Record<SmsState, number>> = { draft: 0, audience: 1, review: 2, approval: 3, preparing: 4, queued: 4, sending: 4, completed: 4, uncertain: 4, paused: 4, failed: 4 };

type Result = { ok: true; data?: unknown } | { ok: false; code: string; message: string };

export function SmsCampaignWorkspace({ campaign: c, switches }: { campaign: SmsCampaignDetail; switches: SmsSwitches }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const editable = c.canManage && ["draft", "audience", "review", "approval", "paused", "failed"].includes(c.state);
  const [body, setBody] = useState(c.body);
  const [testMode, setTestMode] = useState(c.testMode);
  const [testNumbers, setTestNumbers] = useState(c.testNumbers.join(", "));
  const [segmentId, setSegmentId] = useState(c.segmentId ?? "");
  const [batchSize, setBatchSize] = useState(c.batchSize);
  const [busy, setBusy] = useState(false);
  const [approveOpen, setApproveOpen] = useState(false);
  const [confirmCount, setConfirmCount] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const dirty = body !== c.body || testMode !== c.testMode || testNumbers !== c.testNumbers.join(", ") || segmentId !== (c.segmentId ?? "") || batchSize !== c.batchSize;
  const check = useMemo(() => checkSmsBody(body, c.clientName), [body, c.clientName]);
  const preview = personalise(body, {
    first_name: c.sampleRecipient?.first_name ?? "Alex", business_name: c.clientName,
    previous_service: c.sampleRecipient?.previous_service ?? "boiler service", next_service_due: c.sampleRecipient?.next_service_due ?? null,
  });
  const recipients = c.testMode ? Math.min(c.audience.eligible, c.testNumbers.length) : c.audience.eligible;
  const stepIdx = STEP_INDEX[c.state] ?? 0;

  async function run(p: Promise<Result>, success: string) {
    setBusy(true);
    const res = await p;
    setBusy(false);
    if (!res.ok) {
      toast({ tone: "error", title: "Not done", description: res.message });
      if (res.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return false;
    }
    toast({ tone: "success", title: success });
    router.refresh();
    return true;
  }

  const save = () => run(updateSmsCampaignAction(c.id, {
    body, testMode, segmentId: segmentId || null, batchSize,
    testNumbers: testNumbers.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean),
  }), c.approved ? "Saved — approval cleared, review again" : "Saved");

  return (
    <>
      {/* Status and safety banner */}
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Badge tone={STATE_TONES[c.state]}>{SMS_STATE_LABELS[c.state]}</Badge>
        {c.testMode && <Badge tone="violet">Test mode</Badge>}
        {c.approved && <Badge tone="teal">Approved{c.approvedCount != null ? ` for ${formatNumber(c.approvedCount)}` : ""}</Badge>}
        <Badge tone={switches.sendEnabled ? "rose" : "slate"}>{switches.sendEnabled ? "Live sending switched on" : "Simulation only — no texts can be sent"}</Badge>
      </div>

      {(c.state === "uncertain" || c.pausedReason) && (
        <div role="alert" className="mb-6 flex gap-3 rounded-2xl border border-[#f6cbc7] bg-[#fdeeee] p-4 text-sm text-[#912018]">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">{c.state === "uncertain" ? "A batch could not be confirmed" : "Paused"}</p>
            <p className="mt-0.5">{c.pausedReason ?? "Check the SMS phone's sent messages before doing anything else. Uncertain batches are never resent automatically."}</p>
          </div>
        </div>
      )}

      {/* Stepper */}
      <ol className="mb-6 grid grid-cols-5 gap-1.5 text-center text-[11px] font-semibold sm:text-xs" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s.state} aria-current={i === stepIdx ? "step" : undefined}
            className={`rounded-lg px-1 py-2 ${i < stepIdx ? "bg-brand/10 text-brand" : i === stepIdx ? "bg-brand text-white" : "bg-canvas text-muted"}`}>
            {s.label}
          </li>
        ))}
      </ol>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Message" description={`Sent as ${c.clientName}. Placeholders: ${SMS_PLACEHOLDERS.map((p) => `{${p}}`).join(" ")}`} icon={<Send className="size-[18px]" />} />
            <CardBody className="space-y-4">
              <Field id={`${id}-b`} label="SMS text" required hint={`Say who it's from and include opt-out wording, e.g. "${DEFAULT_OPT_OUT}"`}>
                <Textarea id={`${id}-b`} value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={1000} disabled={!editable} />
              </Field>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="rounded-full bg-canvas px-2.5 py-1 text-navy">Longest likely message: {check.estimate.units} {check.estimate.encoding === "GSM-7" ? "characters" : "Unicode units"} · {check.estimate.segments} {check.estimate.segments === 1 ? "part" : "parts"}</span>
                {check.asWritten.encoding === "UCS-2" && editable && (
                  <button type="button" className="rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 hover:underline" onClick={() => setBody(toGsmFriendly(body))}>
                    Replace smart quotes and dashes
                  </button>
                )}
                {editable && !/\bstop\b/i.test(body) && (
                  <button type="button" className="rounded-full bg-canvas px-2.5 py-1 font-semibold text-brand hover:underline" onClick={() => setBody(`${body.trimEnd()} ${DEFAULT_OPT_OUT}`.trim())}>
                    Add opt-out wording
                  </button>
                )}
              </div>
              {check.problems.length > 0 && (
                <ul className="space-y-1.5 text-sm" aria-label="Message checks">
                  {check.problems.map((p) => (
                    <li key={p.code} className={`flex gap-2 ${p.severity === "block" ? "text-[#912018]" : "text-amber-800"}`}>
                      {p.severity === "block" ? <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />}
                      {p.message}
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Audience" description="Only customers confirmed for SMS marketing with a mobile and no opt-out can be texted." icon={<Users className="size-[18px]" />} />
            <CardBody className="space-y-4 text-sm">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id={`${id}-s`} label="Segment">
                  <Select id={`${id}-s`} value={segmentId} onChange={(e) => setSegmentId(e.target.value)} disabled={!editable}>
                    <option value="">All customers of {c.clientName}</option>
                    {c.segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                </Field>
                <Field id={`${id}-bs`} label="Batch size" hint={`Server limit ${switches.batchSize}; daily limit ${switches.dailyLimit}.`}>
                  <Input id={`${id}-bs`} type="number" min={1} max={100} value={batchSize} onChange={(e) => setBatchSize(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} disabled={!editable} />
                </Field>
              </div>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Stat label="Customers in scope" value={c.audience.total} />
                <Stat label="Eligible for SMS" value={c.audience.eligible} strong />
                <Stat label="Excluded" value={c.audience.total - c.audience.eligible} />
              </dl>
              {Object.keys(c.audience.excluded).length > 0 && (
                <ul className="space-y-1 text-xs text-muted">
                  {Object.entries(c.audience.excluded).map(([k, n]) => <li key={k} className="flex justify-between gap-2"><span>{EXCLUSION_LABELS[k] ?? k}</span><span className="font-semibold text-navy">{formatNumber(n)}</span></li>)}
                </ul>
              )}
              <fieldset className="space-y-3 rounded-xl border border-line p-3">
                <legend className="px-1 text-xs font-semibold text-navy">Test mode</legend>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} disabled={!editable} />
                  <span>Only text eligible customers whose number is listed below (use your own team&apos;s numbers, recorded as customers with SMS consent).</span>
                </label>
                {testMode && (
                  <Field id={`${id}-tn`} label="Test numbers" hint="Up to 5 mobiles, separated by commas.">
                    <Input id={`${id}-tn`} value={testNumbers} onChange={(e) => setTestNumbers(e.target.value)} inputMode="tel" disabled={!editable} />
                  </Field>
                )}
              </fieldset>
            </CardBody>
          </Card>

          {editable && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={save} loading={busy} disabled={!dirty}>Save changes</Button>
              {c.state === "draft" && <Button variant="secondary" disabled={dirty || busy} onClick={() => run(moveSmsCampaignAction(c.id, "audience"), "Moved to Audience")}>Next: audience</Button>}
              {c.state === "audience" && <Button variant="secondary" disabled={dirty || busy} onClick={() => run(moveSmsCampaignAction(c.id, "review"), "Ready for review")}>Next: review</Button>}
              {["review", "paused", "failed"].includes(c.state) && (
                <Button variant="secondary" disabled={dirty || busy || !check.canSubmit || c.audience.eligible === 0} onClick={() => run(moveSmsCampaignAction(c.id, "approval"), "Submitted for approval")}>Submit for approval</Button>
              )}
              <Button variant="ghost" onClick={() => setCancelOpen(true)} disabled={busy}>Cancel campaign</Button>
            </div>
          )}

          {c.state === "approval" && (
            <Card>
              <CardHeader title="Approval" icon={<ShieldCheck className="size-[18px]" />} />
              <CardBody className="space-y-3 text-sm">
                {c.approved ? (
                  <p className="flex items-center gap-2 text-[#0e7a5f]"><CheckCircle2 className="size-4" aria-hidden /> Approved {c.approvedAt ? formatDateTime(c.approvedAt) : ""} for {formatNumber(c.approvedCount ?? 0)} recipient(s). Any change clears this approval.</p>
                ) : c.isAdmin ? (
                  <>
                    <p>Approve this exact message for <strong>{formatNumber(recipients)}</strong> recipient(s){c.testMode ? " (test mode)" : ""}.</p>
                    <Button onClick={() => { setConfirmCount(""); setApproveOpen(true); }} disabled={busy || recipients === 0}>Approve…</Button>
                  </>
                ) : (
                  <p className="text-muted">Waiting for an owner or admin to approve.</p>
                )}
              </CardBody>
            </Card>
          )}

          <SmsReconcilePanel c={c} />
          <SmsSchedulePanel c={c} />

          {(c.approved || c.batches.length > 0) && (
            <Card>
              <CardHeader title="Batches" description="Accepted by the phone gateway is not the same as delivered." icon={<FlaskConical className="size-[18px]" />} />
              <CardBody className="space-y-4 text-sm">
                {c.approved && c.canManage && !["uncertain", "completed", "cancelled"].includes(c.state) && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button onClick={async () => {
                      setBusy(true);
                      const r = await runSmsBatchAction(c.id);
                      setBusy(false);
                      if (!r.ok) { toast({ tone: "error", title: "Batch not run", description: r.message }); return; }
                      const d = r.data;
                      toast({ tone: d.outcome === "uncertain" ? "error" : "success", title: d.outcome === "done" ? "Everyone has been included" : `Batch ${d.outcome}${d.simulation ? " (simulation — nothing sent)" : ""}`, description: d.recipients ? `${d.recipients} recipient(s).` : undefined });
                      router.refresh();
                    }} loading={busy} icon={<FlaskConical className="size-4" aria-hidden />}>
                      {switches.sendEnabled ? "Send next batch" : "Run next batch (simulation)"}
                    </Button>
                    {["queued", "sending"].includes(c.state) && (
                      <Button variant="secondary" icon={<Pause className="size-4" aria-hidden />} onClick={() => run(moveSmsCampaignAction(c.id, "paused"), "Paused")} disabled={busy}>Pause</Button>
                    )}
                  </div>
                )}
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Stat label="Messages" value={c.delivery.total} />
                  <Stat label="Delivered" value={c.delivery.delivered} />
                  <Stat label="Failed" value={c.delivery.failed} />
                  <Stat label="Uncertain" value={c.delivery.uncertain} />
                </dl>
                {c.batches.length === 0 ? <p className="text-muted">No batches yet.</p> : (
                  <ul className="divide-y divide-line">
                    {c.batches.map((b) => (
                      <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="font-medium text-navy">Batch {b.batchNo}{b.simulation ? " · simulation" : ""}</span>
                        <span className="text-xs text-muted">{formatNumber(b.recipientCount)} recipient(s) · {b.status} · {formatDateTime(b.preparedAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardBody>
            </Card>
          )}
        </div>

        <aside className="min-w-0 space-y-3 xl:sticky xl:top-6 xl:self-start">
          <SmsPhonePreview text={preview} sender={c.clientName} />
          <p className="text-center text-xs text-muted">Preview with {c.sampleRecipient ? "an eligible customer's" : "example"} details.</p>
        </aside>
      </div>

      <ConfirmDialog
        open={approveOpen}
        title="Approve this SMS campaign?"
        description={<>This approves the message exactly as shown for <strong>{formatNumber(recipients)}</strong> recipient(s). Type the number to confirm. {switches.sendEnabled ? "Batches will be SENT." : "Sending is switched off, so batches run as simulations."}</>}
        confirmLabel="Approve"
        loading={busy}
        confirmDisabled={Number(confirmCount) !== recipients}
        onCancel={() => setApproveOpen(false)}
        onConfirm={async () => { const ok = await run(approveSmsCampaignAction(c.id, Number(confirmCount)), "Approved"); if (ok) setApproveOpen(false); }}
      >
        <Field id={`${id}-cc`} label="Number of recipients" required>
          <Input id={`${id}-cc`} inputMode="numeric" value={confirmCount} onChange={(e) => setConfirmCount(e.target.value.replace(/\D/g, ""))} autoComplete="off" />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={cancelOpen}
        title="Cancel this SMS campaign?"
        description="A cancelled campaign can't be restarted. Nothing already recorded is deleted."
        confirmLabel="Cancel campaign"
        confirmVariant="danger"
        loading={busy}
        onCancel={() => setCancelOpen(false)}
        onConfirm={async () => { const ok = await run(moveSmsCampaignAction(c.id, "cancelled"), "Cancelled"); if (ok) setCancelOpen(false); }}
      />
    </>
  );
}

function Stat({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="rounded-xl bg-canvas px-3 py-2">
      <dt className="text-[11px] font-semibold text-muted">{label}</dt>
      <dd className={`text-lg ${strong ? "font-bold text-brand" : "font-semibold text-navy"}`}>{formatNumber(value)}</dd>
    </div>
  );
}
