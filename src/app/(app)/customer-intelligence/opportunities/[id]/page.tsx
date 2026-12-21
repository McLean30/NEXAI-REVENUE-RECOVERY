import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft, Bot, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Breadcrumbs, EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { DefinitionList, RiNotReady, RiRestricted, Section, Timeline, humanise } from "@/components/revenue-intelligence/shared";
import { ChannelChips, EvidenceNote, PriorityBreakdown, PriorityPill, ProtectionList, StageBadge, TypeBadge } from "@/components/customer-intelligence/shared";
import { OpportunityActions } from "@/components/customer-intelligence/opportunity-table";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getOpportunity, listAssignableStaff } from "@/lib/data/customer-intelligence";
import { STAGE_LABELS, TYPE_LABELS, type OpportunityStage } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate, londonToday } from "@/lib/revenue/dates";

export const metadata: Metadata = { title: "Opportunity" };

export default function OpportunityPage({ params }: PageProps<"/customer-intelligence/opportunities/[id]">) {
  if (IS_DEMO_MODE) return <RiRestricted title="Not available in demo mode" description="Opportunities come from real records." />;
  return <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live params={params} /></Suspense>;
}

const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }) : "—");

async function Live({ params }: { params: PageProps<"/customer-intelligence/opportunities/[id]">["params"] }) {
  const staff = await requireStaff();
  const { id } = await params;
  const [found, people] = await Promise.all([getOpportunity(id), listAssignableStaff()]);
  if (found === "not_ready") return <RiNotReady what="Customer Intelligence" />;
  if (!found) {
    return <Card><EmptyState headingLevel="h1" icon={<SearchX className="size-6" />} title="Opportunity not found" description="It doesn't exist, or your account can't see its client."
      action={<ButtonLink href="/customer-intelligence/opportunities" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Opportunity Centre</ButtonLink>} /></Card>;
  }
  const { opp: o, events, siblings } = found;
  const name = o.customerName ?? (o.contactId ? "Unnamed customer" : o.serviceLabel ?? "Diary capacity");
  const who = (uid: string | null) => (uid ? people.find((p) => p.id === uid)?.name ?? "Staff member" : "System");
  return (
    <>
      <Breadcrumbs items={[{ label: "Customer Intelligence", href: `/customer-intelligence?client=${o.clientId}` }, { label: "Opportunity Centre", href: `/customer-intelligence/opportunities?client=${o.clientId}` }, { label: name }]} />
      <PageHeader eyebrow={o.clientName} title={`${TYPE_LABELS[o.type]}: ${name}`} description={o.rationale} />
      <div className="mb-6 flex flex-wrap items-center gap-3"><PriorityPill priority={o.priority} /><TypeBadge type={o.type} /><StageBadge stage={o.stage} />{o.isPrimary && <span className="text-sm font-semibold text-brand">Primary opportunity for this customer</span>}</div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Section title="Why this was suggested">
            <DefinitionList items={[
              { term: "Customer", value: o.contactId ? <Link className="font-semibold text-brand" href={`/customer-databases/contacts/${o.contactId}`}>{name}</Link> : "No customer (capacity)" },
              { term: "Service", value: o.serviceLabel ?? "—" },
              { term: "Estimated value", value: <>{formatMoney(o.estimatedValuePence, { unknown: "Not recorded — no basis for an estimate" })}{o.valueBasis && <span className="block text-xs text-muted">{o.valueBasis}. An estimate, not revenue.</span>}</> },
              { term: "Confirmed revenue", value: o.confirmedRevenuePence > 0 ? formatMoney(o.confirmedRevenuePence) : "None yet (verified, attributed payments only)" },
              { term: "Contact window", value: o.windowFrom ? `${formatBusinessDate(o.windowFrom)}${o.windowTo ? ` – ${formatBusinessDate(o.windowTo)}` : ""}` : "—" },
              { term: "Evidence", value: <EvidenceNote quality={o.evidenceQuality} confidence={o.confidence} missing={o.missingData} /> },
              { term: "First found", value: dt(o.firstDetectedAt) },
              { term: "Last confirmed by a scan", value: dt(o.lastDetectedAt) },
              { term: "Last contact", value: dt(o.lastContactAt) },
              { term: "Next action", value: o.nextAction ? `${o.nextAction}${o.nextActionOn ? ` (by ${formatBusinessDate(o.nextActionOn)})` : ""}` : "—" },
              ...(o.snoozedUntil ? [{ term: "Snoozed until", value: formatBusinessDate(o.snoozedUntil) }] : []),
              ...(o.dismissalReason ? [{ term: "Dismissed because", value: o.dismissalReason }] : []),
            ]} />
          </Section>
          <Section title="Priority breakdown" description="Weighted from the factors that apply to this opportunity. A ranking for ordering work, not a probability.">
            <PriorityBreakdown reasons={o.priorityReasons} />
          </Section>
          <Section title="Linked records">
            <ul className="space-y-1 text-sm">
              {o.quotationId && <li><Link className="text-brand" href={`/revenue-intelligence/quotations/${o.quotationId}`}>Quotation</Link></li>}
              {o.slotId && <li><Link className="text-brand" href={`/revenue-intelligence/diary/${o.slotId}`}>Diary slot</Link></li>}
              {o.replyId && <li><Link className="text-brand" href="/replies-leads">Reply or lead</Link></li>}
              {o.campaignId && <li><Link className="text-brand" href={`/campaign-studio/${o.campaignId}`}>Email campaign draft</Link></li>}
              {o.smsCampaignId && <li><Link className="text-brand" href="/campaign-studio">Text campaign draft</Link></li>}
              {o.jobId && <li><Link className="text-brand" href={`/revenue-intelligence/jobs/${o.jobId}`}>Job</Link></li>}
              {!o.quotationId && !o.slotId && !o.replyId && !o.campaignId && !o.smsCampaignId && !o.jobId && <li className="text-muted">No linked records yet.</li>}
            </ul>
          </Section>
          <Section title="History">
            <Timeline items={events.map((e) => ({ id: e.id, title: e.kind === "stage" || e.kind === "outcome" ? `${humanise(e.kind)}: ${STAGE_LABELS[e.fromStage as OpportunityStage] ?? e.fromStage ?? "—"} → ${STAGE_LABELS[e.toStage as OpportunityStage] ?? e.toStage}` : humanise(e.kind), note: e.note, at: `${dt(e.occurredAt)} · ${who(e.actorId)}` }))} />
          </Section>
        </div>
        <div className="space-y-6">
          <Section title="Contact checks" description="Rechecked at approval, draft creation and before any send.">
            {o.contactId ? <><ChannelChips channels={o.eligibleChannels} blocked={o.contactBlocked} /><div className="mt-3"><ProtectionList reasons={o.blockedReasons} /></div></> : <p className="text-sm text-muted">No customer to contact.</p>}
          </Section>
          <Section title="Actions"><OpportunityActions id={o.id} stage={o.stage} today={londonToday()} staff={people} assignedTo={o.assignedTo} nextAction={o.nextAction} canEdit={canEditClients(staff.role)} /></Section>
          {siblings.length > 0 && (
            <Section title="Other opportunities for this customer">
              <ul className="space-y-2">{siblings.map((s) => <li key={s.id} className="flex items-center justify-between gap-2 text-sm"><Link className="text-brand" href={`/customer-intelligence/opportunities/${s.id}`}>{TYPE_LABELS[s.type]}</Link><span className="text-muted">{s.priority} · {STAGE_LABELS[s.stage]}</span></li>)}</ul>
            </Section>
          )}
          <Link href={`/atlas?ask=explain_opportunity&opportunity=${o.id}`} className="inline-flex items-center gap-2 text-sm font-semibold text-brand"><Bot className="size-4" aria-hidden />Ask Atlas to explain this</Link>
        </div>
      </div>
    </>
  );
}
