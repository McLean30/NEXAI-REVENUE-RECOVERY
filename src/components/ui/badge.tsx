import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  CAMPAIGN_STATUS_LABELS,
  CLIENT_STATUS_LABELS,
  type CampaignStatus,
  type ClientStatus,
  type PriorityLevel,
} from "@/lib/types/domain";

export type Tone = "blue" | "teal" | "amber" | "slate" | "violet" | "rose" | "navy" | "sky";

// Tinted backgrounds with dark text: all combinations meet WCAG AA (4.5:1).
const tones: Record<Tone, { badge: string; dot: string }> = {
  blue: { badge: "bg-[#e6f1fd] text-[#0e57a3] ring-[#c4dcf7]", dot: "bg-brand" },
  sky: { badge: "bg-[#e5f6fd] text-[#075985] ring-[#bae6fd]", dot: "bg-[#0ea5e9]" },
  teal: { badge: "bg-teal-50 text-teal-700 ring-[#bfe8e2]", dot: "bg-teal" },
  amber: { badge: "bg-[#fff6e5] text-[#8a4b00] ring-[#fbdca4]", dot: "bg-[#e69100]" },
  slate: { badge: "bg-[#f1f5f9] text-[#475569] ring-[#dbe3ec]", dot: "bg-[#94a3b8]" },
  violet: { badge: "bg-[#f3efff] text-[#5b3cc4] ring-[#ddd3fb]", dot: "bg-[#7c5cf0]" },
  rose: { badge: "bg-[#fdeeee] text-[#a3261d] ring-[#f6cbc7]", dot: "bg-[#dc3d32]" },
  navy: { badge: "bg-[#e8edf3] text-navy ring-[#cfd9e5]", dot: "bg-navy" },
};

interface BadgeProps {
  tone?: Tone;
  children: ReactNode;
  dot?: boolean;
  className?: string;
}

export function Badge({ tone = "slate", children, dot = true, className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset",
        tones[tone].badge,
        className,
      )}
    >
      {dot && <span className={cn("size-1.5 rounded-full", tones[tone].dot)} aria-hidden />}
      {children}
    </span>
  );
}

const CLIENT_STATUS_TONES: Record<ClientStatus, Tone> = {
  prospect: "violet",
  onboarding: "sky",
  active: "teal",
  paused: "amber",
  archived: "slate",
};

export function ClientStatusBadge({ status, className }: { status: ClientStatus; className?: string }) {
  return (
    <Badge tone={CLIENT_STATUS_TONES[status]} className={className}>
      {CLIENT_STATUS_LABELS[status]}
    </Badge>
  );
}

const CAMPAIGN_STATUS_TONES: Record<CampaignStatus, Tone> = {
  draft: "slate",
  awaiting_review: "amber",
  approved: "violet",
  scheduled: "sky",
  active: "teal",
  completed: "navy",
  paused: "rose",
};

export function CampaignStatusBadge({ status, className }: { status: CampaignStatus; className?: string }) {
  return (
    <Badge tone={CAMPAIGN_STATUS_TONES[status]} className={className}>
      {CAMPAIGN_STATUS_LABELS[status]}
    </Badge>
  );
}

const PRIORITY: Record<PriorityLevel, { tone: Tone; label: string }> = {
  high: { tone: "rose", label: "High" },
  medium: { tone: "amber", label: "Medium" },
  low: { tone: "slate", label: "Low" },
};

export function PriorityBadge({ level }: { level: PriorityLevel }) {
  return (
    <Badge tone={PRIORITY[level].tone}>
      <span className="sr-only">Priority: </span>
      {PRIORITY[level].label}
    </Badge>
  );
}

/** Marker for figures that come from the live Supabase database. */
export function LiveTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border border-[#bfe8e2] bg-teal-50 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-teal-700 uppercase",
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-teal" aria-hidden />
      Live data
    </span>
  );
}

/** Small uppercase "DEMO DATA" marker for cards showing fictional figures. */
export function DemoTag({ className, label = "Demo data" }: { className?: string; label?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border border-dashed border-[#e0b24d] bg-[#fffaf0] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#8a4b00] uppercase",
        className,
      )}
    >
      {label}
    </span>
  );
}
