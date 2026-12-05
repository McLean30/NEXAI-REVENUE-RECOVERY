import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";

export interface BucketFigures { total: number; eligible: number; unverified: number; ineligible: number; suppressed: number }

/** Total, verified eligible, unverified and suppressed side by side. Eligibility is never merged into the total. */
export function BucketCounts({ counts, compact, className }: { counts: BucketFigures; compact?: boolean; className?: string }) {
  const cells: [string, number, string][] = [
    ["Customers", counts.total, "bg-canvas text-navy"],
    ["Verified eligible", counts.eligible, "bg-teal-50 text-teal-700"],
    ["Unverified", counts.unverified, "bg-[#fff6e5] text-[#8a4b00]"],
    ["Suppressed", counts.suppressed, "bg-[#fdeeee] text-[#a3261d]"],
  ];
  return (
    <div className={className}>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cells.map(([label, n, tone]) => (
          <div key={label} className={cn("rounded-xl p-2.5", tone)}>
            <dt className="text-[11px] font-medium leading-tight opacity-90">{label}</dt>
            <dd className={cn("font-display font-bold tabular", compact ? "text-lg" : "text-2xl")}>{formatNumber(n)}</dd>
          </div>
        ))}
      </dl>
      {counts.ineligible > 0 && (
        <p className="mt-1.5 text-xs text-muted">Also {formatNumber(counts.ineligible)} ineligible (opted out, follow-ups stopped, marked ineligible or no email).</p>
      )}
    </div>
  );
}
