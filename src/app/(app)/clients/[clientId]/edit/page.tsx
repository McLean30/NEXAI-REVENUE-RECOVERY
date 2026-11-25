import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientEditor } from "@/components/clients/client-editor";
import { LiveOneClient } from "@/components/data/live-client-data";
import { Skeleton } from "@/components/ui/misc";
import { IS_LIVE_MODE } from "@/lib/config";

export const metadata: Metadata = { title: "Edit client" };

export default function EditClientPage({ params }: PageProps<"/clients/[clientId]/edit">) {
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
      <EditorFromParams params={params} />
    </Suspense>
  );
}

async function EditorFromParams({ params }: { params: PageProps<"/clients/[clientId]/edit">["params"] }) {
  const clientId = decodeURIComponent((await params).clientId);
  if (!IS_LIVE_MODE) return <ClientEditor clientId={clientId} />;
  return (
    <LiveOneClient clientId={clientId}>
      <ClientEditor clientId={clientId} />
    </LiveOneClient>
  );
}
