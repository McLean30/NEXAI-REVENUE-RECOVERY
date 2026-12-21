import { BarList, Kpi, KpiGrid, Section } from "@/components/revenue-intelligence/shared";
import type { DatabaseAudit } from "@/lib/data/customer-intelligence";
import { TYPE_LABELS, type OpportunityType } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";
import { num, pct } from "./shared";

const COMPONENT_LABELS: Record<string, string> = {
  contactability: "Contactability", eligibility: "Marketing eligibility", completeness: "Completeness", history: "Purchase history", duplicates: "Duplicates", freshness: "Freshness",
};

export function HealthScore({ score, components, note }: { score: number | null; components: { key: string; weight: number; value: number | null; points?: number; denominator?: number; explain: string }[]; note?: string }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="flex flex-col items-center justify-center rounded-2xl bg-ice/60 p-6 text-center">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Database health</span>
        <span className="mt-1 text-5xl font-bold tabular-nums text-navy">{score ?? "—"}</span>
        <span className="text-sm text-muted">out of 100</span>
        {note && <p className="mt-2 text-xs text-muted">{note}</p>}
      </div>
      <ul className="space-y-3 lg:col-span-2">
        {components.map((c) => (
          <li key={c.key}>
            <div className="flex flex-wrap justify-between gap-2 text-sm">
              <span className="font-semibold text-navy">{COMPONENT_LABELS[c.key] ?? c.key} <span className="font-normal text-muted">(weight {c.weight})</span></span>
              <span className="tabular-nums text-ink">{c.value === null ? "Not assessed" : `${Math.round(c.value * 100)}%${c.points !== undefined ? ` · ${c.points} pts` : ""}`}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-ice" aria-hidden><div className="h-2 rounded-full bg-teal-700" style={{ width: `${(c.value ?? 0) * 100}%` }} /></div>
            <p className="mt-0.5 text-xs text-muted">{c.explain}{c.denominator !== undefined ? ` Based on ${c.denominator.toLocaleString("en-GB")}.` : ""}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The operational customer audit for one client. Every percentage states its denominator. */
export function ClientAuditView({ audit, link }: { audit: DatabaseAudit; link: (path: string, extra?: Record<string, string>) => string }) {
  const m = audit.measures as Record<string, number>;
  const t = m.total ?? 0;
  return (
    <div className="space-y-6">
      <Section title="Health score" description="Weighted 0–100. Missing purchase history lowers the history and completeness parts; it is never counted as inactivity.">
        <HealthScore score={audit.health.score} components={audit.health.components} note={audit.health.note} />
      </Section>
      <section aria-labelledby="audit-records">
        <h2 id="audit-records" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Records</h2>
        <KpiGrid>
          <Kpi label="Customer records" value={num(t)} />
          <Kpi label="Unique customers" value={num(m.unique_identities)} note="Records sharing an email or mobile counted once" />
          <Kpi label="Possible duplicates" value={num(m.duplicates)} tone={m.duplicates > 0 ? "warn" : "default"} note={`${pct(m.duplicates, t)} of records`} />
          <Kpi label="Missing a name" value={num(m.missing_name)} note={`${pct(m.missing_name, t)} of ${num(t)}`} />
          <Kpi label="Valid email" value={num(m.valid_email)} note={`${pct(m.valid_email, t)} · ${num(m.invalid_email)} invalid`} />
          <Kpi label="Valid UK mobile" value={num(m.valid_mobile)} note={pct(m.valid_mobile, t)} />
          <Kpi label="Both channels" value={num(m.both_channels)} note={pct(m.both_channels, t)} />
          <Kpi label="No way to contact" value={num(m.neither_channel)} tone={m.neither_channel > 0 ? "warn" : "default"} note={pct(m.neither_channel, t)} />
        </KpiGrid>
      </section>
      <section aria-labelledby="audit-eligibility">
        <h2 id="audit-eligibility" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Eligibility</h2>
        <KpiGrid>
          <Kpi label="Email eligible" value={num(m.email_eligible)} note={`${pct(m.email_eligible, t)} · verified, not suppressed`} />
          <Kpi label="Text eligible" value={num(m.sms_eligible)} note={pct(m.sms_eligible, t)} />
          <Kpi label="Eligible on a channel" value={num(m.any_eligible)} note={pct(m.any_eligible, t)} />
          <Kpi label="Suppressed or opted out" value={num((m.suppressed ?? 0) + (m.opted_out ?? 0))} note={`${num(m.suppressed)} suppressed, ${num(m.opted_out)} opted out (may overlap)`} />
        </KpiGrid>
      </section>
      <section aria-labelledby="audit-value">
        <h2 id="audit-value" className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">History and value</h2>
        <KpiGrid>
          <Kpi label="Historical value" value={formatMoney(m.value_total ?? null, { whole: true, unknown: "Not recorded" })} note={`From ${num(m.value_known)} of ${num(t)} customers with a value`} />
          <Kpi label="Average value" value={formatMoney(m.value_avg ?? null, { whole: true, unknown: "Not recorded" })} note="Of customers with a value only" />
          <Kpi label="Repeat customers" value={num(m.repeat_customers)} note={`2+ completed jobs; ${num(m.job_customers)} have any job`} />
          <Kpi label="Usual gap between jobs" value={m.avg_gap_days ? `${num(m.avg_gap_days)} days` : "—"} note="Repeat customers only" />
          <Kpi label="Retained (active in 12 months)" value={num(m.retained_12m)} note={`${pct(m.retained_12m, m.history_known)} of ${num(m.history_known)} with history`} />
          <Kpi label="High-value dormant" value={num(m.high_value_dormant)} href={link("/customer-intelligence/reactivation", { type: "high_value_dormant" })} />
          <Kpi label="Outstanding quotations" value={num(audit.quotations.outstanding)} note={`${formatMoney(audit.quotations.value_pence, { whole: true, unknown: "no values" })}${audit.quotations.unknown_value ? `; ${audit.quotations.unknown_value} without a value` : ""}`} href={link("/revenue-intelligence/quotations")} />
          <Kpi label="No history recorded" value={num(m.band_unknown)} note="Unknown, not inactive" />
        </KpiGrid>
      </section>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
        <Section title="Time since last activity" description={`Of ${num(t)} customers`}>
          <BarList items={[
            { label: "Under 6 months", value: m.band_0_6 ?? 0 }, { label: "6–12 months", value: m.band_6_12 ?? 0 }, { label: "12–24 months", value: m.band_12_24 ?? 0 },
            { label: "Over 24 months", value: m.band_24_plus ?? 0 }, { label: "Not recorded", value: m.band_unknown ?? 0 },
          ]} format={(v) => v.toLocaleString("en-GB")} />
        </Section>
        <Section title="Where customers are" description="By postcode area">
          <BarList items={audit.geography.map((g) => ({ label: g.area, value: g.customers }))} format={(v) => v.toLocaleString("en-GB")} />
        </Section>
        <Section title="Open opportunities found">
          <BarList items={Object.entries(audit.opportunities).sort((a, b) => b[1].count - a[1].count).map(([k, v]) => ({ label: TYPE_LABELS[k as OpportunityType] ?? k, value: v.count, href: link("/customer-intelligence/opportunities", { type: k }) }))} format={(v) => v.toLocaleString("en-GB")} empty="None yet. Run a scan." />
        </Section>
      </div>
      <Section title="What would improve this database" description="Largest first.">
        {audit.improvements.length === 0 ? <p className="text-sm text-muted">Nothing stands out.</p> : (
          <ul className="space-y-2">{audit.improvements.map((i) => <li key={i.key} className="flex items-start justify-between gap-3 text-sm"><span className="text-ink">{i.action}</span><span className="shrink-0 font-semibold tabular-nums text-navy">{i.count.toLocaleString("en-GB")}</span></li>)}</ul>
        )}
      </Section>
    </div>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function ProspectSummaryView({ summary, large = false }: { summary: any; large?: boolean }) {
  const m = summary.measures as Record<string, any>;
  const t = Number(m.total ?? 0);
  return (
    <div className={`space-y-6 ${large ? "text-lg" : ""}`}>
      <HealthScore score={summary.health.score} components={summary.health.components} note={summary.health.note} />
      <KpiGrid>
        <Kpi label="Customer records" value={num(t)} />
        <Kpi label="Unique customers" value={num(m.unique)} note={`${num(m.duplicates)} repeats`} />
        <Kpi label="Contactable" value={num(m.with_neither === undefined || m.with_neither === null ? null : t - m.with_neither)} note={`${pct(m.with_neither === null ? null : t - m.with_neither, t)} have an email or mobile`} />
        <Kpi label="Both email and mobile" value={num(m.with_both)} note={pct(m.with_both, t)} />
        <Kpi label="Active in 12 months" value={num(m.active_12m)} note={`Of ${num(m.with_history)} with a date`} />
        <Kpi label={`Dormant ${summary.dormant_months}+ months`} value={num(m.dormant)} tone="warn" />
        <Kpi label="Dormant customers' spend" value={formatMoney(m.dormant_value_pence ?? null, { whole: true, unknown: "Not recorded" })} note="Historical, not a forecast" />
        <Kpi label="Average spend" value={formatMoney(m.average_value_pence ?? null, { whole: true, unknown: "Not recorded" })} note={m.value_known !== undefined ? `From ${num(m.value_known)} records with spend` : undefined} />
      </KpiGrid>
      {m.issues && Object.keys(m.issues).length > 0 && (
        <Section title="Data quality">
          <BarList items={Object.entries(m.issues as Record<string, number>).map(([k, v]) => ({ label: k.replace(/_/g, " "), value: v }))} format={(v) => v.toLocaleString("en-GB")} />
        </Section>
      )}
      {Array.isArray(m.services) && m.services.length > 0 && (
        <Section title="Services recorded"><BarList items={m.services.map((s: any) => ({ label: s.service, value: s.count }))} format={(v) => v.toLocaleString("en-GB")} /></Section>
      )}
    </div>
  );
}
