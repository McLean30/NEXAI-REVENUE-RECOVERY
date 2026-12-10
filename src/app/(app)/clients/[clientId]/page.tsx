import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientDetail, DetailSkeleton } from "@/components/clients/client-detail";
import { LiveOneClient } from "@/components/data/live-client-data";
import { IS_LIVE_MODE } from "@/lib/config";
import { ReplyMailboxesCard } from "@/components/clients/reply-mailboxes";
import { listReplyMailboxes } from "@/lib/data/reply-mailboxes";
import { ClientSenderCard } from "@/components/clients/client-sender";
import { getClientSender } from "@/lib/data/client-sender";

export const metadata: Metadata = { title: "Client workspace" };

/*
 * Params are awaited inside <Suspense> (required by Cache Components). In live
 * mode the id is only a filter: Row Level Security decides whether the
 * signed-in user may see the client.
 */
export default function ClientPage({ params }: PageProps<"/clients/[clientId]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <ClientDetailFromParams params={params} />
    </Suspense>
  );
}

async function ClientDetailFromParams({ params }: { params: PageProps<"/clients/[clientId]">["params"] }) {
  const clientId = decodeURIComponent((await params).clientId);
  if (!IS_LIVE_MODE) return <ClientDetail clientId={clientId} />;
  return (
    <>
      <LiveOneClient clientId={clientId} withActivity>
        <ClientDetail clientId={clientId} />
      </LiveOneClient>
      <Suspense fallback={null}>
        <CampaignSender clientId={clientId} />
      </Suspense>
      <Suspense fallback={null}>
        <ReplyMailboxes clientId={clientId} />
      </Suspense>
    </>
  );
}

/** Campaign reply mailboxes (automatic reply tracking). Hidden until the database update is applied. */
async function ReplyMailboxes({ clientId }: { clientId: string }) {
  const data = await listReplyMailboxes(clientId);
  if (data === "not_ready") return null;
  return (
    <div className="mt-6 lg:mt-8">
      <ReplyMailboxesCard clientId={clientId} mailboxes={data.mailboxes} canManage={data.canManage} captureConfigured={data.captureConfigured} />
    </div>
  );
}

/** The client's own campaign sender (live sending). Hidden until the database update is applied. */
async function CampaignSender({ clientId }: { clientId: string }) {
  const data = await getClientSender(clientId);
  if (!data || data === "not_ready") return null;
  return (
    <div className="mt-6 lg:mt-8">
      <ClientSenderCard clientId={clientId} name={data.name} email={data.email} canManage={data.canManage} />
    </div>
  );
}
