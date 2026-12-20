import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DefinitionList, RiNotReady, RiRestricted, Section, Timeline, humanise } from "@/components/revenue-intelligence/shared";
import { QuotationActions } from "@/components/revenue-intelligence/quotation-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getQuotation } from "@/lib/data/revenue-intelligence";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate, londonToday } from "@/lib/revenue/dates";
import { QUOTATION_STAGE_LABELS, QUOTATION_STATUS_LABELS, SCORE_FACTOR_LABELS, scoreBand } from "@/lib/revenue/labels";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Quotation" };

export default function QuotationPage({ params }: PageProps<"/revenue-intelligence/quotations/[id]">) {
  if (IS_DEMO_MODE) return <RiRestricted title="Not available in demo mode" description="Quotation recovery works from real records." />;
  return <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live params={params} /></Suspense>;
}

async function Live({ params }: { params: PageProps<"/revenue-intelligence/quotations/[id]">["params"] }) {
  const staff = await requireStaff();
  const { id } = await params;
  const q = await getQuotation(id);
  if (q === "not_ready") return <RiNotReady what="Quotation recovery" />;
  if (!q) notFound();
  const band = scoreBand(q.score);
  const today = londonToday();
  const expired = q.expiresOn !== null && q.expiresOn < today;
  const d = (v: string | null) => (v ? formatBusinessDate(v) : "Not recorded");
  return (
    <>
      <PageHeader
        eyebrow={q.clientName}
        title={`Quotation ${q.reference}`}
        breadcrumbs={[{ label: "Lost Quotations", href: "/revenue-intelligence/quotations" }, { label: q.reference }]}
        description={q.description ?? undefined}
        actions={<div className="flex flex-wrap gap-2"><Badge tone="navy" dot={false}>{QUOTATION_STAGE_LABELS[q.stage]}</Badge>{expired && <Badge tone="rose">Price expired</Badge>}</div>}
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Section title="Details" description={`Version ${q.raw.version}. Original status from the client: ${QUOTATION_STATUS_LABELS[q.status] ?? q.status}.`}>
            <DefinitionList items={[
              { term: "Customer", value: q.customerName ?? (q.matchStatus === "ambiguous" ? "Several possible customers — choose one" : "Not matched yet") },
              { term: "Quoted amount", value: formatMoney(q.amountPence, { unknown: "Unknown" }) },
              { term: "Revised amount", value: q.revisedAmountPence === null ? "None" : formatMoney(q.revisedAmountPence) },
              { term: "VAT", value: humanise(q.raw.vat_treatment ?? "unknown").replace("Inc vat", "Includes VAT").replace("Ex vat", "Excludes VAT").replace("No vat", "No VAT") },
              { term: "Issued", value: d(q.issuedOn) },
              { term: "Expires", value: expired ? `${d(q.expiresOn)} (expired — review before mentioning the price)` : d(q.expiresOn) },
              { term: "Service", value: q.serviceCategory ?? "Not recorded" },
              { term: "Salesperson", value: q.raw.salesperson ?? "Not recorded" },
              { term: "Enquiry reference", value: q.raw.enquiry_ref ?? "Not recorded" },
              { term: "Postcode", value: q.raw.postcode ?? "Not recorded" },
              { term: "Follow-ups so far", value: String(q.followupAttempts) },
              { term: "Last contacted", value: q.lastContactedAt ? formatDateTime(q.lastContactedAt) : "Not recorded" },
              { term: "Loss reason", value: q.raw.loss_reason ?? "Not recorded" },
              { term: "Objections", value: q.raw.objections ?? "Not recorded" },
              { term: "Proposed work", value: q.raw.proposed_work ?? "Not recorded" },
              { term: "Price review", value: q.priceReviewedAt ? `Reviewed ${formatDateTime(q.priceReviewedAt)}` : q.priceReviewRequired ? "Required" : "Not required" },
            ]} />
          </Section>

          <Section title={`Recovery score: ${q.score ?? "not scored"}`} description="A deterministic priority score from recorded facts. It is not a probability of winning the work.">
            {q.score !== null && <p className="mb-3"><Badge tone={band.tone} dot={false}>{band.label} priority</Badge></p>}
            {q.scoreReasons.length === 0 ? <p className="text-sm text-muted">Not scored yet. Use “Recalculate score and eligibility”.</p> : (
              <ul className="divide-y divide-line">
                {q.scoreReasons.map((r) => (
                  <li key={r.factor} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                    <span><span className="font-semibold text-navy">{SCORE_FACTOR_LABELS[r.factor] ?? humanise(r.factor)}</span><span className="block text-xs text-muted">{r.evidence}</span></span>
                    <span className="shrink-0 tabular-nums">{r.points} / {r.max}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Eligibility" description="Checked before any follow-up is suggested.">
            {!q.eligibility ? <p className="text-sm text-muted">Not checked yet.</p> : (
              <div className="space-y-2">
                <p className="flex flex-wrap gap-2">
                  {q.eligibility.eligible ? <Badge tone="teal">Eligible</Badge> : q.eligibility.blocked ? <Badge tone="rose">Excluded</Badge> : <Badge tone="amber">Needs review</Badge>}
                  <Badge tone={q.eligibility.channels.email ? "teal" : "slate"}>Email {q.eligibility.channels.email ? "allowed" : "not allowed"}</Badge>
                  <Badge tone={q.eligibility.channels.sms ? "teal" : "slate"}>Text {q.eligibility.channels.sms ? "allowed" : "not allowed"}</Badge>
                </p>
                {q.eligibility.reasons.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">{q.eligibility.reasons.map((r) => <li key={r.code}>{r.detail}</li>)}</ul>}
              </div>
            )}
          </Section>

          <Section title="History">
            <Timeline items={q.events.map((e) => ({
              id: e.id,
              title: e.kind === "stage" ? `${QUOTATION_STAGE_LABELS[e.fromStage ?? ""] ?? e.fromStage} → ${QUOTATION_STAGE_LABELS[e.toStage ?? ""] ?? e.toStage}` : humanise(e.kind),
              note: e.note, at: formatDateTime(e.occurredAt),
            }))} />
          </Section>
        </div>
        <div className="space-y-6">
          <Section title="Actions"><QuotationActions q={q} canEdit={canEditClients(staff.role)} /></Section>
          <Section title="Linked records">
            {q.links.length === 0 ? <p className="text-sm text-muted">No campaigns, replies or jobs linked yet.</p> : (
              <ul className="space-y-1 text-sm">{q.links.map((l) => <li key={`${l.kind}-${l.targetId}`}><Badge tone="blue" dot={false}>{humanise(l.kind)}</Badge> <span className="text-xs text-muted">{formatDateTime(l.createdAt)}</span></li>)}</ul>
            )}
          </Section>
          <Section title="Previous versions" description="Every change to the quotation keeps the earlier version.">
            {q.versions.length === 0 ? <p className="text-sm text-muted">No earlier versions.</p> : (
              <ul className="space-y-2 text-sm">{q.versions.map((v) => (
                <li key={v.version} className="rounded-xl border border-line p-2">
                  <span className="font-semibold text-navy">Version {v.version}</span> <span className="text-xs text-muted">{formatDateTime(v.changedAt)}</span>
                  <div className="text-xs text-muted">{formatMoney(v.data.amount_pence ?? null, { unknown: "Amount unknown" })} · {QUOTATION_STATUS_LABELS[v.data.status] ?? v.data.status}{v.data.expires_on ? ` · expires ${formatBusinessDate(v.data.expires_on)}` : ""}</div>
                </li>
              ))}</ul>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}
