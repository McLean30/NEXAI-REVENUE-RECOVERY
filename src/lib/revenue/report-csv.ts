import { penceForCsv, toCsv } from "./csv";
import { SOURCE_LABELS, type RateFigure, type ReportSnapshot } from "./report-metrics";

const rate = (r: RateFigure) => (r.value === null || !r.denominator ? "Unavailable" : (r.value * 100).toFixed(1));

/** Report figures as CSV (formula-safe). Internal sections are written only for internal reports. */
export function reportCsv(s: ReportSnapshot, meta: { kind: string; version: number; status: string }): string {
  const c = s.current;
  const p = s.previous;
  const rows: unknown[][] = [
    ["Client", s.client?.name ?? "All clients", ""], ["Period", `${s.period.from} to ${s.period.to}`, `${s.period.previous_from} to ${s.period.previous_to}`],
    ["Report", meta.kind, `version ${meta.version} (${meta.status})`], ["", "", ""],
    ["Measure", "This period", "Previous period"],
    ["Customers contacted by text", c.customers_contacted, p.customers_contacted],
    ["Emails submitted", c.emails_submitted ?? "", p.emails_submitted ?? ""],
    ["Texts delivered", c.sms_delivered, p.sms_delivered],
    ["Texts failed", c.sms_failed, p.sms_failed],
    ["Customers who replied (automated replies excluded)", c.unique_replies, p.unique_replies],
    ["Interested", c.interested, p.interested],
    ["Qualified", c.qualified, p.qualified],
    ["Leads passed to the team", c.handovers, p.handovers],
    ["Appointments confirmed", c.appointments_arranged, p.appointments_arranged],
    ["Quotations recovered", c.quotations_recovered, p.quotations_recovered],
    ["Jobs won", c.jobs_won, p.jobs_won],
    ["Jobs completed", c.jobs_completed, p.jobs_completed],
    ["Paying jobs", c.paying_jobs, p.paying_jobs],
    ["Confirmed recovered revenue (GBP)", penceForCsv(c.recovered_revenue_pence), penceForCsv(p.recovered_revenue_pence)],
    ["Commission (GBP)", penceForCsv(c.commission_pence), penceForCsv(p.commission_pence)],
    ["Running charges (GBP)", penceForCsv(c.running_charges_pence), penceForCsv(p.running_charges_pence)],
    ["", "", ""],
    ["Rate (%)", "Value", "Numerator / denominator"],
    ["Reply rate", rate(s.rates.reply_rate), `${s.rates.reply_rate.numerator ?? 0} / ${s.rates.reply_rate.denominator ?? 0}`],
    ["Interest rate", rate(s.rates.interest_rate), `${s.rates.interest_rate.numerator ?? 0} / ${s.rates.interest_rate.denominator ?? 0}`],
    ["Text delivery rate", rate(s.rates.sms_delivery_rate), `${s.rates.sms_delivery_rate.numerator ?? 0} / ${s.rates.sms_delivery_rate.denominator ?? 0}`],
    ["Leads that became paying jobs", rate(s.rates.handover_to_paying), `${s.rates.handover_to_paying.numerator ?? 0} / ${s.rates.handover_to_paying.denominator ?? 0}`],
    ["", "", ""],
    ["Commercial return", "GBP", ""],
    ["Total fees", penceForCsv(s.commercial.total_fees_pence), ""],
    ["Revenue remaining after fees (not profit)", penceForCsv(s.commercial.revenue_after_fees_pence), ""],
    ["Revenue for every £1 of fees", s.commercial.revenue_to_fee_multiple === null ? "Unavailable" : s.commercial.revenue_to_fee_multiple.toFixed(2), ""],
    ["", "", ""],
    ["Revenue by source", "GBP", ""],
    ...Object.entries(c.revenue_by_source ?? {}).map(([k, v]) => [SOURCE_LABELS[k] ?? k, penceForCsv(v), ""]),
  ];
  if (s.audience === "internal" && s.internal) {
    rows.push(["", "", ""], ["Internal only", "", ""], ["Operating costs recorded (GBP)", s.internal.operating_costs_recorded ? penceForCsv(s.internal.operating_costs_pence) : "None recorded", ""],
      ["Attribution issues", s.discrepancies.attribution_issues, ""], ["Unverified payments", s.discrepancies.unverified_payments, ""],
      ["Disputed payments", s.discrepancies.disputed_payments, ""], ["Commission out of sync", s.discrepancies.commission_out_of_sync, ""]);
  }
  return toCsv(["Nexai Revenue Recovery report", "", ""], rows);
}
