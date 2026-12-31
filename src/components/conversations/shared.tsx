import Link from "next/link";
import { Mail, MessageSquare, ShieldAlert } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { segmentText } from "@/lib/conversations/render";
import { CLASSIFICATION_LABELS, isClassification } from "@/lib/conversations/classification";

/* Server-safe building blocks for conversations. Customer text is ALWAYS rendered as text. */

export function RepliesTabs({ active, isAdmin, reviewCount }: { active: "leads" | "conversations" | "review"; isAdmin: boolean; reviewCount?: number }) {
  const tabs = [
    { key: "conversations", href: "/replies-leads/conversations", label: "Conversations" },
    { key: "leads", href: "/replies-leads/leads", label: "Leads" },
    ...(isAdmin ? [{ key: "review", href: "/replies-leads/review", label: reviewCount ? `Review queue (${reviewCount})` : "Review queue" }] : []),
  ];
  return (
    <nav aria-label="Replies and leads" className="-mx-4 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-1 rounded-2xl border border-line bg-surface p-1 shadow-card">
        {tabs.map((t) => (
          <li key={t.key}>
            <Link href={t.href} aria-current={t.key === active ? "page" : undefined}
              className={cn("block rounded-xl px-3 py-2 text-sm font-semibold transition-colors", t.key === active ? "bg-navy text-white" : "text-muted hover:bg-ice hover:text-navy")}>
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function ChannelBadge({ channel }: { channel: "email" | "sms" }) {
  return channel === "sms"
    ? <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800"><MessageSquare className="size-3" aria-hidden />SMS</span>
    : <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800"><Mail className="size-3" aria-hidden />Email</span>;
}

const PRIORITY_TONE: Record<string, Tone> = { urgent: "rose", high: "amber", normal: "slate", low: "slate" };
export function PriorityBadge({ priority }: { priority: string }) {
  return <Badge tone={PRIORITY_TONE[priority] ?? "slate"}>{priority[0].toUpperCase() + priority.slice(1)}</Badge>;
}

export function ClassificationBadge({ value }: { value: string | null }) {
  if (!value) return null;
  const tone: Tone = ["potential_safety_emergency", "complaint", "opt_out"].includes(value) ? "rose" : ["quotation_requested", "callback_requested", "appointment_requested", "interested"].includes(value) ? "teal" : "slate";
  return <Badge tone={tone}>{isClassification(value) ? CLASSIFICATION_LABELS[value] : value}</Badge>;
}

export function ReviewFlag({ reason }: { reason: string | null }) {
  return <span className="inline-flex items-center gap-1 rounded-full bg-[#fde8e6] px-2 py-0.5 text-xs font-semibold text-[#9f1c13]"><ShieldAlert className="size-3" aria-hidden />{reason ?? "Review needed"}</span>;
}

/** Customer text as inert text: links are shown, not clickable, with their real destination; unsafe ones are flagged. */
export function SafeText({ text, className }: { text: string; className?: string }) {
  return (
    <p className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed text-ink", className)}>
      {segmentText(text).map((s, i) => s.kind === "text" ? <span key={i}>{s.text}</span> : (
        <span key={i} className={cn("rounded px-1 font-mono text-[13px]", s.safe ? "bg-ice text-navy" : "bg-[#fde8e6] text-[#9f1c13]")} title={s.safe ? `Link to ${s.host}` : s.reason}>
          {s.text}{!s.safe && <span className="ml-1 font-sans text-xs font-semibold">({s.reason})</span>}
        </span>
      ))}
    </p>
  );
}

const DT = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const when = (iso: string | null | undefined) => (iso ? DT.format(new Date(iso)) : "—");
