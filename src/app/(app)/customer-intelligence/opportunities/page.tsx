import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiRestricted } from "@/components/revenue-intelligence/shared";
import { CiTabs } from "@/components/customer-intelligence/shared";
import { OpportunityListing } from "@/components/customer-intelligence/opportunity-listing";
import { one, resolveClient } from "@/components/customer-intelligence/page-utils";
import { requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { isUuid } from "@/lib/data/supabase-clients";

export const metadata: Metadata = { title: "Opportunity Centre" };

export default function OpportunityCentrePage({ searchParams }: PageProps<"/customer-intelligence/opportunities">) {
  return (
    <>
      <PageHeader eyebrow="Customer intelligence" title="Opportunity Centre"
        description="Every opportunity the scanner has found, with its evidence, priority and contact checks. Approving one doesn't send anything; outcomes after contact come from the linked records." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="The Opportunity Centre works from real records." /> : (
        <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>
      )}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/customer-intelligence/opportunities">["searchParams"] }) {
  await requireStaff();
  const params = await searchParams;
  const { clients } = await resolveClient(undefined);
  const wanted = one(params.client);
  const clientId = wanted && isUuid(wanted) && clients.some((c) => c.id === wanted) ? wanted : null;
  return (
    <>
      <CiTabs active="/customer-intelligence/opportunities" clientId={clientId} />
      <OpportunityListing basePath="/customer-intelligence/opportunities" params={params} clientId={clientId} clients={clients} showCategory showClientFilter />
    </>
  );
}
