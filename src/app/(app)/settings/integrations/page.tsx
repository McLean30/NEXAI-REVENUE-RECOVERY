import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiRestricted } from "@/components/revenue-intelligence/shared";
import { ControlCentre } from "@/components/integrations/control-centre";
import { IS_DEMO_MODE } from "@/lib/config";
import { getIntegrationCentre } from "@/lib/data/integrations";

export const metadata: Metadata = { title: "Integrations" };

export default function IntegrationsPage() {
  return (
    <>
      <PageHeader title="Integration Control Centre" description="What is connected, what is live, what is still simulated, and the emergency stop. Owner and admin only. No secret values are shown." />
      <p className="-mt-2 mb-4 text-sm"><Link href="/settings" className="font-semibold text-brand underline">Back to Settings</Link></p>
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="The control centre manages the live system." /> : <Suspense fallback={<Skeleton className="h-[40rem] rounded-2xl" />}><Live /></Suspense>}
    </>
  );
}

async function Live() {
  const data = await getIntegrationCentre();
  if (data === "forbidden") return <RiRestricted title="Owners and admins only" description="Integration settings and the emergency stop are restricted." />;
  return <ControlCentre data={data} />;
}
