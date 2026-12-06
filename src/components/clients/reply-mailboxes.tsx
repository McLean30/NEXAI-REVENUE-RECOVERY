"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, Inbox, Pause, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";
import { changeReplyMailboxAction, registerReplyMailboxAction } from "@/lib/actions/reply-mailboxes";
import type { ReplyMailbox } from "@/lib/replies/mailboxes";

type Change = "active" | "paused" | "retired" | "rotate";
const CHANGE_TEXT: Record<Change, { title: string; body: string; label: string; done: string }> = {
  active: { title: "Resume capture", body: "Copies forwarded from this mailbox will be captured again.", label: "Resume", done: "Capture resumed" },
  paused: { title: "Pause capture", body: "Copies forwarded from this mailbox are refused (nothing is stored) until you resume. The client still receives every reply.", label: "Pause", done: "Capture paused" },
  retired: { title: "Retire mailbox", body: "Its forwarding address stops routing. Anything still forwarded to it is kept as unmatched for an admin. This can't be undone; register the mailbox again if needed.", label: "Retire", done: "Mailbox retired" },
  rotate: { title: "Issue a new forwarding address", body: "Use this if the forwarding address was shared by mistake. The old address stops routing immediately; update the client's forwarding rule to the new one.", label: "Issue new address", done: "New forwarding address issued" },
};

/**
 * Client page: the client's campaign reply mailboxes. Each one gets a secret
 * forwarding address; a copy of every reply forwarded there is routed to this
 * client only. Owner/admin manage; other staff see the mailboxes only.
 */
export function ReplyMailboxesCard({ clientId, mailboxes, canManage, captureConfigured }: {
  clientId: string; mailboxes: ReplyMailbox[]; canManage: boolean; captureConfigured: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("Campaign replies");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ mailbox: ReplyMailbox; change: Change } | null>(null);

  async function register() {
    setBusy(true);
    const r = await registerReplyMailboxAction({ clientId, label, replyAddress: address }).catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached." }));
    setBusy(false);
    if (!r.ok) return toast({ tone: "error", title: "Not registered", description: r.message });
    toast({ tone: "success", title: "Reply mailbox registered", description: "Set up the forwarding rule shown below in the client's mailbox." });
    setAdding(false); setAddress("");
    router.refresh();
  }

  async function applyChange() {
    if (!pending) return;
    setBusy(true);
    const r = await changeReplyMailboxAction({ clientId, mailboxId: pending.mailbox.id, change: pending.change }).catch(() => ({ ok: false as const, code: "network", message: "The server couldn't be reached." }));
    setBusy(false);
    if (!r.ok) return toast({ tone: "error", title: "Not changed", description: r.message });
    toast({ tone: "success", title: CHANGE_TEXT[pending.change].done });
    setPending(null);
    router.refresh();
  }

  return (
    <Card data-testid="reply-mailboxes">
      <CardHeader
        title="Campaign reply mailboxes"
        description="The client's own reply address. They receive every reply as normal; with their permission a copy is forwarded to Nexai for tracking."
        icon={<Inbox className="size-[18px]" />}
        action={canManage && !adding ? <Button size="sm" variant="secondary" onClick={() => setAdding(true)} icon={<Plus className="size-4" aria-hidden />}>Add mailbox</Button> : undefined}
      />
      <CardBody className="space-y-4">
        {canManage && !captureConfigured && (
          <p className="rounded-xl bg-[#fff6e5] p-3 text-xs text-[#6b3a00]">The central capture address isn&rsquo;t configured yet (NRR_REPLY_CAPTURE_ADDRESS), so forwarding addresses can&rsquo;t be shown.</p>
        )}
        {adding && (
          <div className="space-y-3 rounded-xl border border-line p-4" data-testid="add-mailbox">
            <div>
              <label htmlFor={`${id}-label`} className="text-sm font-semibold text-navy">Label</label>
              <input id={`${id}-label`} value={label} onChange={(e) => setLabel(e.target.value.slice(0, 100))}
                className="mt-1 block min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
            </div>
            <div>
              <label htmlFor={`${id}-addr`} className="text-sm font-semibold text-navy">Client&rsquo;s reply mailbox address</label>
              <input id={`${id}-addr`} type="email" value={address} onChange={(e) => setAddress(e.target.value.slice(0, 254))} placeholder="replies@theirdomain.co.uk" autoComplete="off"
                className="mt-1 block min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
              <p className="mt-1 text-xs text-muted">A mailbox on the client&rsquo;s own domain, used as the campaign&rsquo;s reply-to address.</p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Button onClick={register} loading={busy} disabled={!label.trim() || !address.includes("@")}>Register</Button>
              <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {mailboxes.length === 0 ? (
          <p className="text-sm text-muted">No reply mailbox registered. Replies can still be pasted in on Replies &amp; Leads.</p>
        ) : (
          <ul className="divide-y divide-line">
            {mailboxes.map((m) => (
              <li key={m.id} className="space-y-2 py-3 first:pt-0 last:pb-0" data-testid="mailbox-row">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-navy">{m.label}</span>
                  <Badge tone={m.status === "active" ? "teal" : "amber"}>{m.status === "active" ? "Capturing" : "Paused"}</Badge>
                </div>
                <p className="text-sm text-ink break-all">{m.replyAddress}</p>
                <p className="text-xs text-muted">{m.lastMessageAt ? `Last captured reply ${formatDateTime(m.lastMessageAt)}` : "No replies captured yet"}</p>
                {m.forwardingAddress && (
                  <div className="rounded-xl bg-canvas p-3 text-xs text-ink">
                    <p className="font-semibold text-navy">Forward a copy of every reply to:</p>
                    <p className="mt-1 flex items-center gap-2 break-all font-mono text-[13px]" data-testid="forwarding-address">
                      {m.forwardingAddress}
                      <button type="button" aria-label="Copy forwarding address" className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white"
                        onClick={() => { void navigator.clipboard?.writeText(m.forwardingAddress ?? ""); toast({ tone: "success", title: "Copied" }); }}>
                        <Copy className="size-3.5" aria-hidden />
                      </button>
                    </p>
                    <p className="mt-1 text-muted">Keep it private: it routes messages to this client. The original To address must still show {m.replyAddress}.</p>
                  </div>
                )}
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    {m.status === "active"
                      ? <Button size="sm" variant="secondary" icon={<Pause className="size-4" aria-hidden />} onClick={() => setPending({ mailbox: m, change: "paused" })}>Pause</Button>
                      : <Button size="sm" variant="secondary" icon={<Play className="size-4" aria-hidden />} onClick={() => setPending({ mailbox: m, change: "active" })}>Resume</Button>}
                    <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" aria-hidden />} onClick={() => setPending({ mailbox: m, change: "rotate" })}>New address</Button>
                    <Button size="sm" variant="danger" icon={<Trash2 className="size-4" aria-hidden />} onClick={() => setPending({ mailbox: m, change: "retired" })}>Retire</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardBody>
      <ConfirmDialog
        open={pending !== null}
        title={pending ? `${CHANGE_TEXT[pending.change].title}: ${pending.mailbox.replyAddress}` : ""}
        description={pending ? CHANGE_TEXT[pending.change].body : ""}
        confirmLabel={pending ? CHANGE_TEXT[pending.change].label : ""}
        confirmVariant={pending?.change === "retired" ? "danger" : "primary"}
        loading={busy}
        onCancel={() => setPending(null)}
        onConfirm={applyChange}
      />
    </Card>
  );
}
