import type { Metadata } from "next";
import { Suspense } from "react";
import { Lock } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { ImportWizard } from "@/components/contacts/import-wizard";
import { CustomerDatabasesPlaceholder } from "@/components/contacts/customer-databases-placeholder";
import { IS_LIVE_MODE } from "@/lib/config";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { listClientOptions } from "@/lib/data/contacts";

export const metadata: Metadata = { title: "Upload customer database" };

export default function ImportPage({ searchParams }: PageProps<"/customer-databases/import">) {
  if (!IS_LIVE_MODE) return <CustomerDatabasesPlaceholder />;
  return (
    <>
      <PageHeader
        title="Upload customer database"
        description="Analyse, map and check a client's customer list (CSV or Excel). Nothing is saved until you confirm."
        breadcrumbs={[{ label: "Customer Databases", href: "/customer-databases" }, { label: "Upload" }]}
      />
      <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
        <Wizard searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Wizard({ searchParams }: { searchParams: PageProps<"/customer-databases/import">["searchParams"] }) {
  const staff = await requireStaff();
  if (!canEditClients(staff.role)) {
    return (
      <Card>
        <EmptyState icon={<Lock className="size-6" />} title="Read-only access" description="Your role can view customer databases but not import contacts." action={<ButtonLink href="/customer-databases" variant="secondary">Back</ButtonLink>} />
      </Card>
    );
  }
  const [clients, params] = await Promise.all([listClientOptions(), searchParams]);
  const requested = Array.isArray(params.client) ? params.client[0] : params.client;
  return <ImportWizard clients={clients} initialClientId={requested ?? null} />;
}
