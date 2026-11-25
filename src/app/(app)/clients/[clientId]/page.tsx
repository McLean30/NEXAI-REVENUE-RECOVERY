import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientDetail, DetailSkeleton } from "@/components/clients/client-detail";
import { LiveOneClient } from "@/components/data/live-client-data";
import { IS_LIVE_MODE } from "@/lib/config";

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
    <LiveOneClient clientId={clientId} withActivity>
      <ClientDetail clientId={clientId} />
    </LiveOneClient>
  );
}
