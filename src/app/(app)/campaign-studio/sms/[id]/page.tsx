import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { SmsCampaignWorkspace } from "@/components/sms/sms-campaign-workspace";
import { IS_DEMO_MODE } from "@/lib/config";
import { getSmsCampaign, smsSwitches } from "@/lib/data/sms";
import { SmsNotReady } from "@/components/sms/not-ready";

/** NRR 07 (SMS) can take up to 55 s to answer now that it looks up each Textbee message id. */
export const maxDuration = 90;

export const metadata: Metadata = { title: "SMS campaign" };

export default function SmsCampaignPage({ params }: PageProps<"/campaign-studio/sms/[id]">) {
  if (IS_DEMO_MODE) return <Missing />;
  return (
    <Suspense fallback={<Skeleton className="h-[36rem] rounded-2xl" />}>
      <Detail params={params} />
    </Suspense>
  );
}

async function Detail({ params }: { params: PageProps<"/campaign-studio/sms/[id]">["params"] }) {
  const { id } = await params;
  const c = await getSmsCampaign(id);
  if (c === "not_ready") return <SmsNotReady />;
  if (!c) return <Missing />;
  return (
    <>
      <PageHeader
        title={c.name}
        breadcrumbs={[{ label: "Campaign Studio", href: "/campaign-studio" }, { label: "SMS", href: "/campaign-studio/sms" }, { label: c.clientName }]}
        description={`SMS campaign for ${c.clientName}.`}
      />
      <p className="-mt-2 mb-4 text-sm"><Link href={`/campaign-studio/personalisation?kind=sms_campaign&id=${id}`} className="font-semibold text-brand underline" data-testid="pz-link">
        Preview personalised texts and exclusions</Link></p>
      <SmsCampaignWorkspace campaign={c} switches={smsSwitches()} />
    </>
  );
}

function Missing() {
  return (
    <Card>
      <EmptyState
        headingLevel="h1"
        icon={<SearchX className="size-6" />}
        title="SMS campaign not found"
        description="It doesn't exist, or your account doesn't have access to its client."
        action={<ButtonLink href="/campaign-studio/sms" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Back to SMS campaigns</ButtonLink>}
      />
    </Card>
  );
}
