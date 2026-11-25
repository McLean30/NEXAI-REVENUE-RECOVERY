import type { Metadata } from "next";
import { Suspense } from "react";
import { ArrowLeft, FileSpreadsheet, ListChecks, SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/misc";
import { ImportStatusBadge } from "@/components/contacts/import-status-badge";
import { CustomerDatabasesPlaceholder } from "@/components/contacts/customer-databases-placeholder";
import { IS_LIVE_MODE } from "@/lib/config";
import { getImport } from "@/lib/data/contacts";
import { FIELD_BY_KEY, type ContactFieldKey } from "@/lib/contacts/fields";
import { ISSUE_LABELS, type IssueCode } from "@/lib/contacts/validate";
import { formatDateTime, formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "Import summary" };

export default function ImportSummaryPage({ params }: PageProps<"/customer-databases/imports/[importId]">) {
  if (!IS_LIVE_MODE) return <CustomerDatabasesPlaceholder />;
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
      <Summary params={params} />
    </Suspense>
  );
}

const TARGET_LABEL = (t: string) =>
  t === "__ignore" ? "Excluded" : t === "__additional" ? "Additional information" : (FIELD_BY_KEY[t as ContactFieldKey]?.label ?? t);

async function Summary({ params }: { params: PageProps<"/customer-databases/imports/[importId]">["params"] }) {
  const { importId } = await params;
  const imp = await getImport(importId);
  if (!imp) {
    return (
      <Card>
        <EmptyState
          headingLevel="h1"
          icon={<SearchX className="size-6" />}
          title="Import not found"
          description="This import doesn't exist, or your account doesn't have access to its client."
          action={<ButtonLink href="/customer-databases" variant="secondary" icon={<ArrowLeft className="size-4" aria-hidden />}>Back</ButtonLink>}
        />
      </Card>
    );
  }
  const byCode = new Map<string, number>();
  for (const i of imp.issues) byCode.set(i.code, (byCode.get(i.code) ?? 0) + 1);
  const figures: [string, number][] = [
    ["Rows in file", imp.total_rows],
    ["Contacts added", imp.created_count],
    ["Existing — skipped", imp.existing_skipped_count],
    ["Existing — blanks filled", imp.updated_count],
    ["Duplicates in file", imp.duplicate_in_file_rows],
    ["Rows needing review", imp.review_rows],
    ["Rejected rows", imp.rejected_rows],
    ["Suppressions added", imp.suppressions_added],
  ];
  return (
    <>
      <PageHeader
        title="Import summary"
        description={`${imp.clientName} · ${imp.file_name}`}
        breadcrumbs={[{ label: "Customer Databases", href: `/customer-databases?client=${imp.client_id}` }, { label: "Import summary" }]}
        actions={<ImportStatusBadge status={imp.status} createdAt={imp.created_at} />}
      />
      <div className="space-y-6">
        <section aria-label="Import results" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {figures.map(([label, n]) => (
            <div key={label} className="rounded-2xl border border-line bg-surface p-4 shadow-card">
              <p className="text-xs font-medium text-muted">{label}</p>
              <p className="mt-1 font-display text-2xl font-bold text-navy tabular">{formatNumber(n)}</p>
            </div>
          ))}
        </section>
        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader title="Details" icon={<FileSpreadsheet className="size-[18px]" />} />
            <CardBody>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-muted">Started</dt><dd className="text-navy">{formatDateTime(imp.created_at)}</dd></div>
                <div><dt className="text-xs text-muted">Finished</dt><dd className="text-navy">{imp.completed_at ? formatDateTime(imp.completed_at) : "—"}</dd></div>
                <div><dt className="text-xs text-muted">Existing contacts</dt><dd className="text-navy">{imp.existing_strategy === "skip" ? "Skipped" : "Blank details filled"}</dd></div>
                <div><dt className="text-xs text-muted">File size</dt><dd className="text-navy">{(imp.file_size_bytes / 1024).toFixed(0)} KB (file not stored)</dd></div>
              </dl>
              <h3 className="mt-5 text-xs font-semibold tracking-wide text-muted uppercase">Column mapping</h3>
              <ul className="mt-2 divide-y divide-line rounded-xl border border-line text-sm">
                {Object.entries(imp.column_mapping).map(([h, t]) => (
                  <li key={h} className="flex justify-between gap-3 px-3 py-2"><span className="truncate text-ink">{h}</span><span className="shrink-0 text-muted">{TARGET_LABEL(t)}</span></li>
                ))}
              </ul>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Validation issues" description="Row numbers and issue types only — no customer details are stored here" icon={<ListChecks className="size-[18px]" />} />
            {imp.issues.length === 0 ? (
              <p className="px-5 py-6 text-sm text-muted sm:px-6">No issues were recorded.</p>
            ) : (
              <>
                <ul className="flex flex-wrap gap-2 border-b border-line px-5 py-4 sm:px-6">
                  {[...byCode].map(([code, n]) => (
                    <li key={code} className="rounded-full bg-canvas px-3 py-1 text-xs font-semibold text-navy">{ISSUE_LABELS[code as IssueCode] ?? code}: {formatNumber(n)}</li>
                  ))}
                </ul>
                <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto text-sm">
                  {imp.issues.slice(0, 500).map((i, n) => (
                    <li key={n} className="flex gap-3 px-5 py-2 sm:px-6">
                      <span className="w-16 shrink-0 text-muted tabular">Row {i.row}</span>
                      <span className="text-ink">
                        {i.field !== "row" && i.field !== "email" && <strong className="font-semibold">{FIELD_BY_KEY[i.field as ContactFieldKey]?.label ?? i.field}: </strong>}
                        {ISSUE_LABELS[i.code as IssueCode] ?? i.code}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
