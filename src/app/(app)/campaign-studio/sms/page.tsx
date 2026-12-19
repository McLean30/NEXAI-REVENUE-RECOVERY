import type { Metadata } from "next";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { SmsNotReady } from "@/components/sms/not-ready";
import { SmsCampaignList } from "@/components/sms/sms-campaign-list";
import { SmsPlayground } from "@/components/sms/sms-playground";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listClientOptions } from "@/lib/data/contacts";
import { listSmsCampaigns } from "@/lib/data/sms";
import { listLiveCampaigns } from "@/lib/data/workflow";

export const metadata: Metadata = { title: "SMS campaigns" };

export default function SmsCampaignsPage() {
  return (
    <>
      <PageHeader
        title="SMS campaigns"
        breadcrumbs={[{ label: "Campaign Studio", href: "/campaign-studio" }, { label: "SMS" }]}
        description="Write texts, see exactly who can receive them, and prepare them for approval. Sending is switched off: batches run as simulations."
        actions={<ButtonLink href="/campaign-studio" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Email campaigns</ButtonLink>}
      />
      <Suspense fallback={<Skeleton className="h-[28rem] rounded-2xl" />}>
        {IS_DEMO_MODE ? <SmsPlayground clientName="ABC Heating" /> : <Live />}
      </Suspense>
    </>
  );
}

async function Live() {
  const staff = await requireStaff();
  const [campaigns, clients, drafts] = await Promise.all([listSmsCampaigns(), listClientOptions(), listLiveCampaigns()]);
  if (campaigns === "not_ready") return <SmsNotReady />;
  return (
    <SmsCampaignList
      campaigns={campaigns}
      clients={clients.filter((c) => !c.archived)}
      emailCampaigns={drafts.map((d) => ({ id: d.id, clientId: d.clientId, name: d.campaignName }))}
      canCreate={canEditClients(staff.role)}
    />
  );
}
