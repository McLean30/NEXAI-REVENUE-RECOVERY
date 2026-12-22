import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader, Skeleton } from "@/components/ui/misc";
import { RiNotReady } from "@/components/revenue-intelligence/shared";
import { BASIS_LABELS, BasisSelect } from "@/components/personalisation/basis-select";
import { IndividualDelivery } from "@/components/personalisation/individual-delivery";
import { unsubscribeConfig } from "@/lib/campaigns/unsubscribe";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { IS_DEMO_MODE } from "@/lib/config";
import { getPersonalisationPreview, type PreviewKind } from "@/lib/data/personalisation";

export const metadata: Metadata = { title: "Personalised message preview" };

const KINDS: PreviewKind[] = ["email_campaign", "sms_campaign", "followup_sequence"];
const MISSING_LABELS: Record<string, string> = {
  no_first_name: "No first name", unusable_first_name: "First name not usable (title, placeholder or not a name)", no_business_name: "Client has no business name",
  no_quote: "No quotation recorded", quote_description_unusable: "Quotation description unusable", no_completed_service: "No completed service recorded",
  service_description_unusable: "Service history unusable", no_customer: "Customer not found",
};

export default function PersonalisationPage({ searchParams }: PageProps<"/campaign-studio/personalisation">) {
  if (IS_DEMO_MODE) return (<><PageHeader title="Personalised message preview" /><RiNotReady what="Personalisation preview" /></>);
  return <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}><Live searchParams={searchParams} /></Suspense>;
}

async function Live({ searchParams }: { searchParams: PageProps<"/campaign-studio/personalisation">["searchParams"] }) {
  const sp = await searchParams;
  const kind = KINDS.find((k) => k === sp.kind);
  const id = typeof sp.id === "string" && /^[0-9a-f-]{36}$/i.test(sp.id) ? sp.id : null;
  const staff = await requireStaff();
  if (!kind || !id) return (<><PageHeader title="Personalised message preview" /><p className="text-sm text-muted">Open this page from a campaign or follow-up.</p></>);
  await connection(); // the rendered dates ("last March") depend on today
  const p = await getPersonalisationPreview(kind, id, new Date());
  if (p === "not_ready") return (<><PageHeader title="Personalised message preview" /><RiNotReady what="Personalisation" /></>);
  if (!p) return (<><PageHeader title="Personalised message preview" /><p className="text-sm text-muted">Not found.</p></>);
  const canEdit = canEditClients(staff.role) && p.editable;
  return (
    <>
      <PageHeader title={`Personalised messages: ${p.name}`}
        description="Exactly what customers would receive, rendered from verified records only. Customers without the required facts are excluded and listed below; nobody gets a generic message." />
      <p className="-mt-2 mb-4 text-sm"><Link href={p.backHref} className="font-semibold text-brand underline">Back to the {p.kind === "followup_sequence" ? "follow-up" : "campaign"}</Link></p>

      <div className="grid gap-4 sm:grid-cols-3" data-testid="pz-counts">
        <Card><CardBody><p className="text-xs text-muted">In the audience</p><p className="text-2xl font-semibold text-navy">{p.total}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Personalised and ready</p><p className="text-2xl font-semibold text-teal-700">{p.ready}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Excluded for review</p><p className="text-2xl font-semibold text-amber-700">{p.excluded}</p></CardBody></Card>
      </div>

      <Card className="mt-6">
        <CardHeader title="Personalisation requirement" description={p.kind === "followup_sequence" ? "Follow-ups use the requirement of the campaign they follow." : "Changing it withdraws any approval."} />
        <CardBody>
          {canEdit && p.kind !== "followup_sequence"
            ? <BasisSelect kind={p.kind} id={p.id} basis={p.basis} />
            : <p className="text-sm"><Badge tone="navy">{BASIS_LABELS[p.basis]}</Badge></p>}
        </CardBody>
      </Card>

      {p.delivery && (
        <Card className="mt-6">
          <CardHeader title="Delivery" description="How this email campaign reaches each recipient." />
          <CardBody>
            <IndividualDelivery campaignId={p.id} mode={p.delivery.mode} summary={p.delivery.summary} fingerprint={p.delivery.fingerprint}
              canManage={staff.role === "owner" || staff.role === "admin"} serverEnabled={process.env.NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED === "true"} unsubscribeReady={!!unsubscribeConfig()} />
          </CardBody>
        </Card>
      )}

      <Card className="mt-6">
        <CardHeader title="Rendered messages" description={`Up to six recipients, as they would receive it${p.subject && p.delivery?.mode !== "individual_personalised" ? ` (subject: ${p.subject})` : ""}.`} />
        <CardBody>
          {p.samples.length === 0 ? <p className="text-sm text-muted">Nobody in this audience has the verified facts this message needs.</p> : (
            <ul className="grid gap-4 lg:grid-cols-2" data-testid="pz-samples">
              {p.samples.map((s) => (
                <li key={s.customerId} className="rounded-xl border border-line p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold text-navy">
                    {s.label}
                    {s.historyType && <Badge tone={s.historyType === "quote" ? "violet" : "teal"}>{s.historyType === "quote" ? "Quotation" : "Completed service"}</Badge>}
                    {!s.ok && <Badge tone="rose">Held</Badge>}
                  </div>
                  {s.ok ? <pre className="whitespace-pre-wrap break-words font-sans text-sm text-ink">{s.text}</pre> : <p className="text-sm text-rose-700">{s.reason}</p>}
                  {s.sourceId && <p className="mt-2 text-xs text-muted">Source record: {s.sourceId.split(":")[0]}</p>}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Excluded customers" description="Not sent: either they can't receive marketing (opted out or not eligible), or a required fact is missing or unusable. Opt-outs stay excluded; for missing facts, fix the record or choose a different requirement." />
        <CardBody>
          {Object.keys(p.missingCounts).length > 0 && (
            <ul className="mb-4 flex flex-wrap gap-2">{Object.entries(p.missingCounts).map(([k, n]) => <li key={k}><Badge tone="amber">{MISSING_LABELS[k] ?? k}: {n}</Badge></li>)}</ul>
          )}
          {p.exclusions.length === 0 ? <p className="text-sm text-muted">Nobody is excluded.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[28rem] text-left text-sm" data-testid="pz-exclusions">
                <thead><tr className="text-xs text-muted"><th className="py-2 pr-4 font-medium">Customer</th><th className="py-2 font-medium">Why</th></tr></thead>
                <tbody>{p.exclusions.map((e) => (<tr key={e.customerId} className="border-t border-line"><td className="py-2 pr-4">{e.label}</td><td className="py-2">{e.reason}</td></tr>))}</tbody>
              </table>
              {p.excluded > p.exclusions.length && <p className="mt-2 text-xs text-muted">Showing {p.exclusions.length} of {p.excluded}.</p>}
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
