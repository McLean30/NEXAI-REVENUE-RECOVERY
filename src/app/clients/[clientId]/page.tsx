import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientDetail, DetailSkeleton } from "@/components/clients/client-detail";

export const metadata: Metadata = { title: "Client workspace" };

/*
 * Client ids are created in the browser in demo mode, so this route cannot be
 * prerendered per client. Params are awaited inside <Suspense> (required by
 * Cache Components) so the page shell still renders instantly.
 */
export default function ClientPage({ params }: PageProps<"/clients/[clientId]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <ClientDetailFromParams params={params} />
    </Suspense>
  );
}

async function ClientDetailFromParams({ params }: { params: PageProps<"/clients/[clientId]">["params"] }) {
  const { clientId } = await params;
  return <ClientDetail clientId={decodeURIComponent(clientId)} />;
}
