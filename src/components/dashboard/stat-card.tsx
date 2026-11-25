import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/misc";

type Accent = "blue" | "teal" | "navy" | "amber" | "violet";

const ACCENTS: Record<Accent, { icon: string; glow: string }> = {
  blue: { icon: "bg-ice text-brand", glow: "from-brand/[0.07]" },
  teal: { icon: "bg-teal-50 text-teal-700", glow: "from-teal/[0.08]" },
  navy: { icon: "bg-[#e8edf3] text-navy", glow: "from-navy/[0.05]" },
  amber: { icon: "bg-[#fff3dc] text-[#9a5800]", glow: "from-[#e69100]/[0.08]" },
  violet: { icon: "bg-[#f1ecff] text-[#5b3cc4]", glow: "from-[#7c5cf0]/[0.07]" },
};

interface StatCardProps {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  accent?: Accent;
  footnote?: ReactNode;
  loading?: boolean;
  className?: string;
}

export function StatCard({ label, value, icon: Icon, accent = "blue", footnote, loading, className }: StatCardProps) {
  return (
    <div
      className={cn(
        "group relative overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-card transition-shadow duration-200 hover:shadow-card-hover",
        className,
      )}
    >
      <div className={cn("pointer-events-none absolute inset-0 bg-gradient-to-br to-transparent to-60%", ACCENTS[accent].glow)} aria-hidden />
      <div className="relative flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-muted">{label}</p>
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", ACCENTS[accent].icon)} aria-hidden>
          <Icon className="size-5" />
        </span>
      </div>
      <div className="relative mt-3">
        {loading ? (
          <Skeleton className="h-9 w-24" />
        ) : (
          <p className="font-display text-[28px] leading-none font-bold tracking-tight text-navy tabular sm:text-[30px]">{value}</p>
        )}
      </div>
      {footnote && <div className="relative mt-3 text-xs leading-relaxed text-muted">{footnote}</div>}
    </div>
  );
}
