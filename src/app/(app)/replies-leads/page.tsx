import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DemoRepliesLeads } from "@/components/replies/demo-replies-leads";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SEGMENTS, DEMO_SEGMENT_KEYS } from "@/lib/demo/customer-database";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { listClientOptions } from "@/lib/data/contacts";
import { listCampaignChoices, listLeadWorkspace, listRevenueEntries } from "@/lib/data/workflow";

export const metadata: Metadata = { title: "Replies & Leads" };

export default function RepliesLeadsPage({ searchParams }: PageProps<"/replies-leads">) {
  if (IS_DEMO_MODE) {
    return (
      <>
        <PageHeader
          title="Replies & Leads"
          description="Analyse fictional customer replies with NRR 04, then decide and record what happens. You make every customer contact personally."
        />
        <DemoRepliesLeads segments={DEMO_SEGMENT_KEYS.map((k) => DEMO_SEGMENTS[k].label)} />
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Replies & Leads"
        description="Analyse customer replies with NRR 04, then decide and record what happens. You make every customer contact personally."
      />
      <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
        <LiveReplies searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function LiveReplies({ searchParams }: { searchParams: PageProps<"/replies-leads">["searchParams"] }) {
  const staff = await requireStaff();
  const requested = (await searchParams).reply;
  const initialReplyId = typeof requested === "string" ? requested.slice(0, 64) : undefined;
  const [clients, campaigns, workspace, sales] = await Promise.all([
    listClientOptions(), listCampaignChoices(), listLeadWorkspace(),
    // Related sales are a convenience on the lead: the page still works if they can't be loaded.
    listRevenueEntries().catch(() => null),
  ]);
  // When this data was read: shown next to Refresh, and the reference for "classification didn't complete".
  const loadedAt = new Date().toISOString();
  return (
    <DemoRepliesLeads
      segments={[]}
      live={{
        initialReplies: workspace.replies,
        clients: clients.filter((c) => !c.archived).map((c) => ({ id: c.id, businessName: c.businessName })),
        campaigns,
        canEdit: canEditClients(staff.role),
        initialReplyId,
        phase4: workspace.phase4,
        inbound: workspace.inbound,
        sales,
        loadedAt,
      }}
    />
  );
}
