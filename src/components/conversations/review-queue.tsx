"use client";

import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { resolveReviewAction } from "@/lib/actions/conversations";
import type { ReviewItem } from "@/lib/data/conversations";

const REASONS: Record<string, string> = {
  shared_number: "Shared number: more than one client texted it", ambiguous_opt_out: "Possible STOP from a shared number", emergency: "Possible emergency from a shared number",
  unmatched_contact: "Reply not linked to a customer", uncertain_identity: "Uncertain identity", complaint: "Complaint",
};

/** Owner/admin only. Content here may belong to any client, so it is never shown elsewhere or sent to Atlas. */
export function ReviewQueue({ items }: { items: ReviewItem[] }) {
  if (!items.length) return <p className="rounded-2xl border border-line bg-surface p-6 text-sm text-muted">Nothing waiting for review.</p>;
  return <ul className="space-y-3">{items.map((i) => <Item key={i.id} item={i} />)}</ul>;
}

function Item({ item }: { item: ReviewItem }) {
  const { run, pending, error } = useAction();
  const [client, setClient] = useState(item.candidates[0]?.id ?? "");
  const [note, setNote] = useState("");
  return (
    <li className="rounded-2xl border border-line bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldAlert className="size-4 text-[#9f1c13]" aria-hidden />
        <span className="font-semibold text-navy">{REASONS[item.reason] ?? item.reason}</span>
        <Badge tone="slate">{item.channel.toUpperCase()}</Badge>
        {item.onHold && <Badge tone="rose">Number on hold for every client</Badge>}
        <Badge tone={item.status === "open" ? "amber" : "slate"}>{item.status}</Badge>
        <span className="ml-auto text-xs text-muted">{new Date(item.createdAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}</span>
      </div>
      {item.preview && <p className="mt-2 whitespace-pre-wrap rounded-xl bg-ice/60 p-3 text-sm">{item.preview}</p>}
      {item.detail && <p className="mt-1 text-xs text-muted">{item.detail}</p>}
      <p className="mt-1 text-xs text-muted">Candidate clients: {item.candidates.map((c) => c.name).join(", ") || "—"}</p>
      {item.status === "open" ? (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => e.preventDefault()}>
          {item.sourceKind === "inbound_sms" && item.candidates.length > 0 && (
            <label className="text-xs font-semibold text-muted">Belongs to
              <select className="mt-1 block rounded-xl border border-line px-3 py-2 text-sm" value={client} onChange={(e) => setClient(e.target.value)}>
                {item.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select></label>
          )}
          <label className="min-w-48 flex-1 text-xs font-semibold text-muted">Reason (recorded in the audit log)
            <input className="mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm" value={note} onChange={(e) => setNote(e.target.value)} minLength={3} required /></label>
          {item.sourceKind === "inbound_sms" && <Button size="sm" loading={pending} disabled={note.trim().length < 3 || !client}
            onClick={() => run(() => resolveReviewAction({ itemId: item.id, action: "assign", clientId: client, note }), { success: "Assigned" })}>Assign</Button>}
          <Button size="sm" variant="secondary" loading={pending} disabled={note.trim().length < 3}
            onClick={() => run(() => resolveReviewAction({ itemId: item.id, action: "dismiss", clientId: null, note }), { success: "Dismissed" })}>Dismiss</Button>
        </form>
      ) : <p className="mt-2 text-xs text-muted">Resolved: {item.resolutionNote}</p>}
      {error && <p role="alert" className="mt-1 text-sm text-[#b42318]">{error}</p>}
      {item.reason === "ambiguous_opt_out" && item.status === "open" && <p className="mt-2 text-xs text-[#9f1c13]">Until this is resolved, no text can be sent to this number for any client.</p>}
    </li>
  );
}
