import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DefinitionList, RiNotReady, RiRestricted, Section, Timeline, humanise } from "@/components/revenue-intelligence/shared";
import { SlotWorkspace } from "@/components/revenue-intelligence/diary-client";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getSlot } from "@/lib/data/revenue-intelligence";
import { formatBusinessDate } from "@/lib/revenue/dates";
import { formatMoney } from "@/lib/revenue/money";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Availability" };

export default function SlotPage({ params }: PageProps<"/revenue-intelligence/diary/[id]">) {
  if (IS_DEMO_MODE) return <RiRestricted title="Not available in demo mode" description="Fill My Diary works from real records." />;
  return <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Live params={params} /></Suspense>;
}

async function Live({ params }: { params: PageProps<"/revenue-intelligence/diary/[id]">["params"] }) {
  const staff = await requireStaff();
  const { id } = await params;
  const s = await getSlot(id);
  if (s === "not_ready") return <RiNotReady what="Fill My Diary" />;
  if (!s) notFound();
  const free = Math.max(0, s.total - s.held - s.confirmed);
  return (
    <>
      <PageHeader eyebrow={s.clientName} title={`${s.serviceCategory} · ${formatBusinessDate(s.date)}, ${s.start}–${s.end}`}
        breadcrumbs={[{ label: "Fill My Diary", href: `/revenue-intelligence/diary?date=${s.date}` }, { label: `${s.start} ${s.serviceCategory}` }]}
        actions={<Badge tone={s.status === "open" ? "amber" : s.status === "filled" ? "teal" : "slate"}>{s.status === "open" ? `${free} of ${s.total} free` : humanise(s.status)}</Badge>} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <Section title="Find customers and fill this slot">
            <SlotWorkspace slot={{ id: s.id, clientId: s.clientId, status: s.status, total: s.total, held: s.held, confirmed: s.confirmed }}
              shortlist={s.shortlist} claims={s.claims.map((c) => ({ id: c.id, name: c.name, kind: c.kind, status: c.status, expiresAt: c.expiresAt, contactId: c.contactId }))}
              releases={s.releases} canEdit={canEditClients(staff.role)} />
          </Section>
        </div>
        <div className="space-y-6">
          <Section title="Details">
            <DefinitionList items={[
              { term: "Places", value: `${s.total} (${s.confirmed} booked, ${s.held} on hold)` },
              { term: "Duration", value: `${s.durationMinutes} minutes` },
              { term: "Engineer", value: s.engineer ?? "Not recorded" },
              { term: "Areas covered", value: s.serviceArea.length ? s.serviceArea.join(", ") : "Not set (locations need manual review)" },
              { term: "Base postcode", value: s.postcode ?? "Not recorded" },
              { term: "Minimum notice", value: `${s.minNoticeHours} hours` },
              { term: "Hold length", value: `${s.holdMinutes} minutes` },
              { term: "Estimated value per job", value: s.estimatedValuePence === null ? "Not recorded" : `${formatMoney(s.estimatedValuePence)} (estimate)` },
              { term: "Waiting list", value: `${s.waitlist} customers` },
              ...(s.cancellationReason ? [{ term: "Cancellation reason", value: s.cancellationReason }] : []),
              ...(s.notes ? [{ term: "Notes", value: s.notes }] : []),
            ]} />
          </Section>
          <Section title="Waiting list">
            {s.waiting.length === 0 ? <p className="text-sm text-muted">Nobody waiting.</p> : <ul className="space-y-1 text-sm">{s.waiting.map((w) => <li key={w.contactId}>{w.name} <Badge tone="slate">{humanise(w.status)}</Badge></li>)}</ul>}
            <p className="mt-2 text-xs text-muted">Kept when the slot fills. Customers are offered freed places only by a person.</p>
          </Section>
          <Section title="History">
            <Timeline items={s.events.map((e, i) => ({ id: i, title: humanise(e.kind), at: formatDateTime(e.occurredAt) }))} />
          </Section>
        </div>
      </div>
    </>
  );
}
