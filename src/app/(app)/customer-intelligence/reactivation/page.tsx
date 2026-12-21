import type { Metadata } from "next";
import { Suspense } from "react";
import { Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { RiRestricted, Section } from "@/components/revenue-intelligence/shared";
import { CiTabs, ClientPicker } from "@/components/customer-intelligence/shared";
import { OpportunityListing } from "@/components/customer-intelligence/opportunity-listing";
import { ScanPanel } from "@/components/customer-intelligence/scan-panel";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getIntelSettings } from "@/lib/data/customer-intelligence";
import { REACTIVATION_TYPES } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";

export const metadata: Metadata = { title: "Predictive reactivation" };

export default function ReactivationPage({ searchParams }: PageProps<"/customer-intelligence/reactivation">) {
  return (
    <>
      <PageHeader eyebrow="Customer intelligence" title="Predictive reactivation"
        description="Customers who are due a service, have gone quiet, buy regularly or showed interest, ranked from their own records. Missing history is never treated as dormancy, and customers with a matching booking are left out." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Reactivation works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence/reactivation">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const { clients, client } = await resolveClient(params.client);
  if (!client) return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client to use reactivation." /></Card>;
  const settings = await getIntelSettings(client.id);
  return (
    <div className="space-y-6">
      <CiTabs active="/customer-intelligence/reactivation" clientId={client.id} />
      <ClientPicker action="/customer-intelligence/reactivation" clients={clients} clientId={client.id} />
      <Section title="How customers are chosen" description={settings === "not_ready" ? undefined : `Recently dormant after ${settings.emerging_dormant_months} months, long-term after ${settings.long_dormant_months}; high value from ${formatMoney(settings.high_value_pence, { whole: true })}. Change these in the Service Catalogue settings.`}>
        <ul className="grid gap-2 text-sm text-ink sm:grid-cols-2">
          <li><strong>Service due / overdue:</strong> the approved service&apos;s repeat interval from the last completed job or recorded service (calendar months), or the customer&apos;s own next-service date.</li>
          <li><strong>Dormancy:</strong> months since the last purchase, service or job. One per customer; high value takes precedence.</li>
          <li><strong>Repeat business:</strong> customers with 2+ completed jobs whose usual gap has passed.</li>
          <li><strong>Seasonal:</strong> a seasonal service the customer had before, as its season starts.</li>
        </ul>
        <div className="mt-4"><ScanPanel clientId={client.id} clientName={client.name} isAdmin={staff.role === "owner" || staff.role === "admin"} canEdit={canEditClients(staff.role)} defaultTypes={REACTIVATION_TYPES} /></div>
      </Section>
      <OpportunityListing basePath="/customer-intelligence/reactivation" params={params} clientId={client.id} clients={clients} fixedTypes={REACTIVATION_TYPES} allowedTypes={REACTIVATION_TYPES} />
    </div>
  );
}
