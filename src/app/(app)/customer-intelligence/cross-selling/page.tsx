import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady, RiRestricted, Section } from "@/components/revenue-intelligence/shared";
import { CiTabs, ClientPicker } from "@/components/customer-intelligence/shared";
import { OpportunityListing } from "@/components/customer-intelligence/opportunity-listing";
import { ScanPanel } from "@/components/customer-intelligence/scan-panel";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listCrossSellRules, listServices } from "@/lib/data/customer-intelligence";

export const metadata: Metadata = { title: "Cross-selling" };

export default function CrossSellingPage({ searchParams }: PageProps<"/customer-intelligence/cross-selling">) {
  return (
    <>
      <PageHeader eyebrow="Customer intelligence" title="Cross-selling"
        description="Suggestions come only from approved rules and recorded purchases: never from guesses about faults, needs or equipment. Each one explains which rule and which record it came from." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Cross-selling works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence/cross-selling">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const { clients, client } = await resolveClient(params.client);
  if (!client) return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client to use cross-selling." /></Card>;
  const [services, rules] = await Promise.all([listServices(client.id), listCrossSellRules(client.id)]);
  if (services === "not_ready" || rules === "not_ready") return <RiNotReady what="Customer Intelligence" />;
  const name = (id: string) => services.find((s) => s.id === id)?.name ?? "Unknown service";
  const live = rules.filter((r) => r.active && r.approvedAt);
  return (
    <div className="space-y-6">
      <CiTabs active="/customer-intelligence/cross-selling" clientId={client.id} />
      <ClientPicker action="/customer-intelligence/cross-selling" clients={clients} clientId={client.id} />
      <Section title="Rules in use" description={`${live.length} approved and active of ${rules.length}. Only owners and admins can change rules.`}
        action={<Link className="text-sm font-semibold text-brand" href={`/customer-intelligence/catalogue?client=${client.id}#rules`}>Manage rules</Link>}>
        {rules.length === 0 ? <p className="text-sm text-muted">No cross-selling rules yet. Add them in the Service Catalogue.</p> : (
          <ul className="divide-y divide-line">
            {rules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 flex-[1_1_18rem]"><strong className="text-navy">{name(r.sourceServiceId)} → {name(r.targetServiceId)}</strong><span className="block text-xs text-muted">{r.rationale} · {r.minMonths}–{r.maxMonths ?? "any"} months after · evidence: {r.requiredEvidence.replace("_", " ")}{r.excludeIfOwned ? " · skipped if already bought" : ""}</span></span>
                <Badge tone={r.active && r.approvedAt ? "teal" : r.approvedAt ? "slate" : "amber"}>{r.active && r.approvedAt ? "In use" : r.approvedAt ? "Inactive" : "Awaiting approval"}</Badge>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4"><ScanPanel clientId={client.id} clientName={client.name} isAdmin={staff.role === "owner" || staff.role === "admin"} canEdit={canEditClients(staff.role)} defaultTypes={["cross_sell"]} /></div>
      </Section>
      <OpportunityListing basePath="/customer-intelligence/cross-selling" params={params} clientId={client.id} clients={clients} fixedTypes={["cross_sell"]} allowedTypes={["cross_sell"]} />
    </div>
  );
}
