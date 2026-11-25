import type { Metadata } from "next";
import { Plus } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/misc";
import { ClientList } from "@/components/clients/client-list";

export const metadata: Metadata = { title: "Clients" };

export default function ClientsPage() {
  return (
    <>
      <PageHeader
        title="Clients"
        description="Every business Nexai runs revenue recovery campaigns for, with their status, campaigns and results."
        actions={
          <ButtonLink href="/clients/new" icon={<Plus className="size-4" aria-hidden />}>
            Add client
          </ButtonLink>
        }
      />
      <ClientList />
    </>
  );
}
