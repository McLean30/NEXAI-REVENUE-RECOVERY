import Link from "next/link";
import type { NeedsAttention } from "@/lib/data/conversations";

/** Needs attention: one row of counts, each linking to where it's handled. Zero counts are hidden. */
export function NeedsAttentionStrip({ counts, isAdmin }: { counts: NeedsAttention; isAdmin: boolean }) {
  const items = [
    { n: counts.urgent_review, label: "urgent review", href: "/replies-leads/conversations?review=1", tone: "bg-[#fde8e6] text-[#9f1c13]" },
    { n: counts.unread, label: "unread", href: "/replies-leads/conversations?unread=1", tone: "bg-brand-50 text-navy" },
    { n: counts.callbacks_due, label: "callbacks/reminders due", href: "/replies-leads/conversations", tone: "bg-amber-50 text-amber-900" },
    { n: counts.replies_awaiting_approval, label: "replies awaiting approval", href: "/replies-leads/conversations", tone: "bg-ice text-navy" },
    { n: counts.send_problems, label: "failed or uncertain sends", href: "/replies-leads/conversations", tone: "bg-[#fde8e6] text-[#9f1c13]" },
    { n: counts.handover_overdue, label: "client updates overdue", href: "/replies-leads/conversations", tone: "bg-amber-50 text-amber-900" },
    { n: counts.followups_due, label: "follow-ups due", href: "/campaign-studio/follow-ups", tone: "bg-ice text-navy" },
    { n: counts.followups_held, label: "follow-ups held", href: "/campaign-studio/follow-ups", tone: "bg-ice text-navy" },
    ...(isAdmin ? [{ n: counts.review_queue, label: "in the review queue", href: "/replies-leads/review", tone: "bg-[#fde8e6] text-[#9f1c13]" }] : []),
  ].filter((i) => i.n > 0);
  if (!items.length) return null;
  return (
    <section aria-label="Needs attention" className="mb-4">
      <h2 className="sr-only">Needs attention</h2>
      <ul className="flex flex-wrap gap-2">
        {items.map((i) => (
          <li key={i.label}><Link href={i.href} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold ${i.tone} hover:opacity-90`}><span className="tabular-nums">{i.n}</span> {i.label}</Link></li>
        ))}
      </ul>
    </section>
  );
}
