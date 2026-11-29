import "server-only";
import { ArrowLeft, SearchX, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/misc";
import { DemoEligibilityBadge } from "./demo-eligibility-badge";
import {
  CUSTOMER_STATUSES, DEMO_BUSINESS, DEMO_SEGMENTS, SUPPRESSION_STATUSES, eligibilityIndicator, getDemoContact, daysBetween, DEMO_AS_OF,
} from "@/lib/demo/customer-database";
import { formatDate } from "@/lib/format";

export function DemoContactDetail({ contactId }: { contactId: string }) {
  const c = getDemoContact(contactId);
  const back = `/customer-databases?client=${DEMO_BUSINESS.clientId}`;
  if (!c) {
    return (
      <Card>
        <EmptyState
          headingLevel="h1"
          icon={<SearchX className="size-6" />}
          title="Customer not found"
          description="This fictional customer doesn't exist."
          action={<ButtonLink href={back} variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Back to customer databases</ButtonLink>}
        />
      </Card>
    );
  }
  const months = Math.round(daysBetween(c.lastServiceDate, DEMO_AS_OF) / 30.44);
  const rows: [string, React.ReactNode][] = [
    ["Demo ID", <code key="id" className="text-sm">{c.id}</code>],
    ["Email", c.email],
    ["Customer segment", DEMO_SEGMENTS[c.segment].label],
    ["Previous service", c.previousService],
    ["Service category", c.previousServiceCategory],
    ["Last service date", `${formatDate(c.lastServiceDate)} (about ${months} month${months === 1 ? "" : "s"} ago)`],
    ["Customer status", CUSTOMER_STATUSES[c.customerStatus]],
    ["Marketing eligibility", <span key="e" className="font-bold tracking-wide">NOT VERIFIED</span>],
    ["Suppression", SUPPRESSION_STATUSES[c.suppressionStatus]],
    ["Overall", <DemoEligibilityBadge key="o" value={eligibilityIndicator(c)} />],
  ];
  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: "Customer Databases", href: back }, { label: `${c.firstName} ${c.lastName}` }]}
        eyebrow={<Badge tone="amber">Fictional demo contact</Badge>}
        title={`${c.firstName} ${c.lastName}`}
        description={`${DEMO_BUSINESS.businessName} · ${DEMO_SEGMENTS[c.segment].label}`}
        actions={<ButtonLink href={back} variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Back</ButtonLink>}
      />
      <Card>
        <CardHeader title="Contact details" description="Read-only fictional record" icon={<UserRound className="size-[18px]" />} />
        <CardBody>
          <dl className="divide-y divide-line">
            {rows.map(([k, v]) => (
              <div key={k} className="grid gap-1 py-3 sm:grid-cols-3 sm:gap-4">
                <dt className="text-sm font-semibold text-muted">{k}</dt>
                <dd className="min-w-0 break-words text-sm text-navy sm:col-span-2">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-muted">
            This person is invented. The email uses the reserved <code>.example</code> domain and cannot receive mail. Nothing can be sent from this dashboard.
          </p>
        </CardBody>
      </Card>
    </>
  );
}
