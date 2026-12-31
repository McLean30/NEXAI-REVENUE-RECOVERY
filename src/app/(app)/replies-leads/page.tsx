import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { DemoRepliesLeads } from "@/components/replies/demo-replies-leads";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SEGMENTS, DEMO_SEGMENT_KEYS } from "@/lib/demo/customer-database";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";

export const metadata: Metadata = { title: "Replies & Leads" };

/**
 * Replies & Leads opens on the Conversations inbox. Older links still work:
 *  - /replies-leads?inbound=<captured message> (phone alerts): its conversation once the reply is in one,
 *    otherwise the Leads view with the captured reply highlighted;
 *  - /replies-leads?reply=<lead>: the Leads view with that lead open.
 */
export default function RepliesLeadsPage({ searchParams }: PageProps<"/replies-leads">) {
  if (IS_DEMO_MODE) {
    return (
      <>
        <PageHeader title="Replies & Leads"
          description="Analyse fictional customer replies with NRR 04, then decide and record what happens. You make every customer contact personally." />
        <DemoRepliesLeads segments={DEMO_SEGMENT_KEYS.map((k) => DEMO_SEGMENTS[k].label)} />
      </>
    );
  }
  return <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}><Route searchParams={searchParams} /></Suspense>;
}

async function Route({ searchParams }: { searchParams: PageProps<"/replies-leads">["searchParams"] }): Promise<never> {
  await requireStaff();
  const params = await searchParams;
  const pass = new URLSearchParams();
  for (const key of ["reply", "inbound"]) { const v = params[key]; if (typeof v === "string" && v.length <= 64) pass.set(key, v); }
  const inbound = typeof params.inbound === "string" && isUuid(params.inbound) ? params.inbound : null;
  const replyParam = typeof params.reply === "string" && isUuid(params.reply) ? params.reply : null;
  if (inbound || replyParam) {
    // Row-level security decides what this person may open; anything not visible falls through to the Leads view.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const supabase = (await createSupabaseServerClient()) as any;
    let replyId = replyParam;
    if (!replyId && inbound) {
      const { data: msg } = await supabase.from("nrr_inbound_messages").select("reply_id").eq("id", inbound).maybeSingle();
      replyId = msg?.reply_id ?? null;
    }
    if (replyId) {
      const { data: cm } = await supabase.from("nrr_conversation_messages").select("conversation_id").eq("reply_id", replyId).limit(1).maybeSingle();
      if (cm?.conversation_id) redirect(`/replies-leads/conversations/${cm.conversation_id}`);
    }
  }
  redirect(pass.size ? `/replies-leads/leads?${pass.toString()}` : "/replies-leads/conversations");
}
