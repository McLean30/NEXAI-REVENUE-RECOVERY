import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady, RiRestricted, Section } from "@/components/revenue-intelligence/shared";
import { CiTabs, ClientPicker } from "@/components/customer-intelligence/shared";
import { RuleSummary, SegmentBuilder, SegmentRowActions } from "@/components/customer-intelligence/segment-builder";
import { one, resolveClient } from "@/components/customer-intelligence/page-utils";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listDynamicSegments } from "@/lib/data/customer-intelligence";

export const metadata: Metadata = { title: "Customer Segments" };

export default function SegmentsPage({ searchParams }: PageProps<"/customer-intelligence/segments">) {
  return (
    <>
      <PageHeader eyebrow="Customer intelligence" title="Customer Segments"
        description="Build audiences from service history, value, dormancy, quotations, engagement, location, bookings and opportunities, with nested AND/OR rules. Counts and samples update as you edit." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Segments work from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }) : "never");

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence/segments">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const { clients, client } = await resolveClient(params.client);
  if (!client) return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client to build segments." /></Card>;
  const showArchived = one(params.archived) === "1";
  const segments = await listDynamicSegments(client.id, showArchived);
  if (segments === "not_ready") return (<><CiTabs active="/customer-intelligence/segments" /><RiNotReady what="Customer Intelligence" /></>);
  const editId = one(params.edit);
  const editing = segments.find((s) => s.id === editId) ?? null;
  const canEdit = canEditClients(staff.role);
  return (
    <div className="space-y-6">
      <CiTabs active="/customer-intelligence/segments" clientId={client.id} />
      <ClientPicker action="/customer-intelligence/segments" clients={clients} clientId={client.id} />
      <Section title={editing ? `Edit "${editing.name}"` : "New segment"} action={editing ? <Link className="text-sm font-semibold text-brand" href={`/customer-intelligence/segments?client=${client.id}`}>Start a new one</Link> : undefined}>
        <SegmentBuilder key={editing?.id ?? "new"} clientId={client.id} initial={editing ? { id: editing.id, name: editing.name, description: editing.description, rule: editing.rule } : null} canEdit={canEdit} />
      </Section>
      <Section title="Saved segments" description="Dynamic: recalculate to refresh membership. Simple filter and membership segments are under Customer Databases."
        action={<Link className="text-sm font-semibold text-brand" href={`/customer-intelligence/segments?client=${client.id}${showArchived ? "" : "&archived=1"}`}>{showArchived ? "Hide archived" : "Show archived"}</Link>}>
        {segments.length === 0 ? <p className="text-sm text-muted">No saved dynamic segments yet.</p> : (
          <ul className="divide-y divide-line">
            {segments.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start gap-3 py-3">
                <div className="min-w-0 flex-[1_1_20rem]">
                  <Link href={`/customer-intelligence/segments?client=${client.id}&edit=${s.id}`} className="font-semibold text-navy hover:text-brand">{s.name}</Link>
                  {s.archivedAt && <span className="ml-2 text-xs text-muted">Archived</span>}
                  {s.description && <p className="text-xs text-muted">{s.description}</p>}
                  <div className="mt-1"><RuleSummary rule={s.rule} /></div>
                  <p className="mt-1 text-xs text-muted"><strong className="text-navy">{s.members.toLocaleString("en-GB")}</strong> customers when last recalculated ({dt(s.recalculatedAt)})</p>
                </div>
                <SegmentRowActions segment={{ id: s.id, name: s.name, archived: Boolean(s.archivedAt) }} canEdit={canEdit} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
