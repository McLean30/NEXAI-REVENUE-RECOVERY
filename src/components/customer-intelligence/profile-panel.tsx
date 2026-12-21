import Link from "next/link";
import { Bot, CalendarPlus, ClipboardList, FileText, MessageSquareReply, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DefinitionList, Section, Timeline } from "@/components/revenue-intelligence/shared";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { getCustomerProfile, listAssignableStaff } from "@/lib/data/customer-intelligence";
import { STAGE_LABELS, TYPE_LABELS, type OpportunityStage, type OpportunityType } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";
import { formatBusinessDate } from "@/lib/revenue/dates";
import { ChannelChips, PriorityPill, ProtectionList } from "./shared";
import { ContactIntelForm } from "./profile-form";

const dt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium" });

/**
 * Customer Intelligence on the customer record. Renders nothing when the
 * Build 2 schema isn't present, so the record page keeps working.
 */
export async function CustomerIntelligencePanel({ contactId }: { contactId: string }) {
  const staff = await requireStaff();
  const [p, people] = await Promise.all([getCustomerProfile(contactId), listAssignableStaff()]);
  if (!p || p === "not_ready") return null;
  const f = p.facts ?? {};
  const open = p.opportunities.filter((o: { stage: string }) => ["new", "under_review", "approved", "scheduled", "draft_created"].includes(o.stage));
  const q = (path: string) => `${path}?client=${p.client_id}`;
  return (
    <div className="mt-6 space-y-6" id="customer-intelligence">
      <h2 className="text-lg font-semibold text-navy">Customer intelligence</h2>
      <div className="flex flex-wrap gap-2">
        <Link href={`/customer-intelligence/opportunities?client=${p.client_id}&contact=${contactId}&stage=all`} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><FileText className="size-4" aria-hidden />Draft campaign from opportunities</Link>
        <Link href={q("/revenue-intelligence/quotations")} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><ClipboardList className="size-4" aria-hidden />Add quote</Link>
        <Link href={q("/revenue-intelligence/diary")} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><CalendarPlus className="size-4" aria-hidden />Create appointment</Link>
        <Link href={q("/customer-databases/review")} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><ShieldCheck className="size-4" aria-hidden />Review eligibility</Link>
        <Link href="/replies-leads" className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><MessageSquareReply className="size-4" aria-hidden />Open conversations</Link>
        <Link href={`/atlas?ask=explain_customer&contact=${contactId}`} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><Bot className="size-4" aria-hidden />Ask Atlas</Link>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Section title="Opportunities" description="Primary first. Priority ranks work; it isn't a probability.">
            {open.length === 0 ? <p className="text-sm text-muted">No open opportunities for this customer.</p> : (
              <ul className="divide-y divide-line">
                {open.map((o: { id: string; type: OpportunityType; stage: OpportunityStage; priority: number; rationale: string; estimated_value_pence: number | null; is_primary: boolean; contact_rank: number | null; service_label: string | null }) => (
                  <li key={o.id} className="flex flex-wrap items-start gap-3 py-3">
                    <PriorityPill priority={o.priority} />
                    <div className="min-w-0 flex-[1_1_14rem]">
                      <Link className="font-semibold text-navy hover:text-brand" href={`/customer-intelligence/opportunities/${o.id}`}>{TYPE_LABELS[o.type]}{o.service_label ? `: ${o.service_label}` : ""}</Link>
                      <p className="text-xs text-muted">{o.rationale}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1 text-xs">
                      {o.is_primary ? <Badge tone="blue">Primary</Badge> : o.contact_rank === 2 ? <Badge tone="slate">Secondary</Badge> : null}
                      <span>{STAGE_LABELS[o.stage]}</span>
                      <span className="tabular-nums">{formatMoney(o.estimated_value_pence, { whole: true, unknown: "Value not recorded" })}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section title="Services and what's next">
            {p.services.length === 0 ? <p className="text-sm text-muted">No services from the approved catalogue are recorded for this customer.</p> : (
              <ul className="divide-y divide-line text-sm">
                {p.services.map((s) => (
                  <li key={s.service_id} className="flex flex-wrap justify-between gap-2 py-2">
                    <span><strong className="text-navy">{s.name}</strong> <span className="text-xs text-muted">· {s.times}× · last {s.last_date ? formatBusinessDate(s.last_date) : "date not recorded"} · from {s.evidence === "completed_job" ? "a completed job" : "the customer record"}</span></span>
                    <span className="text-xs">{s.next_due ? `Next due ${formatBusinessDate(s.next_due)}` : "No repeat interval"}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Section title="Quotations">
              {p.quotations.length === 0 ? <p className="text-sm text-muted">None.</p> : <ul className="space-y-1 text-sm">{p.quotations.map((x) => <li key={x.id} className="flex justify-between gap-2"><Link className="text-brand" href={`/revenue-intelligence/quotations/${x.id}`}>{x.reference}</Link><span className="text-muted">{x.status} · {formatMoney(x.amount_pence, { whole: true, unknown: "—" })}</span></li>)}</ul>}
            </Section>
            <Section title="Jobs">
              {p.jobs.length === 0 ? <p className="text-sm text-muted">None.</p> : <ul className="space-y-1 text-sm">{p.jobs.map((x) => <li key={x.id} className="flex justify-between gap-2"><Link className="text-brand" href={`/revenue-intelligence/jobs/${x.id}`}>{x.service ?? "Job"}</Link><span className="text-muted">{x.stage.replace(/_/g, " ")} · {formatMoney(x.recognised_pence, { whole: true })} confirmed</span></li>)}</ul>}
            </Section>
            <Section title="Appointments">
              {p.appointments.length === 0 ? <p className="text-sm text-muted">None.</p> : <ul className="space-y-1 text-sm">{p.appointments.map((x) => <li key={x.id} className="flex justify-between gap-2"><span>{formatBusinessDate(x.date)} {x.start?.slice(0, 5)} · {x.service}</span><span className={x.upcoming ? "font-semibold text-teal-700" : "text-muted"}>{x.status}</span></li>)}</ul>}
            </Section>
            <Section title="Campaigns and conversations">
              <ul className="space-y-1 text-sm">
                {p.campaigns.slice(0, 6).map((x) => <li key={`${x.channel}-${x.id}`} className="flex justify-between gap-2"><span>{x.channel === "sms" ? "Text" : "Email"}: {x.name}</span><span className="text-muted">{x.status}</span></li>)}
                {p.conversations.slice(0, 6).map((x) => <li key={x.id} className="flex justify-between gap-2"><span className="min-w-0 truncate">{x.channel === "sms" ? "Text reply" : "Email reply"}: {x.summary}</span><span className="shrink-0 text-muted">{(x.classification ?? "").replace(/_/g, " ")}</span></li>)}
                {p.campaigns.length + p.conversations.length === 0 && <li className="text-muted">None.</li>}
              </ul>
            </Section>
          </div>
          <Section title="Timeline"><Timeline items={p.timeline.map((t, i) => ({ id: i, title: t.title, at: dt(t.at) }))} /></Section>
        </div>
        <div className="space-y-6">
          <Section title="Contact checks" description="Worked out now; rechecked before any draft or send.">
            <ChannelChips channels={p.protections.channels} blocked={p.protections.blocked} />
            <div className="mt-3"><ProtectionList reasons={p.protections.reasons} /></div>
          </Section>
          <Section title="Value">
            <DefinitionList items={[
              { term: "Lifetime value (recorded)", value: formatMoney(f.value_pence ?? null, { unknown: "Not recorded" }) },
              { term: "Confirmed recovered revenue", value: formatMoney(f.confirmed_revenue_pence ?? 0) },
              { term: "Completed jobs", value: String(f.completed_jobs ?? 0) },
              { term: "Last activity", value: f.last_activity ? `${formatBusinessDate(f.last_activity)} (${f.dormancy_months} months ago)` : "Not recorded" },
              { term: "Texts received", value: String(p.sms_sent) },
            ]} />
          </Section>
          <Section title="Owner, next action and notes">
            <ContactIntelForm contactId={p.contact_id} intel={p.intel} staff={people} canEdit={canEditClients(staff.role) && p.can_manage} />
          </Section>
        </div>
      </div>
    </div>
  );
}
