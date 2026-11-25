import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientEditor } from "@/components/clients/client-editor";
import { Skeleton } from "@/components/ui/misc";

export const metadata: Metadata = { title: "Edit client" };

export default function EditClientPage({ params }: PageProps<"/clients/[clientId]/edit">) {
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
      <EditorFromParams params={params} />
    </Suspense>
  );
}

async function EditorFromParams({ params }: { params: PageProps<"/clients/[clientId]/edit">["params"] }) {
  const { clientId } = await params;
  return <ClientEditor clientId={decodeURIComponent(clientId)} />;
}
