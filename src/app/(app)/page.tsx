import { Suspense } from "react";
import { Plus } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/misc";
import { OverviewDashboard } from "@/components/dashboard/overview-dashboard";
import { LiveAllClients, LiveLoading } from "@/components/data/live-client-data";
import { IS_LIVE_MODE } from "@/lib/config";
import { listLiveCampaigns, listRepliesForReport, listRevenueEntries } from "@/lib/data/workflow";
import { getLedgerTotals } from "@/lib/data/revenue-source";
import { computeLiveOverview } from "@/lib/data/live-overview";
import { AttentionQueue } from "@/components/dashboard/attention-queue";
import { getAttentionQueue } from "@/lib/data/attention";
import { CustomerIntelligenceHome } from "@/components/customer-intelligence/home-section";

export default function OverviewPage({ searchParams }: PageProps<"/">) {
  return (
    <>
      <PageHeader
        title="Nexai Revenue Recovery"
        description="Your client campaigns, revenue opportunities and results in one place."
        actions={
          <ButtonLink href="/clients/new" icon={<Plus className="size-4" aria-hidden />}>
            Add client
          </ButtonLink>
        }
      />
      {IS_LIVE_MODE ? (
        <Suspense fallback={<LiveLoading><OverviewDashboard /></LiveLoading>}>
          <LiveAllClients>
            <LiveAttention searchParams={searchParams} />
            <CustomerIntelligenceHome />
            <LiveOverviewDashboard />
          </LiveAllClients>
        </Suspense>
      ) : (
        <OverviewDashboard />
      )}
    </>
  );
}

async function LiveOverviewDashboard() {
  const [campaigns, { replies }, revenue, ledger] = await Promise.all([listLiveCampaigns(), listRepliesForReport(), listRevenueEntries(), getLedgerTotals().catch(() => "not_ready" as const)]);
  return <OverviewDashboard live={computeLiveOverview(campaigns, replies, revenue, ledger === "not_ready" ? null : ledger)} />;
}

async function LiveAttention({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const params = await searchParams;
  // The queue is additive: if any of it can't be read, the rest of the dashboard still shows.
  const q = await getAttentionQueue(params.client).catch(() => null);
  return q ? <AttentionQueue q={q} /> : null;
}
