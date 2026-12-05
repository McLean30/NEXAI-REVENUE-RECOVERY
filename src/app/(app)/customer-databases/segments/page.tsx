import type { Metadata } from "next";
import { Suspense } from "react";
import { Bookmark, Braces, Lock, Users } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { ClientPicker } from "@/components/contacts/client-picker";
import { SavedSegments, SegmentBuilder } from "@/components/contacts/segment-builder";
import { CustomerDatabasesPlaceholder } from "@/components/contacts/customer-databases-placeholder";
import { IS_LIVE_MODE } from "@/lib/config";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { getAnalysisPayload, listClientOptions, listSegments } from "@/lib/data/contacts";
import { getSegmentWorkspace } from "@/lib/data/segments";
import { SegmentWorkspace } from "@/components/segments/segment-workspace";
import { SEGMENT_BASES, type SegmentBasis } from "@/lib/segmentation/engine";

export const metadata: Metadata = { title: "Customer segments" };

export default function SegmentsPage({ searchParams }: PageProps<"/customer-databases/segments">) {
  if (!IS_LIVE_MODE) return <CustomerDatabasesPlaceholder />;
  return (
    <>
      <PageHeader
        title="Customer segments"
        description="Customer groups built from what each customer actually bought. Unknown values are never guessed, and being in a group never makes anyone eligible for marketing."
        breadcrumbs={[{ label: "Customer Databases", href: "/customer-databases" }, { label: "Segments" }]}
      />
      <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
        <Segments searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Segments({ searchParams }: { searchParams: PageProps<"/customer-databases/segments">["searchParams"] }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const clients = await listClientOptions();
  if (clients.length === 0) {
    return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client and import their customers first." /></Card>;
  }
  const requested = Array.isArray(params.client) ? params.client[0] : params.client;
  const client = clients.find((c) => c.id === requested) ?? clients.find((c) => !c.archived) ?? clients[0];
  const canEdit = canEditClients(staff.role);
  const requestedBasis = Array.isArray(params.basis) ? params.basis[0] : params.basis;
  const basis = SEGMENT_BASES.includes(requestedBasis as SegmentBasis) ? (requestedBasis as SegmentBasis) : undefined;
  const [segments, payload, workspace] = await Promise.all([listSegments(client.id), getAnalysisPayload(client.id), getSegmentWorkspace(client.id, basis)]);

  return (
    <div className="space-y-6 lg:space-y-8">
      <Card className="flex flex-col gap-4 p-4 sm:p-5 md:flex-row md:items-center md:justify-between">
        <ClientPicker clients={clients} value={client.id} basePath="/customer-databases/segments" />
        <ButtonLink href={`/customer-databases?client=${client.id}`} variant="secondary">Back to contacts</ButtonLink>
      </Card>

      {workspace.ready ? (
        <SegmentWorkspace key={`${client.id}-${basis ?? ""}`} clientId={client.id} workspace={workspace} canEdit={canEdit} />
      ) : (
        <Card className="p-5 text-sm text-muted" data-testid="segments-not-ready">
          Customer groups and segment campaigns need the Phase 6 database update, which hasn&apos;t been applied yet. The filter segments below keep working.
        </Card>
      )}

      <SegmentBuilder key={client.id} clientId={client.id} canEdit={canEdit} />

      <Card>
        <CardHeader title="Filter segments" description="Saved filters (from earlier phases). Counts are recalculated from current records each time" icon={<Bookmark className="size-[18px]" />} />
        <SavedSegments segments={segments} canEdit={canEdit} />
      </Card>

      <Card>
        <CardHeader
          title="AI-ready analysis payload (NRR 01)"
          description="Aggregated statistics and approved business information only"
          icon={<Braces className="size-[18px]" />}
        />
        <CardBody className="space-y-3">
          <p className="flex items-start gap-2 rounded-xl border border-line bg-canvas p-3 text-sm text-ink">
            <Lock className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />
            Prepared on the server and shown here for review only. This preview is <strong className="mx-1">not sent</strong> anywhere; NRR 01 on the
            Customer Databases page sends the same kind of aggregate summary only when you choose Analyse. It contains no names, emails, phone numbers, notes or individual dates, and groups
            smaller than {payload?.privacy.minimum_group_size ?? 5} customers are merged or omitted.
          </p>
          {payload ? (
            <pre className="max-h-[28rem] overflow-auto rounded-xl bg-navy p-4 text-xs leading-relaxed text-[#d7e3f1]" tabIndex={0} aria-label="Analysis payload JSON">
              {JSON.stringify(payload, null, 2)}
            </pre>
          ) : (
            <p className="text-sm text-muted">The payload couldn&apos;t be prepared.</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
