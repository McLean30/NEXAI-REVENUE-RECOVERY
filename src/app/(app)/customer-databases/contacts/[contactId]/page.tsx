import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Metadata } from "next";
import { Suspense } from "react";
import { ArrowLeft, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Breadcrumbs, EmptyState, Skeleton } from "@/components/ui/misc";
import { ContactWorkspace } from "@/components/contacts/contact-workspace";
import { DemoContactDetail } from "@/components/contacts/demo/demo-contact-detail";
import { IS_LIVE_MODE } from "@/lib/config";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { getContactDetail } from "@/lib/data/contacts";
import { CustomerIntelligencePanel } from "@/components/customer-intelligence/profile-panel";

export const metadata: Metadata = { title: "Customer record" };

export default function ContactPage({ params }: PageProps<"/customer-databases/contacts/[contactId]">) {
  if (!IS_LIVE_MODE) {
    return (
      <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
        <DemoContact params={params} />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
      <Contact params={params} />
    </Suspense>
  );
}

async function DemoContact({ params }: { params: PageProps<"/customer-databases/contacts/[contactId]">["params"] }) {
  const { contactId } = await params;
  return <DemoContactDetail contactId={contactId} />;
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
      <Suspense fallback={null}>
        <ConversationLink contactId={contactId} />
      </Suspense>
      <Suspense fallback={<Skeleton className="mt-6 h-64 rounded-2xl" />}>
        <CustomerIntelligencePanel contactId={contactId} />
      </Suspense>
    </>
  );
}

/** The customer's email and SMS conversation, if there is one (Build 3). */
async function ConversationLink({ contactId }: { contactId: string }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data, error } = await supabase.from("nrr_conversations").select("id, unread, last_message_at").eq("contact_id", contactId).maybeSingle();
  if (error || !data) return null;
  return (
    <p className="mt-6 rounded-2xl border border-line bg-surface p-4 text-sm shadow-card">
      <a className="font-semibold text-brand underline" href={`/replies-leads/conversations/${data.id}`}>Open this customer&apos;s conversation</a>
      {data.unread ? " · unread messages" : ""}
    </p>
  );
}
