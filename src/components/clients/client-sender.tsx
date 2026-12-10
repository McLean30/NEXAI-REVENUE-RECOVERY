"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { setClientSenderAction } from "@/lib/actions/campaign-delivery";

/**
 * Client page: the client's own campaign sender (a sender verified in Brevo for
 * this client's domain). Live campaigns are sent from it; it can belong to one
 * client only. Owner/admin set it; Brevo is checked when a draft is created and
 * again before sending.
 */
export function ClientSenderCard({ clientId, name, email, canManage }: { clientId: string; name: string | null; email: string | null; canManage: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const ids = { name: useId(), email: useId() };
  const [editing, setEditing] = useState(false);
  const [n, setN] = useState(name ?? "");
  const [e, setE] = useState(email ?? "");
  const [busy, setBusy] = useState(false);

  async function save(clear = false) {
    setBusy(true);
    const r = await setClientSenderAction({ clientId, name: clear ? "" : n, email: clear ? "" : e });
    setBusy(false);
    if (!r.ok) { toast({ tone: "error", title: "Sender not saved", description: r.message }); return; }
    toast({ tone: "success", title: clear ? "Sender removed" : "Sender saved", description: "Approvals of this client's unsent campaigns were withdrawn." });
    setEditing(false);
    router.refresh();
  }

  return (
    <Card data-testid="client-sender">
      <CardHeader title="Campaign sender" description="The client's own sender, verified in Brevo. Live campaigns are sent from this address." icon={<Send className="size-[18px]" />}
        action={email ? <Badge tone="teal">Set</Badge> : <Badge tone="amber">Not set</Badge>} />
      <CardBody className="space-y-3">
        {!editing ? (
          <>
            <p className="text-sm [overflow-wrap:anywhere]" data-testid="client-sender-value">{email ? `${name} <${email}>` : "No sender yet. Live campaigns for this client can't be prepared until one is set."}</p>
            {canManage && <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{email ? "Change sender" : "Set sender"}</Button>}
          </>
        ) : (
          <>
            <Field id={ids.name} label="Sender name"><Input id={ids.name} value={n} maxLength={70} onChange={(x) => setN(x.target.value)} placeholder="e.g. Example Plumbing" /></Field>
            <Field id={ids.email} label="Sender email (verified in Brevo)"><Input id={ids.email} type="email" value={e} maxLength={254} onChange={(x) => setE(x.target.value)} placeholder="e.g. hello@exampleplumbing.co.uk" /></Field>
            <p className="text-xs text-muted">Use an address on the client&rsquo;s own domain that is verified as a sender in Brevo. Changing it withdraws approvals of unsent campaigns.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" loading={busy} disabled={!n.trim() || !e.trim()} onClick={() => save()}>Save sender</Button>
              {email && <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(true)}>Remove</Button>}
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setN(name ?? ""); setE(email ?? ""); }}>Cancel</Button>
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}
