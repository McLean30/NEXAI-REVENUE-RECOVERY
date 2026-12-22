"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { recheckReplyAction, reconcileReplyAction } from "@/lib/actions/conversations";

/** Owner/admin: settle an uncertain reply after checking the mailbox's Sent Items or the phone. Never resends. */
export function ReconcilePanel({ draftId, conversationId, channel }: { draftId: string; conversationId: string; channel: "email" | "sms" }) {
  const { run, pending, error } = useAction();
  const [note, setNote] = useState("");
  return (
    <div role="alert" className="mt-2 rounded-xl bg-[#fde8e6] p-3 text-sm text-[#9f1c13]">
      <p className="font-semibold">A reply&apos;s outcome is uncertain. It will not be resent automatically.</p>
      <p className="text-xs">Check {channel === "email" ? "the Microsoft 365 mailbox's Sent Items" : "the SMS phone's sent messages"}, then record what you found.</p>
      {channel === "email" && (
        <p className="mt-1 text-xs">NRR also re-reads the original Make execution a few times (read-only; it never sends again).{" "}
          <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => recheckReplyAction({ draftId, conversationId }), { success: (r) => r.message })}>Recheck now</Button></p>
      )}
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="min-w-48 flex-1 text-xs font-semibold">How you checked<input className="mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm text-ink" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <Button size="sm" loading={pending} disabled={note.trim().length < 5} onClick={() => run(() => reconcileReplyAction({ draftId, conversationId, result: "sent", note }), { success: "Recorded as sent" })}>It was sent</Button>
        <Button size="sm" variant="secondary" loading={pending} disabled={note.trim().length < 5} onClick={() => run(() => reconcileReplyAction({ draftId, conversationId, result: "not_sent", note }), { success: "Recorded as not sent" })}>It wasn&apos;t sent</Button>
      </div>
      {error && <p className="mt-1 text-xs">{error}</p>}
    </div>
  );
}
