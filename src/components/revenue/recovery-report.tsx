import { CalendarCheck2, Link2, MessageSquareReply, PhoneCall, PoundSterling, Sparkles, Unlink } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { RecoveryReport } from "@/lib/attribution/attribution";
import { formatPence } from "@/lib/format";

/**
 * Real figures only. Each number is a count of stored records or a sum of
 * stored amounts; anything this app can't know is listed as "Not available"
 * with the reason, never estimated.
 */
export function RecoveryReportCard({ report: r, scope, compact = false }: { report: RecoveryReport; scope: string; compact?: boolean }) {
  const money = (p: number) => formatPence(p, { alwaysShowPence: true });
  const rows: { label: string; value: string; note?: string; icon: typeof Sparkles; testId: string }[] = [
    { label: "Replies analysed", value: String(r.repliesAnalysed), icon: MessageSquareReply, testId: "report-replies" },
    { label: "Interested leads", value: String(r.interestedLeads), note: r.interestedAwaitingReview ? `${r.interestedAwaitingReview} awaiting review` : undefined, icon: Sparkles, testId: "report-interested" },
    { label: "Leads awaiting contact", value: String(r.leadsAwaitingContact), note: "Status “contact required”", icon: PhoneCall, testId: "report-awaiting" },
    {
      label: "Appointments recorded", value: String(r.appointmentsRecorded),
      note: r.appointmentActions === null ? "From lead statuses (lead actions not available yet)" : "Leads with an appointment status or action",
      icon: CalendarCheck2, testId: "report-appointments",
    },
    { label: "Verified revenue", value: money(r.revenue.verifiedSalesPence), note: `${r.revenue.pendingVerification} sale${r.revenue.pendingVerification === 1 ? "" : "s"} awaiting verification`, icon: PoundSterling, testId: "report-revenue" },
    { label: "Commission earned", value: money(r.revenue.commissionEarnedPence), note: `${money(r.revenue.commissionOutstandingPence)} outstanding · ${money(r.revenue.commissionPaidPence)} paid`, icon: PoundSterling, testId: "report-commission" },
    { label: "Attributed to a campaign", value: money(r.revenue.campaignAttributedPence), note: `${r.revenue.campaignAttributedSales} verified sale${r.revenue.campaignAttributedSales === 1 ? "" : "s"}`, icon: Link2, testId: "report-attributed" },
    { label: "Not attributed", value: money(r.revenue.unattributedPence), note: `${r.revenue.unattributedSales} verified sale${r.revenue.unattributedSales === 1 ? "" : "s"} with no campaign link`, icon: Unlink, testId: "report-unattributed" },
  ];
  return (
    <Card data-testid="recovery-report">
      <CardHeader title="Recovery report" description={`${scope}. Counts of recorded replies, leads and sales; nothing is estimated.`} icon={<Sparkles className="size-[18px]" />} />
      <CardBody className="space-y-4">
        <dl className={compact ? "grid grid-cols-2 gap-3 lg:grid-cols-4" : "grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4"}>
          {rows.map(({ label, value, note, icon: Icon, testId }) => (
            <div key={label} className="min-w-0 rounded-xl border border-line p-3" data-testid={testId}>
              <dt className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><Icon className="size-3.5 shrink-0" aria-hidden />{label}</dt>
              <dd className="mt-1 text-lg font-bold text-navy tabular-nums [overflow-wrap:anywhere]">{value}</dd>
              {note && !compact && <dd className="text-xs text-muted">{note}</dd>}
            </div>
          ))}
        </dl>
        <div data-testid="report-unavailable">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">Not available</p>
          <ul className="mt-1 space-y-0.5 text-xs text-muted">
            {r.unavailable.map((u) => <li key={u.label}><strong className="text-ink">{u.label}:</strong> {u.reason}</li>)}
          </ul>
        </div>
        {!compact && (
          <p className="text-xs text-muted">
            Revenue counts verified, invoiced and paid sales. A sale counts as campaign revenue only when it&rsquo;s linked to a campaign record,
            directly or through its linked reply; a campaign name typed on a reply isn&rsquo;t a link.
          </p>
        )}
      </CardBody>
    </Card>
  );
}
