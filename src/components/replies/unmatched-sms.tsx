"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { assignInboundSmsAction, dismissInboundSmsAction } from "@/lib/actions/sms";
import type { UnmatchedSms } from "@/lib/data/sms";
import { formatDateTime } from "@/lib/format";

/** Owner/admin-only queue: SMS replies that more than one client could own. Never guessed. */
export function UnmatchedSmsQueue({ items }: { items: UnmatchedSms[] }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (items.length === 0) return null;
  async function run(id: string, p: Promise<{ ok: boolean; message?: string }>, success: string) {
    setBusy(id);
    const r = await p;
    setBusy(null);
    if (!r.ok) { toast({ tone: "error", title: "Not done", description: r.message }); return; }
    toast({ tone: "success", title: success });
    router.refresh();
  }
  return (
    <Card className="mb-6" data-testid="unmatched-sms">
      <CardHeader title={`Unmatched SMS (${items.length})`} description="More than one client texted these numbers recently, so they weren't assigned automatically. Only owners and admins see this list." icon={<MessageSquareWarning className="size-[18px]" />} />
      <CardBody>
        <ul className="divide-y divide-line">
          {items.map((m) => (
            <li key={m.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span className="font-semibold text-navy">{m.sender}</span><span>· {formatDateTime(m.receivedAt)}</span>
                {m.safetyEmergency && <Badge tone="rose">Possible safety emergency</Badge>}
                {m.optOut !== "none" && <Badge tone="amber">{m.optOut === "clear" ? "Opt-out" : "Possible opt-out"}</Badge>}
              </div>
              <p className="text-sm whitespace-pre-line text-ink [overflow-wrap:anywhere]">{m.body}</p>
              <div className="flex flex-wrap gap-2">
                {m.candidates.map((c) => (
                  <Button key={c.id} size="sm" variant="secondary" loading={busy === m.id} onClick={() => run(m.id, assignInboundSmsAction(m.id, c.id), `Assigned to ${c.name}`)}>Belongs to {c.name}</Button>
                ))}
                <Button size="sm" variant="ghost" disabled={busy === m.id} onClick={() => run(m.id, dismissInboundSmsAction(m.id), "Marked as reviewed")}>Not a customer reply</Button>
              </div>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
