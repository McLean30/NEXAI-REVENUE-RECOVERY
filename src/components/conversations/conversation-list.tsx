import Link from "next/link";
import { Bell, Inbox } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import type { ConversationListItem } from "@/lib/data/conversations";
import { ChannelBadge, ClassificationBadge, PriorityBadge, ReviewFlag, when } from "./shared";

/** Responsive conversation list. Each row links to its thread; unread rows are bold with a dot. */
export function ConversationList({ items, activeId, compact = false, query = "" }: { items: ConversationListItem[]; activeId?: string; compact?: boolean; query?: string }) {
  if (!items.length) return <Card><EmptyState icon={<Inbox className="size-6" />} title="No conversations" description="Replies with a matched customer appear here, newest first." /></Card>;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card" aria-label="Conversations">
      {items.map((c) => (
        <li key={c.id}>
          <Link href={`/replies-leads/conversations/${c.id}${query}`} aria-current={c.id === activeId ? "page" : undefined}
            className={cn("block px-4 py-3 transition-colors hover:bg-ice/60 focus-visible:bg-ice", c.id === activeId && "bg-brand-50")}>
            <div className="flex items-start gap-2">
              <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", c.unread ? "bg-brand" : "bg-transparent")} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn("truncate text-sm text-navy", c.unread ? "font-bold" : "font-semibold")}>{c.customerName}</span>
                  {c.unread && <span className="sr-only">(unread)</span>}
                  <span className="text-xs text-muted">· {c.clientName}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted">{when(c.lastMessageAt)}</span>
                </div>
                {!compact && (c.subject || c.campaignName) && <p className="truncate text-xs text-muted">{c.subject ?? c.campaignName}</p>}
                <p className="mt-0.5 line-clamp-2 text-sm text-ink/80">{c.previewDirection === "outbound" ? "You: " : ""}{c.preview ?? "No messages"}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {c.channels.map((ch) => <ChannelBadge key={ch} channel={ch} />)}
                  {c.priority !== "normal" && <PriorityBadge priority={c.priority} />}
                  {!compact && <ClassificationBadge value={c.classification} />}
                  {c.needsReview && <ReviewFlag reason={compact ? null : c.reviewReason} />}
                  {c.handoverStatus === "handed_over" && <span className="text-xs font-semibold text-teal-700">Handed over</span>}
                  {!compact && c.nextAction && <span className="inline-flex items-center gap-1 text-xs text-muted"><Bell className="size-3" aria-hidden />{c.nextAction}{c.nextActionDue ? ` · ${when(c.nextActionDue)}` : ""}</span>}
                </div>
              </div>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const control = "rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:ring-4 focus:ring-brand/15 focus:outline-none";

/** Search and filters as a plain GET form: shareable URLs, works without JavaScript. */
export function ConversationFilters({ clients, values }: { clients: { id: string; name: string }[]; values: Record<string, string> }) {
  return (
    <form method="get" className="mb-4 grid gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end" role="search" aria-label="Filter conversations">
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted lg:w-60">Search<input className={control} name="q" defaultValue={values.q} placeholder="Name, email or number" /></label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Client
        <select className={control} name="client" defaultValue={values.client}><option value="">All clients</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Channel
        <select className={control} name="channel" defaultValue={values.channel}><option value="">Email and SMS</option><option value="email">Email</option><option value="sms">SMS</option></select></label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Priority
        <select className={control} name="priority" defaultValue={values.priority}><option value="">Any</option><option value="urgent">Urgent</option><option value="high">High</option><option value="normal">Normal</option><option value="low">Low</option></select></label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Owner
        <select className={control} name="owner" defaultValue={values.owner}><option value="">Anyone</option><option value="me">Me</option><option value="none">Unassigned</option></select></label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Status
        <select className={control} name="status" defaultValue={values.status}><option value="">Open and snoozed</option><option value="open">Open</option><option value="snoozed">Snoozed</option><option value="closed">Closed</option></select></label>
      <label className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="unread" value="1" defaultChecked={values.unread === "1"} className="size-4" />Unread only</label>
      <label className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="review" value="1" defaultChecked={values.review === "1"} className="size-4" />Needs review</label>
      <button type="submit" className="rounded-xl bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90">Apply</button>
    </form>
  );
}
