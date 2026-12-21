/*
 * Report snapshot types and presentation rules. Every figure comes from the
 * database snapshot (nrr_build_report_snapshot); nothing here recalculates
 * revenue or commission. Rates with a zero denominator are "Unavailable",
 * never 0%. Unknown amounts are "Not recorded", never £0.
 */
import { formatMoney } from "./money";
import { formatPeriod } from "./dates";

export interface RateFigure {
  numerator: number | null;
  denominator: number | null;
  value: number | null;
}

export interface PeriodFigures {
  customers_contacted: number;
  emails_submitted: number | null;
  email_campaigns_sent: number;
  sms_submitted: number;
  sms_delivered: number;
  sms_failed: number;
  email_delivered: number | null;
  unique_replies: number;
  sms_reply_customers?: number;
  email_reply_customers?: number;
  handovers_paid?: number;
  interested: number;
  qualified: number;
  handovers: number;
  appointments_arranged: number;
  quotations_recovered: number;
  jobs_won: number;
  jobs_completed: number;
  paying_jobs: number;
  recovered_revenue_pence: number;
  revenue_by_source: Record<string, number>;
  commission_pence: number;
  running_charges_pence: number;
  other_client_costs_pence: number | null;
}

export interface ReportSnapshot {
  schema: number;
  audience: "client" | "internal";
  client: { id: string; name: string } | null;
  period: { from: string; to: string; previous_from: string; previous_to: string; timezone: string };
  current: PeriodFigures;
  previous: PeriodFigures;
  rates: { sms_reply_rate: RateFigure; email_reply_rate: RateFigure; interest_rate: RateFigure; sms_delivery_rate: RateFigure; handover_to_paying: RateFigure };
  commercial: {
    recovered_revenue_pence: number;
    commission_pence: number;
    running_charges_pence: number;
    total_fees_pence: number;
    revenue_after_fees_pence: number;
    revenue_to_fee_multiple: number | null;
    roi: number | null;
    roi_note: string;
  };
  outstanding_actions: { awaiting_client_update: number; completed_unpaid: number; quotations_price_review: number };
  recommendations: { title: string; evidence: string }[];
  discrepancies: { attribution_issues: number; unverified_payments: number; disputed_payments: number; commission_out_of_sync: number };
  internal: { operating_costs_pence: number | null; operating_costs_recorded: number } | null;
  generated_at: string;
}

export function formatRate(rate: RateFigure | null | undefined): string {
  if (!rate || rate.value === null || !rate.denominator) return "Unavailable";
  return `${(rate.value * 100).toFixed(1).replace(/\.0$/, "")}%`;
}

export function rateExplanation(rate: RateFigure, numeratorLabel: string, denominatorLabel: string): string {
  if (!rate.denominator) return `Unavailable: no ${denominatorLabel} in this period.`;
  return `${rate.numerator ?? 0} ${numeratorLabel} out of ${rate.denominator} ${denominatorLabel}.`;
}

/** Commercial return: the multiple is revenue ÷ (commission + running charges); unavailable with no fees. */
export function commercialReturn(revenuePence: number, commissionPence: number, runningChargesPence: number) {
  const fees = commissionPence + runningChargesPence;
  return {
    totalFeesPence: fees,
    revenueAfterFeesPence: revenuePence - fees,
    multiple: fees === 0 ? null : Math.round((revenuePence / fees) * 100) / 100,
  };
}

/** The rates shown on reports, each with what it is out of. Every numerator is a subset of its denominator. */
export const RATE_ROWS: { key: keyof ReportSnapshot["rates"]; label: string; numerator: string; denominator: string }[] = [
  { key: "sms_reply_rate", label: "Text reply rate", numerator: "customers replied", denominator: "customers texted" },
  { key: "email_reply_rate", label: "Email reply rate", numerator: "customers replied", denominator: "emails submitted" },
  { key: "interest_rate", label: "Interest rate", numerator: "interested", denominator: "customers who replied" },
  { key: "sms_delivery_rate", label: "Text delivery rate", numerator: "delivered", denominator: "texts with a final status" },
  { key: "handover_to_paying", label: "Leads that became paid work", numerator: "paid", denominator: "leads passed over in the period" },
];

/** Older snapshots (before the rate correction) used a single reply_rate; read it as unavailable rather than guessing. */
export function rateOf(s: ReportSnapshot, key: keyof ReportSnapshot["rates"]): RateFigure {
  return s.rates[key] ?? { numerator: null, denominator: null, value: null };
}

export function formatMultiple(multiple: number | null): string {
  return multiple === null ? "Unavailable" : `${multiple.toFixed(2)}x`;
}

export type Trend = { direction: "up" | "down" | "flat" | "new" | "none"; label: string };

/** Change against the previous period, in words (no percentage from a zero base). */
export function compare(current: number, previous: number, kind: "count" | "money" = "count"): Trend {
  if (current === 0 && previous === 0) return { direction: "none", label: "No change" };
  if (previous === 0) return { direction: "new", label: "None in the previous period" };
  const diff = current - previous;
  if (diff === 0) return { direction: "flat", label: "Same as the previous period" };
  const pct = Math.round((Math.abs(diff) / previous) * 100);
  const amount = kind === "money" ? formatMoney(Math.abs(diff), { whole: true }) : String(Math.abs(diff));
  return { direction: diff > 0 ? "up" : "down", label: `${diff > 0 ? "Up" : "Down"} ${amount} (${pct}%) on the previous period` };
}

export const SOURCE_LABELS: Record<string, string> = {
  quotation_recovery: "Lost quotation recovery",
  fill_my_diary: "Fill My Diary",
  reply: "Campaign replies",
  reactivation: "Customer reactivation",
  manual: "Recorded manually",
};

export const REPORT_KIND_LABELS: Record<string, string> = {
  monthly: "Monthly performance report", weekly: "Weekly summary", quarterly: "Quarterly review", annual: "Annual review", custom: "Custom period report",
  campaign: "Campaign report", quotation: "Quotation recovery report", appointment: "Appointment and capacity report", revenue: "Revenue report",
  commission_statement: "Commission statement", reconciliation: "Reconciliation report", internal: "Internal portfolio report",
  database_audit: "Database Opportunity Audit",
};

export const REPORT_STATUS_LABELS: Record<string, string> = {
  draft: "Draft", awaiting_review: "Awaiting review", approved: "Approved", distributed: "Distributed", superseded: "Superseded", failed: "Failed",
};

const num = (v: number) => v.toLocaleString("en-GB");

/** Plain-English executive summary built only from snapshot figures. */
export function executiveSummary(s: ReportSnapshot): string[] {
  const c = s.current;
  const lines: string[] = [];
  const period = formatPeriod(s.period.from, s.period.to);
  if (c.recovered_revenue_pence > 0) {
    lines.push(`In ${period}, ${formatMoney(c.recovered_revenue_pence, { whole: true })} of confirmed revenue was recovered from ${c.paying_jobs} paying job${c.paying_jobs === 1 ? "" : "s"}.`);
  } else {
    lines.push(`No confirmed recovered revenue was recorded in ${period}. Revenue is only counted once payment is verified and attributed.`);
  }
  if (c.customers_contacted > 0 || (c.emails_submitted ?? 0) > 0) {
    const parts = [];
    if (c.customers_contacted > 0) parts.push(`${num(c.customers_contacted)} customers were contacted by text`);
    if ((c.emails_submitted ?? 0) > 0) parts.push(`${num(c.emails_submitted ?? 0)} emails were submitted for sending`);
    lines.push(`${parts.join(" and ")}.`);
  }
  if (c.unique_replies > 0) lines.push(`${num(c.unique_replies)} customer${c.unique_replies === 1 ? "" : "s"} replied, ${num(c.interested)} showed interest and ${num(c.handovers)} lead${c.handovers === 1 ? " was" : "s were"} passed to the team.`);
  if (c.appointments_arranged > 0) lines.push(`${num(c.appointments_arranged)} appointment${c.appointments_arranged === 1 ? " was" : "s were"} confirmed.`);
  if (s.commercial.revenue_to_fee_multiple !== null) {
    lines.push(`Every £1 of fees was matched by ${formatMoney(Math.round(s.commercial.revenue_to_fee_multiple * 100))} of confirmed revenue (${formatMultiple(s.commercial.revenue_to_fee_multiple)}).`);
  }
  return lines;
}
