import "server-only";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate } from "@/lib/revenue/dates";
import { AMBER, NAVY, SLATE, barChart, ensure, finishPdf, heading, newPage, para, startPdf, table, tiles } from "@/lib/revenue/pdf-kit";
import { TYPE_LABELS, type OpportunityType } from "./labels";

/*
 * Branded Database Opportunity Audit PDFs (server-side, deterministic for a
 * given snapshot). Aggregates only: no individual customers, other clients,
 * internal notes or operating costs. Commission figures appear only when an
 * owner/admin included them when generating the report.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface AuditSnapshot {
  report: "database_audit";
  business: string;
  industry: string | null;
  as_of: string;
  generated_at: string;
  health: { score: number | null; components: { key: string; weight: number; value: number | null; denominator?: number; explain: string }[] };
  measures: Record<string, number | null>;
  geography: { area: string; customers: number }[];
  improvements: { key: string; count: number; action: string }[];
  settings: { emerging_dormant_months: number; long_dormant_months: number; high_value_pence: number };
  quotations: { outstanding: number; value_pence: number | null; unknown_value: number };
  opportunities: { by_type: Record<string, number>; service_due: number; service_overdue: number; cross_sell: number; repeat: number };
  values: { estimated_opportunity_pence: number; quotation_value_pence: number; capacity_value_pence: number; confirmed_recovered_pence: number };
  scenarios: { name: string; kind: string; inputs: Record<string, number | null>; results: Record<string, any> }[];
  includes_commission: boolean;
  limitations: string[];
}

const n = (v: number | null | undefined) => (v === null || v === undefined ? "Not recorded" : Number(v).toLocaleString("en-GB"));
const pc = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || !b ? "-" : `${Math.round((Number(a) / Number(b)) * 100)}%`);
const COMPONENT_LABELS: Record<string, string> = { contactability: "Contactability", eligibility: "Marketing eligibility", completeness: "Completeness", history: "Purchase history", duplicates: "Duplicates", freshness: "Freshness" };

function healthTable(ctx: Awaited<ReturnType<typeof startPdf>>, components: AuditSnapshot["health"]["components"]) {
  table(ctx, ["Part", "Weight", "Score"], components.map((c) => [COMPONENT_LABELS[c.key] ?? c.key, String(c.weight), c.value === null ? "Not assessed" : `${Math.round(c.value * 100)}%`]), [0.6, 0.15, 0.25]);
  for (const c of components) para(ctx, `${COMPONENT_LABELS[c.key] ?? c.key}: ${c.explain}`, { size: 8, color: SLATE, gap: 0 });
  ctx.y -= 6;
}

function scenarioSection(ctx: Awaited<ReturnType<typeof startPdf>>, scenarios: AuditSnapshot["scenarios"], withFees: boolean) {
  if (scenarios.length === 0) return;
  heading(ctx, "What it could be worth (illustrative scenarios)");
  const rows: [string, (r: any) => string][] = [
    ["Eligible people", (r) => n(r.eligible_audience)], ["Responses", (r) => n(r.responses)], ["Qualified leads", (r) => n(r.qualified_leads)], ["Paying jobs", (r) => n(r.paying_jobs)],
    ["Gross revenue", (r) => formatMoney(r.gross_revenue_pence, { whole: true })], ["Net revenue (after refunds)", (r) => formatMoney(r.net_revenue_pence, { whole: true })],
  ];
  if (withFees) rows.push(["Commission", (r) => formatMoney(r.commission_pence, { whole: true })], ["Revenue after fees", (r) => formatMoney(r.client_revenue_after_fees_pence, { whole: true })],
    ["Return multiple", (r) => (r.return_multiple === null || r.return_multiple === undefined ? "-" : `${Number(r.return_multiple).toFixed(2)}x`)]);
  const ok = scenarios.filter((s) => s.results?.ok);
  table(ctx, ["", ...ok.map((s) => s.name)], rows.map(([label, f]) => [label, ...ok.map((s) => f(s.results))]), [0.4, ...ok.map(() => 0.6 / Math.max(1, ok.length))]);
  const rate = (v: number | null | undefined) => (v === null || v === undefined ? "-" : `${v / 100}%`);
  table(ctx, ["Assumption", ...ok.map((s) => s.name)], [
    ["Response rate", ...ok.map((s) => rate(s.inputs.response_rate_bps))], ["Qualification rate", ...ok.map((s) => rate(s.inputs.qualification_rate_bps))],
    ["Conversion rate", ...ok.map((s) => rate(s.inputs.conversion_rate_bps))], ["Average job value", ...ok.map((s) => formatMoney(s.inputs.average_job_value_pence ?? null, { whole: true }))],
    ["Refund rate", ...ok.map((s) => rate(s.inputs.refund_rate_bps))],
  ], [0.4, ...ok.map(() => 0.6 / Math.max(1, ok.length))]);
  para(ctx, "Each rate applies to the result of the step before, starting from the eligible audience; people are rounded down at every step. These scenarios are illustrative, built from the assumptions shown: they are not a forecast, a benchmark or a guarantee.", { size: 8, color: SLATE });
}

export async function renderAuditReportPdf(s: AuditSnapshot, opts: { version: number; status: string; approvedAt?: string | null }): Promise<Uint8Array> {
  const ctx = await startPdf(`Database Opportunity Audit - ${s.business}`, `Nexai Revenue Recovery  |  ${s.business}`, s.generated_at);
  newPage(ctx);
  const m = s.measures;
  const t = m.total ?? 0;
  para(ctx, "Database Opportunity Audit", { size: 22, bold: true, color: NAVY, gap: 2 });
  para(ctx, `${s.business}${s.industry ? `  ·  ${s.industry}` : ""}  ·  ${formatBusinessDate(s.as_of)}`, { size: 12, color: SLATE, gap: 2 });
  if (opts.status !== "approved" && opts.status !== "distributed") para(ctx, `DRAFT FOR REVIEW (version ${opts.version}) - not yet approved for sharing.`, { size: 10, bold: true, color: AMBER });
  else para(ctx, `Version ${opts.version}${opts.approvedAt ? `, approved ${formatBusinessDate(opts.approvedAt.slice(0, 10))}` : ""}.`, { size: 9, color: SLATE });

  heading(ctx, "Executive summary");
  const summary = [
    `The database holds ${n(t)} customer records (${n(m.unique_identities)} unique customers).`,
    `${n(m.any_eligible)} customers (${pc(m.any_eligible, t)}) can currently be contacted for marketing on at least one channel.`,
    `${n(m.dormant)} customers have had no recorded activity for ${s.settings.emerging_dormant_months} months or more; ${n(m.high_value_dormant)} of them are high-value.`,
    Number(m.band_unknown ?? 0) > 0 ? `${n(m.band_unknown)} customers have no purchase or service date recorded: they are reported as unknown, not inactive.` : null,
    s.opportunities.service_overdue + s.opportunities.service_due > 0 ? `${n(s.opportunities.service_overdue)} customers are overdue a service and ${n(s.opportunities.service_due)} are due soon.` : null,
    s.quotations.outstanding > 0 ? `${n(s.quotations.outstanding)} quotations are outstanding, quoted at ${formatMoney(s.quotations.value_pence, { whole: true, unknown: "values not recorded" })} in total (quoted, not revenue).` : null,
  ].filter(Boolean) as string[];
  for (const line of summary) para(ctx, `•  ${line}`, { indent: 4 });

  heading(ctx, "Database health");
  tiles(ctx, [
    { label: "Health score", value: s.health.score === null ? "-" : `${s.health.score}/100`, note: "Weighted from six parts below" },
    { label: "Unique customers", value: n(m.unique_identities), note: `${n(m.duplicates)} possible duplicates` },
    { label: "Contactable", value: n(t - Number(m.neither_channel ?? 0)), note: `${pc(t - Number(m.neither_channel ?? 0), t)} have an email or mobile` },
  ]);
  healthTable(ctx, s.health.components);

  heading(ctx, "Contactability and eligibility");
  table(ctx, ["Measure", "Customers", "Share"], [
    ["Valid email address", n(m.valid_email), pc(m.valid_email, t)], ["Valid UK mobile", n(m.valid_mobile), pc(m.valid_mobile, t)],
    ["Both", n(m.both_channels), pc(m.both_channels, t)], ["Neither", n(m.neither_channel), pc(m.neither_channel, t)],
    ["Email marketing eligible", n(m.email_eligible), pc(m.email_eligible, t)], ["Text marketing eligible", n(m.sms_eligible), pc(m.sms_eligible, t)],
    ["Suppressed", n(m.suppressed), pc(m.suppressed, t)],
  ], [0.55, 0.2, 0.25]);
  para(ctx, `Shares are out of ${n(t)} customer records. Eligibility needs verified consent and no suppression; importing a list never grants permission.`, { size: 8, color: SLATE });

  heading(ctx, "Dormancy and history");
  barChart(ctx, "Time since last recorded activity", [
    { label: "Under 6 months", value: Number(m.band_0_6 ?? 0), display: n(m.band_0_6) }, { label: "6-12 months", value: Number(m.band_6_12 ?? 0), display: n(m.band_6_12) },
    { label: "12-24 months", value: Number(m.band_12_24 ?? 0), display: n(m.band_12_24) }, { label: "Over 24 months", value: Number(m.band_24_plus ?? 0), display: n(m.band_24_plus) },
    { label: "Not recorded", value: Number(m.band_unknown ?? 0), display: n(m.band_unknown) },
  ]);
  table(ctx, ["Measure", "Value"], [
    ["Historical value recorded", `${formatMoney(m.value_total ?? null, { whole: true, unknown: "Not recorded" })} from ${n(m.value_known)} customers`],
    ["Average value (customers with a value)", formatMoney(m.value_avg ?? null, { whole: true, unknown: "Not recorded" })],
    ["Repeat customers (2+ completed jobs)", n(m.repeat_customers)],
    ["Retained (active in the last 12 months)", `${n(m.retained_12m)} of ${n(m.history_known)} with history`],
  ], [0.6, 0.4]);

  const opps = Object.entries(s.opportunities.by_type ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (opps.length) {
    ensure(ctx, 18 * opps.length + 90);
    heading(ctx, "Opportunities found");
    barChart(ctx, "Open opportunities by type", opps.map(([k, v]) => ({ label: TYPE_LABELS[k as OpportunityType] ?? k, value: v, display: n(v) })));
    table(ctx, ["", "Amount"], [
      ["Estimated opportunity (primary per customer)", formatMoney(s.values.estimated_opportunity_pence, { whole: true })],
      ["Outstanding quotation value", formatMoney(s.values.quotation_value_pence, { whole: true })],
      ["Confirmed recovered revenue to date", formatMoney(s.values.confirmed_recovered_pence, { whole: true })],
    ], [0.65, 0.35]);
    para(ctx, "These figures are kept separate and are never added together. Estimates come from recorded prices or history and are not revenue; confirmed recovery counts verified, attributed payments only.", { size: 8, color: SLATE });
  }

  if (s.geography.length) {
    ensure(ctx, 18 * Math.min(10, s.geography.length) + 90);
    heading(ctx, "Where customers are");
    barChart(ctx, "Customers by postcode area", s.geography.slice(0, 10).map((g) => ({ label: g.area, value: g.customers, display: n(g.customers) })));
  }

  scenarioSection(ctx, s.scenarios, s.includes_commission);

  heading(ctx, "Recommended campaigns and next steps");
  const steps: string[] = [];
  if (s.opportunities.service_overdue > 0) steps.push(`Service reminder campaign for the ${n(s.opportunities.service_overdue)} customers overdue a service (eligible customers only).`);
  if (Number(m.high_value_dormant ?? 0) > 0) steps.push(`Personal win-back approach for ${n(m.high_value_dormant)} high-value dormant customers.`);
  if (s.opportunities.cross_sell > 0) steps.push(`Cross-selling for ${n(s.opportunities.cross_sell)} customers whose purchases make a related service relevant.`);
  if (s.quotations.outstanding > 0) steps.push(`Follow up ${n(s.quotations.outstanding)} outstanding quotations, checking prices first.`);
  for (const i of s.improvements.slice(0, 4)) steps.push(`${i.action} (${n(i.count)}).`);
  if (steps.length === 0) steps.push("Keep the database up to date and review again next quarter.");
  for (const l of steps) para(ctx, `•  ${l}`, { indent: 4 });

  heading(ctx, "Limitations");
  for (const l of s.limitations) para(ctx, `•  ${l}`, { size: 9, indent: 4, color: SLATE });

  return finishPdf(ctx, `Prepared ${formatBusinessDate(s.generated_at.slice(0, 10))} from recorded data. Amounts in GBP. No individual customer details.`);
}

/** Prospect audit PDF (summary and scenarios only; never row data). */
export async function renderProspectPdf(p: { label: string; summary: any; generatedAt: string }, scenarios: { name: string; kind: string; inputs: Record<string, number | null>; results: Record<string, any> }[]): Promise<Uint8Array> {
  const ctx = await startPdf(`Database Opportunity Audit - ${p.label}`, `Nexai Revenue Recovery  |  ${p.label}`, p.generatedAt);
  newPage(ctx);
  const m = p.summary.measures as Record<string, any>;
  const t = Number(m.total ?? 0);
  para(ctx, "Database Opportunity Audit", { size: 22, bold: true, color: NAVY, gap: 2 });
  para(ctx, `${p.label}  ·  ${formatBusinessDate(p.generatedAt.slice(0, 10))}`, { size: 12, color: SLATE, gap: 2 });
  para(ctx, "Prepared for discussion. Built from the list or totals you shared; no individual details are included.", { size: 9, color: SLATE });

  heading(ctx, "Executive summary");
  const contactable = m.with_neither === null || m.with_neither === undefined ? null : t - Number(m.with_neither);
  for (const line of [
    `Your database holds ${n(t)} customer records (${n(m.unique)} unique).`,
    contactable === null ? null : `${n(contactable)} (${pc(contactable, t)}) have an email address or UK mobile number.`,
    `${n(m.dormant)} customers have had no recorded activity for ${p.summary.dormant_months} months or more.`,
    m.history_unknown ? `${n(m.history_unknown)} records have no date, so their activity is unknown (not counted as inactive).` : null,
    m.dormant_value_pence ? `Dormant customers have spent ${formatMoney(m.dormant_value_pence, { whole: true })} with you historically.` : null,
  ].filter(Boolean) as string[]) para(ctx, `•  ${line}`, { indent: 4 });

  heading(ctx, "Database health");
  tiles(ctx, [
    { label: "Health score", value: p.summary.health.score === null ? "-" : `${p.summary.health.score}/100`, note: "Eligibility not assessed" },
    { label: "Unique customers", value: n(m.unique), note: `${n(m.duplicates)} repeats` },
    { label: "Both email and mobile", value: n(m.with_both), note: pc(m.with_both, t) },
  ]);
  healthTable(ctx, p.summary.health.components);
  para(ctx, String(p.summary.health.note ?? ""), { size: 8, color: SLATE });

  heading(ctx, "Activity");
  barChart(ctx, "Time since last purchase", [
    { label: "Active (last 12 months)", value: Number(m.active_12m ?? 0), display: n(m.active_12m) },
    { label: "Dormant 12-24 months", value: Number(m.dormant_12_24m ?? 0), display: n(m.dormant_12_24m) },
    { label: "Dormant over 24 months", value: Number(m.dormant_24m_plus ?? 0), display: n(m.dormant_24m_plus) },
    { label: "No date recorded", value: Number(m.history_unknown ?? 0), display: n(m.history_unknown) },
  ]);
  if (m.issues && Object.keys(m.issues).length) {
    heading(ctx, "Data quality");
    table(ctx, ["Issue", "Records"], Object.entries(m.issues as Record<string, number>).map(([k, v]) => [k.replace(/_/g, " "), n(v)]), [0.7, 0.3]);
  }
  scenarioSection(ctx, scenarios, true);
  heading(ctx, "Next steps");
  for (const l of ["Agree which customers may be contacted and on what basis (consent is checked before any message).", "Fill gaps in contact details and purchase dates.", "Start with service reminders and high-value dormant customers."]) para(ctx, `•  ${l}`, { indent: 4 });
  heading(ctx, "Limitations");
  for (const l of ["Figures describe the data as supplied and haven't been verified against your records.", "Marketing eligibility isn't assessed for a prospect: importing a list never grants permission to contact anyone.", "Scenarios are illustrative, not a forecast or guarantee."]) para(ctx, `•  ${l}`, { size: 9, indent: 4, color: SLATE });
  return finishPdf(ctx, `Prepared ${formatBusinessDate(p.generatedAt.slice(0, 10))}. Amounts in GBP. Contains no individual customer details.`);
}
