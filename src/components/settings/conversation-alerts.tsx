"use client";

import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { saveAlertPreferencesAction } from "@/lib/actions/conversations";
import type { AlertPreferences } from "@/lib/data/conversations";

type Toggle = "sms_reply" | "high_intent" | "callback" | "urgent_review" | "handover_issue" | "send_failed" | "device_problem" | "campaign_failed" | "daily_summary";
const LABELS: Record<Toggle, string> = {
  sms_reply: "SMS replies", high_intent: "High-intent enquiries (price, appointment, interested)", callback: "Callback requests",
  urgent_review: "Urgent reviews (possible emergency, complaint, opt-out)", handover_issue: "Handover updates and issues", send_failed: "Failed or uncertain sends",
  device_problem: "SMS phone problems (owners/admins)", campaign_failed: "Failed campaigns (owners/admins)", daily_summary: "Morning summary (counts only)",
};

/** Per-person alert choices for conversations. Alerts are generic on the lock screen and are MOCKED in this build. */
export function ConversationAlertsSettings({ prefs, recent }: { prefs: AlertPreferences; recent: { id: string; kind: string; title: string; body: string; url: string; status: string; createdAt: string }[] }) {
  const { run, pending } = useAction();
  const [p, setP] = useState(prefs);
  return (
    <Card id="conversation-alerts" className="scroll-mt-24">
      <CardHeader icon={<Bell className="size-5" />} title="Conversation alerts" description="Choose which conversation events alert you. Lock-screen text is always generic: no names, numbers or message text. Alerts are queued here and pushed only when live push is switched on by an owner." />
      <CardBody className="space-y-4">
        <ul className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(LABELS) as Toggle[]).map((k) => (
            <li key={k}><label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.checked })} />{LABELS[k]}</label></li>
          ))}
        </ul>
        <fieldset className="flex flex-wrap items-end gap-3 text-sm">
          <legend className="mb-1 text-sm font-semibold text-navy">Quiet hours (UK time; urgent reviews still come through)</legend>
          <label className="text-xs font-semibold text-muted">From
            <select className="mt-1 block rounded-xl border border-line px-3 py-2 text-sm" value={p.quiet_start_hour ?? ""} onChange={(e) => setP({ ...p, quiet_start_hour: e.target.value === "" ? null : Number(e.target.value) })}>
              <option value="">Off</option>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></label>
          <label className="text-xs font-semibold text-muted">Until
            <select className="mt-1 block rounded-xl border border-line px-3 py-2 text-sm" value={p.quiet_end_hour ?? ""} onChange={(e) => setP({ ...p, quiet_end_hour: e.target.value === "" ? null : Number(e.target.value) })}>
              <option value="">Off</option>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></label>
        </fieldset>
        <Button loading={pending} onClick={() => run(() => saveAlertPreferencesAction(p), { success: "Alert settings saved" })}>Save alert settings</Button>
        {recent.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-navy">Recent alerts (simulated)</h3>
            <ul className="mt-1 divide-y divide-line text-sm">{recent.map((r) => (
              <li key={r.id} className="flex flex-wrap gap-2 py-1.5"><span className="font-semibold">{r.title}</span><span className="text-muted">{r.body}</span>
                <a className="ml-auto text-brand underline" href={r.url}>Open</a></li>))}</ul>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
