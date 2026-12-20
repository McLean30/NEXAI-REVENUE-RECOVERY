import type { Metadata } from "next";
import { Calculator, CalendarClock, FileCheck2, Handshake, NotebookPen, PoundSterling, ReceiptText, RotateCcw, Users } from "lucide-react";
import { FutureSection } from "@/components/placeholders/future-section";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Badge, DemoTag } from "@/components/ui/badge";
import { calculateCommissionPence } from "@/lib/commission";
import { formatPence, formatPercent } from "@/lib/format";
import { COMMISSION_STATUSES, SALE_STATUSES } from "@/lib/integrations/registry";

import { Suspense } from "react";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { LiveRevenue } from "@/components/revenue/live-revenue";
import { IS_LIVE_MODE } from "@/lib/config";
import { contactName } from "@/lib/replies/lead-types";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { revenueLedgerActive } from "@/lib/data/revenue-source";
import Link from "next/link";
import { listClients } from "@/lib/data/supabase-clients";
import { customerNames, listCampaignChoices, listRepliesForReport, listRevenueEntries } from "@/lib/data/workflow";

export const metadata: Metadata = { title: "Revenue & Commissions" };

const EXAMPLES = [
  { sale: 123_455, rate: 7.5 },
  { sale: 48_000, rate: 10 },
  { sale: 10_010, rate: 12.5 },
];

export default function RevenueCommissionsPage({ searchParams }: PageProps<"/revenue-commissions">) {
  if (IS_LIVE_MODE) {
    return (
      <>
        <Suspense fallback={<Skeleton className="h-[32rem] rounded-2xl" />}>
          <LiveRevenuePage searchParams={searchParams} />
        </Suspense>
      </>
    );
  }
  return <DemoRevenuePage />;
}

async function LiveRevenuePage({ searchParams }: { searchParams: PageProps<"/revenue-commissions">["searchParams"] }) {
  const staff = await requireStaff();
  const requested = (await searchParams).reply;
  const historical = await revenueLedgerActive();
  const isAdmin = staff.role === "owner" || staff.role === "admin";
  const [clients, entries, { replies, phase4 }, campaigns] = await Promise.all([listClients(), listRevenueEntries(), listRepliesForReport(), listCampaignChoices()]);
  // Names of linked customers only, for attribution labels. Unlinked sales show "Not linked".
  const contactIds = [...new Set([...entries.map((e) => e.contactId), ...replies.map((r) => r.contactId)].filter((v): v is string => !!v))];
  const customers = contactIds.length ? await customerNames(contactIds).catch(() => []) : [];
  return (
    <>
      {historical ? (
        <>
          <PageHeader
            title="Revenue history"
            description="Sales recorded before Revenue Intelligence, kept unchanged as read-only history. They are never added to current revenue or commission figures."
          />
          <div role="note" className="mb-6 rounded-2xl border border-brand/30 bg-brand-50 p-4 text-sm text-navy">
            <p className="font-semibold">New sales are recorded in Jobs &amp; Payments.</p>
            <p className="mt-1 text-ink">
              Record new work and payments in <Link className="font-semibold text-brand underline" href="/revenue-intelligence/jobs">Jobs &amp; Payments</Link>, and see commission in{" "}
              <Link className="font-semibold text-brand underline" href="/revenue-intelligence/commission">Revenue &amp; Commission</Link>. Don&apos;t re-enter a sale that is already here:
              a job linked to the same lead is flagged and earns no second commission. {isAdmin ? "Owners and admins can still move an older sale's payment status on to close out commission already owed." : ""}
            </p>
          </div>
        </>
      ) : (
        <PageHeader
          title="Revenue & Commissions"
          description="Record sales your clients confirm, verify them, and track the commission due. Commission is calculated with fixed arithmetic, never by AI."
        />
      )}
    <LiveRevenue
      historical={historical ? { canSettle: isAdmin } : undefined}
      initial={entries}
      clients={clients.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, businessName: c.businessName, commissionRate: c.commissionRate }))}
      replies={replies.map((r) => ({
        id: r.id, clientId: r.clientId, label: `${r.campaignName} · ${r.replyText.slice(0, 60)}${r.replyText.length > 60 ? "…" : ""}`,
        contactId: r.contactId ?? null, campaignId: r.campaignId ?? null, campaignName: r.campaignName, createdAt: r.createdAt,
        status: r.status, analysis: { category: r.analysis.category },
        activities: r.activities ? r.activities.map((a) => ({ kind: a.kind, voidedAt: a.voidedAt })) : null,
      }))}
      campaigns={campaigns.map((c) => ({ id: c.id, clientId: c.clientId, name: c.name }))}
      customers={customers.map((c) => ({ id: c.id, clientId: c.clientId, name: contactName(c) }))}
      phase4={phase4}
      initialReplyId={typeof requested === "string" ? requested.slice(0, 64) : undefined}
      canEdit={canEditClients(staff.role)}
    />
    </>
  );
}

function DemoRevenuePage() {
  return (
    <FutureSection
      title="Revenue & Commissions"
      description="Record verified sales from each client and calculate the commission Nexai has earned."
      milestone={6}
      milestoneName="Manual revenue tracking"
      heroIcon={PoundSterling}
      heroTitle="Personal check-ins, accurately recorded"
      heroText={
        <p>
          Nexai speaks with business owners regularly to learn which enquiries became bookings and sales. Those results
          will be entered here manually, and commission is calculated with fixed arithmetic — never by AI. There is no
          automated Make.com commission tracker, no automatic invoicing and no payment collection.
        </p>
      }
      plannedActionLabel="Record a sale"
      capabilities={[
        { icon: Users, title: "Client & campaign attribution", description: "Link each sale to its client, campaign and enquiry reference." },
        { icon: CalendarClock, title: "Booking & completion dates", description: "Track when work was booked and when the sale completed." },
        { icon: PoundSterling, title: "Confirmed sale amount", description: "Enter the verified amount agreed with the business owner." },
        { icon: Calculator, title: "Deterministic commission", description: "Sale amount × agreed percentage, rounded to the penny." },
        { icon: ReceiptText, title: "Due dates & payment status", description: "Follow each commission from pending verification to paid." },
        { icon: RotateCcw, title: "Refunds & adjustments", description: "Record cancellations and refunds as explicit, explained adjustments." },
        { icon: FileCheck2, title: "Evidence references", description: "Reference supporting evidence such as an invoice number from the client." },
        { icon: NotebookPen, title: "Internal notes", description: "Keep context from client conversations alongside each record." },
        { icon: Handshake, title: "Client-friendly summaries", description: "Clear figures to discuss with the client during regular check-ins." },
      ]}
      safeguards={[
        "Commission is calculated with exact integer arithmetic in pence — never by AI.",
        "The agreed rate is captured with each record, so later rate changes don't alter past commission.",
        "Adjustments must include a reason, keeping an auditable history.",
        "No automatic invoicing or payment collection.",
      ]}
    >
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Sale statuses" description="How an enquiry progresses to a sale" icon={<Handshake className="size-[18px]" />} />
          <CardBody>
            <ol className="flex flex-wrap gap-2">
              {SALE_STATUSES.map((s, i) => (
                <li key={s}>
                  <Badge tone={s === "Not Converted" || s === "Cancelled" ? "slate" : i >= 4 ? "teal" : "blue"}>{s}</Badge>
                </li>
              ))}
            </ol>
            <h3 className="mt-6 text-sm font-semibold text-navy">Commission statuses</h3>
            <ol className="mt-2 flex flex-wrap gap-2">
              {COMMISSION_STATUSES.map((s) => (
                <li key={s}>
                  <Badge tone={s === "Paid" ? "teal" : s === "Adjusted" ? "amber" : "navy"}>{s}</Badge>
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
        <Card>
          <CardHeader
            title="How commission is calculated"
            description="Worked examples using the real calculation"
            icon={<Calculator className="size-[18px]" />}
            action={<DemoTag label="Examples" />}
          />
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Commission calculation examples</caption>
              <thead>
                <tr className="border-b border-line text-xs tracking-wide text-muted uppercase">
                  <th scope="col" className="py-3 pr-3 pl-5 font-semibold sm:pl-6">Confirmed sale</th>
                  <th scope="col" className="px-3 py-3 font-semibold">Rate</th>
                  <th scope="col" className="py-3 pr-5 pl-3 text-right font-semibold sm:pr-6">Commission</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {EXAMPLES.map((e) => (
                  <tr key={e.sale}>
                    <td className="py-3 pr-3 pl-5 tabular sm:pl-6">{formatPence(e.sale, { alwaysShowPence: true })}</td>
                    <td className="px-3 py-3 tabular">{formatPercent(e.rate)}</td>
                    <td className="py-3 pr-5 pl-3 text-right font-semibold text-navy tabular sm:pr-6">
                      {formatPence(calculateCommissionPence(e.sale, e.rate), { alwaysShowPence: true })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
            Rounded half-up to the nearest penny. The database applies the identical rule.
          </p>
        </Card>
      </div>
    </FutureSection>
  );
}
