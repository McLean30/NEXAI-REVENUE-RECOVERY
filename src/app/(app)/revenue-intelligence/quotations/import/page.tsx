import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { Card, CardBody } from "@/components/ui/card";
import { RiRestricted } from "@/components/revenue-intelligence/shared";
import { QuotationImportWizard } from "@/components/revenue-intelligence/quotation-import";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { listClients } from "@/lib/data/supabase-clients";
import { listQuotationImports } from "@/lib/data/revenue-intelligence";
import { londonToday } from "@/lib/revenue/dates";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Import quotations" };

export default function ImportQuotationsPage() {
  return (
    <>
      <PageHeader title="Import quotations" breadcrumbs={[{ label: "Lost Quotations", href: "/revenue-intelligence/quotations" }, { label: "Import" }]}
        description="Bring in quotations from a CSV export. Headings are recognised automatically; amounts are read as pounds and dates as UK dates. You'll see every row's issues before anything is saved." />
      {IS_DEMO_MODE ? <RiRestricted title="Not available in demo mode" description="Quotation import works with real records." /> : (
        <Suspense fallback={<Skeleton className="h-[24rem] rounded-2xl" />}><Live /></Suspense>
      )}
    </>
  );
}

async function Live() {
  const staff = await requireStaff();
  if (!canEditClients(staff.role)) return <RiRestricted title="Read-only role" description="Ask an owner, admin or operator to import quotations." />;
  const [clients, imports] = await Promise.all([listClients(), listQuotationImports(null)]);
  const active = clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: c.businessName }));
  return (
    <div className="space-y-6">
      <Card><CardBody><QuotationImportWizard clients={active} today={londonToday()} /></CardBody></Card>
      <Card>
        <CardBody>
          <h2 className="mb-3 text-[15px] font-semibold text-navy">Recent imports</h2>
          {imports.length === 0 ? <p className="text-sm text-muted">No imports yet.</p> : (
            <ul className="divide-y divide-line text-sm">
              {imports.map((i) => (
                <li key={i.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span><span className="font-semibold text-navy">{i.fileName}</span> <span className="text-muted">· {i.clientName} · {formatDateTime(i.createdAt)}</span></span>
                  <span className="text-muted">{i.created} added · {i.updated} updated · {i.skipped} skipped · {i.invalid} invalid · {i.unmatched + i.ambiguous} to match</span>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
