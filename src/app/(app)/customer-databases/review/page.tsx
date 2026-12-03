import type { Metadata } from "next";
import { Suspense } from "react";
import { History, Users } from "lucide-react";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { ClientPicker } from "@/components/contacts/client-picker";
import { ContactFilters } from "@/components/contacts/contact-filters";
import { Pagination } from "@/components/contacts/pagination";
import { BulkReview } from "@/components/contacts/bulk-review";
import { CustomerDatabasesPlaceholder } from "@/components/contacts/customer-databases-placeholder";
import { IS_LIVE_MODE } from "@/lib/config";
import { requireStaff } from "@/lib/auth/staff";
import { listClientOptions, listContacts, listEligibilityBatches, PAGE_SIZE } from "@/lib/data/contacts";
import { EFFECTIVE_ELIGIBILITY, ELIGIBILITY_LABELS } from "@/lib/contacts/eligibility";
import { ACTIVITY_OPTIONS, type SegmentFilters } from "@/lib/contacts/segments";
import { BULK_ACTION_LABELS, ROUTE_INFO, outcomeLabel, type BulkAction, type Route } from "@/lib/contacts/bulk-review";
import { formatDateTime, formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "Bulk eligibility review" };

type SP = PageProps<"/customer-databases/review">["searchParams"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function BulkReviewPage({ searchParams }: { searchParams: SP }) {
  if (!IS_LIVE_MODE) return <CustomerDatabasesPlaceholder />;
  return (
    <>
      <PageHeader
        title="Bulk eligibility review"
        description="Record the evidence for many contacts at once. Nothing here sends emails, and unknown contacts never become eligible without evidence."
        breadcrumbs={[{ label: "Customer Databases", href: "/customer-databases" }, { label: "Bulk review" }]}
      />
      <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
        <Review searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Review({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const params = await searchParams;
  const clients = await listClientOptions();
  if (clients.length === 0) {
    return <Card><EmptyState icon={<Users className="size-6" />} title="No clients yet" description="Add a client business first." /></Card>;
  }
  const requested = one(params.client);
  const client = clients.find((c) => c.id === requested) ?? clients.find((c) => !c.archived) ?? clients[0];
  const q = one(params.q).slice(0, 100);
  const eligibilityParam = one(params.eligibility);
  const activity = one(params.activity);
  const page = Math.max(1, Math.min(1000, Number.parseInt(one(params.page) || "1", 10) || 1));

  const filters: SegmentFilters = {};
  if (eligibilityParam === "marketing_eligible") {
    filters.eligibility = ["verified_eligible"];
    filters.followups = "active";
  } else if ((EFFECTIVE_ELIGIBILITY as readonly string[]).includes(eligibilityParam)) {
    filters.eligibility = [eligibilityParam as (typeof EFFECTIVE_ELIGIBILITY)[number]];
  }
  if (activity in ACTIVITY_OPTIONS && activity !== "any") filters.activity = activity as SegmentFilters["activity"];

  const [list, batches] = await Promise.all([listContacts(client.id, { filters, search: q, page }), listEligibilityBatches(client.id, 20)]);
  const summary = [
    eligibilityParam ? (eligibilityParam === "marketing_eligible" ? "Eligible for marketing" : ELIGIBILITY_LABELS[eligibilityParam as (typeof EFFECTIVE_ELIGIBILITY)[number]] ?? "") : "",
    activity && activity !== "any" ? ACTIVITY_OPTIONS[activity as keyof typeof ACTIVITY_OPTIONS] : "",
    q ? `matching "${q}"` : "",
  ].filter(Boolean).join(" · ") || "All contacts";
  const hrefFor = (p: number) => {
    const s = new URLSearchParams({ client: client.id });
    if (q) s.set("q", q);
    if (eligibilityParam) s.set("eligibility", eligibilityParam);
    if (activity) s.set("activity", activity);
    if (p > 1) s.set("page", String(p));
    return `/customer-databases/review?${s.toString()}`;
  };

  return (
    <div className="space-y-6">
      <Card className="space-y-4 p-4 sm:p-5">
        <ClientPicker clients={clients} value={client.id} basePath="/customer-databases/review" />
        <ContactFilters />
      </Card>

      <div>
        {/* A new filter or client starts a fresh selection; changing page keeps it. */}
        <BulkReview
          key={`${client.id}|${q}|${eligibilityParam}|${activity}`}
          clientId={client.id}
          clientName={client.businessName}
          rows={list.rows}
          totalMatching={list.total}
          filters={filters}
          search={q}
          filterSummary={summary}
          canApply={staff.role === "owner" || staff.role === "admin"}
        />
        {list.total > PAGE_SIZE && (
          <div className="mt-2 rounded-2xl border border-line bg-surface">
            <Pagination page={page} pageSize={PAGE_SIZE} total={list.total} hrefFor={hrefFor} />
          </div>
        )}
      </div>

      <Card>
        <CardHeader title="Review history" description="Every bulk change for this client, with its evidence. Records can't be edited or deleted." icon={<History className="size-[18px]" />} />
        {batches.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted sm:px-6">No bulk reviews yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {batches.map((b) => (
              <li key={b.id} className="px-5 py-3.5 sm:px-6">
                <details>
                  <summary className="flex min-h-11 cursor-pointer list-none flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0">
                      <span className="block font-semibold text-navy">{BULK_ACTION_LABELS[b.action as BulkAction]?.title ?? b.action}</span>
                      <span className="block text-xs text-muted">
                        {formatDateTime(b.created_at)} · {b.actor_name ?? "Unknown"}{b.route ? ` · ${ROUTE_INFO[b.route as Route]?.title ?? b.route}` : ""}
                      </span>
                    </span>
                    <span className="text-xs text-muted">
                      <strong className="text-navy">{formatNumber(b.applied_count)}</strong> changed of {formatNumber(b.selected_count)} selected
                    </span>
                  </summary>
                  <dl className="mt-3 grid gap-x-6 gap-y-2 rounded-xl bg-canvas p-3 text-sm sm:grid-cols-2">
                    <Item label="Evidence held at" value={b.evidence_source} />
                    <Item label="Evidence reference" value={b.evidence_reference} />
                    <Item label="Evidence date" value={b.evidence_date} />
                    <Item label="Scope of permission" value={b.permission_scope} />
                    <Item label="Subscriber type / lawful basis" value={b.subscriber_type ? `${b.subscriber_type} · ${(b.lawful_basis ?? "").replaceAll("_", " ")}` : null} />
                    <Item label="Suppression reason" value={b.suppression_reason} />
                    <Item label="Notes" value={b.notes} />
                    <Item label="Known limitations" value={b.limitations} />
                    <Item label="Conditions confirmed" value={Object.entries(b.confirmations).filter(([, v]) => v).map(([k]) => k.replaceAll("_", " ")).join(", ") || null} />
                    <Item label="Selection" value={`${b.selection.mode === "filter" ? "All matching filters" : "Chosen contacts"}${b.selection.excluded_by_owner ? `, ${b.selection.excluded_by_owner} excluded by owner` : ""}`} />
                    <Item label="Held back" value={Object.entries(b.excluded).map(([k, n]) => `${outcomeLabel(k)}: ${n}`).join("; ") || "None"} />
                    <Item label="Already in that state" value={String(b.unchanged_count)} />
                  </dl>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function Item({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="break-words text-navy">{value}</dd>
    </div>
  );
}
