import type { Metadata } from "next";
import { Suspense } from "react";
import { ArrowLeft, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Breadcrumbs, EmptyState, Skeleton } from "@/components/ui/misc";
import { ContactWorkspace } from "@/components/contacts/contact-workspace";
import { CustomerDatabasesPlaceholder } from "@/components/contacts/customer-databases-placeholder";
import { IS_LIVE_MODE } from "@/lib/config";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { getContactDetail } from "@/lib/data/contacts";

export const metadata: Metadata = { title: "Customer record" };

export default function ContactPage({ params }: PageProps<"/customer-databases/contacts/[contactId]">) {
  if (!IS_LIVE_MODE) return <CustomerDatabasesPlaceholder />;
  return (
    <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
      <Contact params={params} />
    </Suspense>
  );
}

async function Contact({ params }: { params: PageProps<"/customer-databases/contacts/[contactId]">["params"] }) {
  const staff = await requireStaff();
  const { contactId } = await params;
  const detail = await getContactDetail(contactId);
  if (!detail) {
    return (
      <Card>
        <EmptyState
          headingLevel="h1"
          icon={<SearchX className="size-6" />}
          title="Customer not found"
          description="This customer doesn't exist, or your account doesn't have access to their client."
          action={<ButtonLink href="/customer-databases" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Back to customer databases</ButtonLink>}
        />
      </Card>
    );
  }
  return (
    <>
      <Breadcrumbs
        items={[
          { label: "Customer Databases", href: `/customer-databases?client=${detail.contact.client_id}` },
          { label: detail.clientName, href: `/customer-databases?client=${detail.contact.client_id}` },
          { label: "Customer" },
        ]}
      />
      <ContactWorkspace
        {...detail}
        canEdit={canEditClients(staff.role)}
        isAdmin={staff.role === "owner" || staff.role === "admin"}
      />
    </>
  );
}
