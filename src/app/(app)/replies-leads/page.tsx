import { UnmatchedSmsQueue } from "@/components/replies/unmatched-sms";
import { RepliesTabs } from "@/components/conversations/shared";
import { listUnmatchedSms } from "@/lib/data/sms";
import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DemoRepliesLeads } from "@/components/replies/demo-replies-leads";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SEGMENTS, DEMO_SEGMENT_KEYS } from "@/lib/demo/customer-database";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { listClientOptions } from "@/lib/data/contacts";
import { listCampaignChoices, listLeadWorkspace, listRevenueEntries } from "@/lib/data/workflow";
import { revenueLedgerActive } from "@/lib/data/revenue-source";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";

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
  const params = await searchParams;
  const requested = params.reply;
  let initialReplyId = typeof requested === "string" ? requested.slice(0, 64) : undefined;
  // From a phone alert: /replies-leads?inbound=<captured message id>. Opens its lead once NRR 04 has
  // classified it, otherwise its client with the captured reply highlighted (RLS decides what's visible).
  const inbound = await resolveInbound(params.inbound);
  if (inbound?.replyId) initialReplyId = inbound.replyId;
  const [clients, campaigns, workspace, sales, ledgerActive] = await Promise.all([
    listClientOptions(), listCampaignChoices(), listLeadWorkspace(),
    // Related sales are a convenience on the lead: the page still works if they can't be loaded.
    listRevenueEntries().catch(() => null),
    revenueLedgerActive(),
  ]);
  // When this data was read: shown next to Refresh, and the reference for "classification didn't complete".
  const loadedAt = new Date().toISOString();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const unmatched = isAdmin ? await listUnmatchedSms().catch(() => "not_ready" as const) : "not_ready";
  return (
    <>
    <RepliesTabs active="leads" isAdmin={isAdmin} />
    {unmatched !== "not_ready" && <UnmatchedSmsQueue items={unmatched} />}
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
        ledgerActive,
        loadedAt,
        currentUserId: staff.userId,
        ...(inbound && !inbound.replyId ? { initialClientId: inbound.clientId, highlightInboundId: inbound.id } : {}),
      }}
    />
    </>
  );
}

async function resolveInbound(value: unknown): Promise<{ id: string; clientId: string; replyId: string | null } | null> {
  if (typeof value !== "string" || !isUuid(value)) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data } = await supabase.from("nrr_inbound_messages").select("id, client_id, reply_id").eq("id", value).maybeSingle();
  if (!data?.client_id) return null;
  return { id: data.id, clientId: data.client_id, replyId: data.reply_id ?? null };
}
