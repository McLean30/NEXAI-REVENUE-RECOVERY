"use client";

import { ArrowLeft, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { clientRepository, useClientData } from "@/lib/data/use-clients";
import { ClientForm } from "./client-form";

/** Create form (no clientId) or edit form for an existing demo client. */
export function ClientEditor({ clientId }: { clientId?: string }) {
  const { ready, clients } = useClientData();

  if (!clientId) {
    return (
      <>
        <PageHeader
          title="Add client"
          description="Set up a new client business. You can add campaigns and customer data in later milestones."
          breadcrumbs={[{ label: "Clients", href: "/clients" }, { label: "Add client" }]}
        />
        <ClientForm repository={clientRepository} />
      </>
    );
  }

  if (!ready) {
    return (
      <div aria-busy="true" aria-label="Loading client">
        <Skeleton className="mb-4 h-4 w-48" />
        <Skeleton className="mb-8 h-8 w-72" />
        <div className="space-y-6">
          <Skeleton className="h-64 rounded-2xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      </div>
    );
  }

  const client = clients.find((c) => c.id === clientId);
  if (!client) {
    return (
      <Card>
        <EmptyState
          icon={<SearchX className="size-6" />}
          headingLevel="h1"
          title="Client not found"
          description="This client doesn't exist in this browser's demo data."
          action={
            <ButtonLink href="/clients" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>
              Back to clients
            </ButtonLink>
          }
        />
      </Card>
    );
  }

  return (
    <>
      <PageHeader
        title={`Edit ${client.businessName}`}
        description="Update the client's details and commercial terms."
        breadcrumbs={[
          { label: "Clients", href: "/clients" },
          { label: client.businessName, href: `/clients/${client.id}` },
          { label: "Edit" },
        ]}
      />
      {/* Re-key on updatedAt: the page may be kept mounted (hidden) by Next.js, so
          the form must restart from the latest saved record, not stale state. */}
      <ClientForm key={`${client.id}:${client.updatedAt}`} repository={clientRepository} client={client} />
    </>
  );
}
