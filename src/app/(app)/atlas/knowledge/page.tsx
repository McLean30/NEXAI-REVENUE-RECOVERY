import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { ClientPicker } from "@/components/customer-intelligence/shared";
import { resolveClient } from "@/components/customer-intelligence/page-utils";
import { KnowledgeManager } from "@/components/conversations/knowledge-manager";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listKnowledge } from "@/lib/data/conversations";

export const metadata: Metadata = { title: "Client knowledge" };

export default function KnowledgePage({ searchParams }: PageProps<"/atlas/knowledge">) {
  return (
    <>
      <PageHeader title="Client knowledge" description="Approved facts Atlas may use when helping with replies: services, areas, hours, approved price ranges, FAQs, tone, exclusions and escalation contacts. Only published records are used." />
      <p className="-mt-2 mb-4 text-sm"><Link href="/atlas" className="font-semibold text-brand underline">Back to Atlas</Link></p>
      {IS_DEMO_MODE ? <RiNotReady what="Client knowledge" /> : <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>}
    </>
  );
}

async function Live({ searchParams }: { searchParams: PageProps<"/atlas/knowledge">["searchParams"] }) {
  const staff = await requireStaff();
  const { clients, client } = await resolveClient((await searchParams).client);
  if (!client) return <p className="text-sm text-muted">Add a client first.</p>;
  const records = await listKnowledge(client.id);
  if (records === "not_ready") return <RiNotReady what="Client knowledge" />;
  return (
    <>
      <ClientPicker action="/atlas/knowledge" clients={clients} clientId={client.id} />
      <KnowledgeManager clientId={client.id} records={records} isAdmin={staff.role === "owner" || staff.role === "admin"} canEdit={canEditClients(staff.role)} />
    </>
  );
}
