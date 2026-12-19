"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { CalendarClock, ClipboardCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { resolveUncertainBatchAction, runDueScheduleAction, scheduleSmsCampaignAction, setSmsScheduleStatusAction } from "@/lib/actions/sms";
import type { SmsCampaignDetail } from "@/lib/data/sms";
import { formatDateTime } from "@/lib/format";

type Act = Promise<{ ok: true; data?: unknown } | { ok: false; code: string; message: string }>;

const STATUS_LABEL: Record<string, string> = {
  scheduled: "Scheduled", paused: "Paused", running: "Running", completed: "Completed", cancelled: "Cancelled", skipped: "Skipped", failed: "Failed",
};

/** Scheduling foundations: a persistent job per campaign. Nothing runs automatically. */
export function SmsSchedulePanel({ c }: { c: SmsCampaignDetail }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState(false);
  const active = c.schedules.find((s) => ["scheduled", "paused", "running"].includes(s.status));
  async function run(p: Act, success: string) {
    setBusy(true);
    const r = await p;
    setBusy(false);
    if (!r.ok) { toast({ tone: "error", title: "Not done", description: r.message }); return; }
    toast({ tone: "success", title: success });
    router.refresh();
  }
  if (!c.approved && c.schedules.length === 0) return null;
  return (
    <Card>
      <CardHeader title="Schedule" description="A scheduled job re-checks approval, eligibility, opt-outs, phone health and limits when it runs. Nothing runs automatically yet." icon={<CalendarClock className="size-[18px]" />} />
      <CardBody className="space-y-4 text-sm">
        {active ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-3">
            <span><Badge tone={active.status === "paused" ? "amber" : "sky"}>{STATUS_LABEL[active.status]}</Badge> <span className="ml-1 text-navy">{formatDateTime(active.runAt)}</span></span>
            {c.canManage && (
              <span className="flex flex-wrap gap-2">
                {active.status === "scheduled" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(setSmsScheduleStatusAction(active.id, "pause", c.id), "Schedule paused")}>Pause</Button>}
                {active.status === "paused" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(setSmsScheduleStatusAction(active.id, "resume", c.id), "Schedule resumed")}>Resume</Button>}
                {active.status !== "running" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(setSmsScheduleStatusAction(active.id, "cancel", c.id), "Schedule cancelled")}>Cancel</Button>}
                {c.isAdmin && active.status === "scheduled" && Date.parse(active.runAt) <= Date.now() && (
                  <Button size="sm" disabled={busy} onClick={() => run(runDueScheduleAction(active.id, c.id), "Scheduled job run")}>Run due job now</Button>
                )}
              </span>
            )}
          </div>
        ) : c.approved && c.canManage ? (
          <form className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void run(scheduleSmsCampaignAction(c.id, new Date(at).toISOString()), "Scheduled"); }}>
            <Field id={`${id}-at`} label="Send at (your local time)" required className="flex-1">
              <Input id={`${id}-at`} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} required />
            </Field>
            <Button type="submit" variant="secondary" loading={busy} disabled={!at}>Schedule</Button>
          </form>
        ) : null}
        {c.schedules.filter((s) => s !== active).length > 0 && (
          <ul className="divide-y divide-line text-xs text-muted">
            {c.schedules.filter((s) => s !== active).map((s) => (
              <li key={s.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                <span>{formatDateTime(s.runAt)}</span>
                <span>{STATUS_LABEL[s.status] ?? s.status}{s.lastResult && typeof s.lastResult.reason === "string" ? ` · ${String(s.lastResult.reason).replace(/_/g, " ")}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

/** Owner/admin reconciliation of recipients whose outcome the gateway didn't confirm. */
export function SmsReconcilePanel({ c }: { c: SmsCampaignDetail }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [choice, setChoice] = useState<Record<string, "" | "sent_confirmed" | "not_sent">>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!c.isAdmin || c.uncertain.length === 0) return null;
  const batches = [...new Set(c.uncertain.map((u) => u.batchId))];
  return (
    <Card>
      <CardHeader title="Reconcile uncertain recipients" description="Check the SMS phone's sent messages, then record what really happened. Nothing is resent automatically." icon={<ClipboardCheck className="size-[18px]" />} />
      <CardBody className="space-y-4 text-sm">
        {batches.map((b) => {
          const rows = c.uncertain.filter((u) => u.batchId === b);
          const complete = rows.every((r) => choice[r.messageId]);
          return (
            <form key={b} className="space-y-3" onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              const r = await resolveUncertainBatchAction(b, rows.map((x) => ({ messageId: x.messageId, status: choice[x.messageId] })), note, c.id);
              setBusy(false);
              if (!r.ok) { toast({ tone: "error", title: "Not saved", description: r.message }); return; }
              toast({ tone: "success", title: "Reconciled", description: r.data.remaining ? `${r.data.remaining} still uncertain.` : "The campaign is paused for review." });
              router.refresh();
            }}>
              <ul className="divide-y divide-line">
                {rows.map((r) => (
                  <li key={r.messageId} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
                    <span className="text-navy">{r.firstName ?? "Customer"} · {r.phoneMasked}</span>
                    <label className="sr-only" htmlFor={`${id}-${r.messageId}`}>Outcome for {r.firstName ?? "customer"}</label>
                    <Select id={`${id}-${r.messageId}`} value={choice[r.messageId] ?? ""} onChange={(e) => setChoice((x) => ({ ...x, [r.messageId]: e.target.value as "sent_confirmed" | "not_sent" }))} className="sm:w-56">
                      <option value="">Choose…</option>
                      <option value="sent_confirmed">Sent (seen on the phone)</option>
                      <option value="not_sent">Not sent</option>
                    </Select>
                  </li>
                ))}
              </ul>
              <Field id={`${id}-note-${b}`} label="How did you check?" required hint="At least 10 characters, e.g. 'Checked Textbee sent folder at 10:42'.">
                <Input id={`${id}-note-${b}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
              </Field>
              <Button type="submit" loading={busy} disabled={!complete || note.trim().length < 10}>Save reconciliation</Button>
            </form>
          );
        })}
      </CardBody>
    </Card>
  );
}
