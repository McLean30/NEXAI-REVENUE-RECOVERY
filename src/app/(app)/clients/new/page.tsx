import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientEditor } from "@/components/clients/client-editor";
import { LiveLoading, LiveNoClients } from "@/components/data/live-client-data";
import { IS_LIVE_MODE } from "@/lib/config";

export const metadata: Metadata = { title: "Add client" };

export default function NewClientPage() {
  if (!IS_LIVE_MODE) return <ClientEditor />;
  return (
    <Suspense fallback={<LiveLoading><ClientEditor /></LiveLoading>}>
      <LiveNoClients>
        <ClientEditor />
      </LiveNoClients>
    </Suspense>
  );
}
