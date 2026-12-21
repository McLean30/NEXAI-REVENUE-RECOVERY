"use client";

import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { saveAlertPreferencesAction } from "@/lib/actions/conversations";
import type { AlertPreferences } from "@/lib/data/conversations";

const LABELS: Record<keyof AlertPreferences, string> = {
  sms_reply: "SMS replies", high_intent: "High-intent enquiries (price, appointment, interested)", callback: "Callback requests",
  urgent_review: "Urgent reviews (possible emergency, complaint, opt-out)", handover_issue: "Handover issues", send_failed: "Failed or uncertain sends",
};

/** Per-person alert choices for conversations. Alerts are generic on the lock screen and are MOCKED in this build. */
export function ConversationAlertsSettings({ prefs, recent }: { prefs: AlertPreferences; recent: { id: string; kind: string; title: string; body: string; url: string; status: string; createdAt: string }[] }) {
  const { run, pending } = useAction();
  const [p, setP] = useState(prefs);
  return (
    <Card id="conversation-alerts" className="scroll-mt-24">
      <CardHeader icon={<Bell className="size-5" />} title="Conversation alerts" description="Choose which conversation events alert you. Lock-screen text is always generic: no names, numbers or message text. In this build alerts are simulated (queued, not pushed)." />
      <CardBody className="space-y-4">
        <ul className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(LABELS) as (keyof AlertPreferences)[]).map((k) => (
            <li key={k}><label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.checked })} />{LABELS[k]}</label></li>
          ))}
        </ul>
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
