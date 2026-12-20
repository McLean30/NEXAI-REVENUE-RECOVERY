import Link from "next/link";
import { Activity, ArrowRight, Bot, CheckCircle2, ListTodo, MessageSquare, PoundSterling, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatMinor } from "@/lib/atlas/contract";
import type { AttentionQueue as Queue } from "@/lib/data/attention";

/** Cross-client attention view: what needs doing, from recorded data only. */
export function AttentionQueue({ q }: { q: Queue }) {
  const f = q.facts;
  return (
    <section className="mb-8 space-y-6" aria-label="Needs attention">
      <nav aria-label="Filter by client" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        <FilterChip href="/" active={q.clientId === null}>All clients</FilterChip>
        {q.clients.map((c) => <FilterChip key={c.id} href={`/?client=${c.id}`} active={q.clientId === c.id}>{c.name}</FilterChip>)}
      </nav>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="min-w-0 xl:col-span-2">
          <CardHeader title="Needs attention" description="Recorded items only, most urgent first." icon={<ListTodo className="size-[18px]" />} />
          <CardBody>
            {q.items.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted"><CheckCircle2 className="size-4 text-teal" aria-hidden />Nothing needs attention in the recorded data.</p>
            ) : (
              <ul className="divide-y divide-line">
                {q.items.map((i) => (
                  <li key={i.key}>
                    <Link href={i.href} className="flex items-center justify-between gap-3 py-3 hover:bg-canvas sm:px-2">
                      <span className="min-w-0">
                        <span className="block font-medium text-navy">{i.label}</span>
                        {i.detail && <span className="block truncate text-xs text-muted">{i.detail}</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-2"><Badge tone={i.tone}>{i.count.toLocaleString("en-GB")}</Badge><ArrowRight className="size-4 text-muted" aria-hidden /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        <Card className="min-w-0">
          <CardHeader title="Atlas suggests" description="From today's data — you decide." icon={<Bot className="size-[18px]" />} action={<Link href="/atlas" className="text-sm font-semibold text-brand hover:underline">Open Atlas</Link>} />
          <CardBody>
            {q.atlas.length === 0 ? <p className="text-sm text-muted">No suggestions right now.</p> : (
              <ul className="space-y-3 text-sm">
                {q.atlas.map((a, i) => <li key={i}><p className="font-semibold text-navy">{a.title}</p><p className="text-muted">{a.detail}</p></li>)}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={<Users className="size-4" aria-hidden />} label="Customers" value={f.customers ? f.customers.total.toLocaleString("en-GB") : "—"} sub={f.customers ? `${f.customers.emailEligible?.toLocaleString("en-GB") ?? "—"} email · ${f.customers.smsEligible?.toLocaleString("en-GB") ?? "—"} SMS eligible` : "Not available"} />
        <Tile icon={<MessageSquare className="size-4" aria-hidden />} label="Interested replies" value={f.replies ? f.replies.interested.toLocaleString("en-GB") : "—"} sub={f.replies ? `${f.replies.awaitingHandover} ready to hand over` : "Inbox update not applied"} />
        {f.intelligence ? (
          <Tile icon={<PoundSterling className="size-4" aria-hidden />} label="Recovered revenue (this month)" value={formatMinor({ amount_minor: f.intelligence.revenueThisMonthMinor })}
            sub={f.intelligence.commissionOutstandingMinor === null ? "Verified, attributed payments" : `Commission outstanding ${formatMinor({ amount_minor: f.intelligence.commissionOutstandingMinor })}`} />
        ) : (
          <Tile icon={<PoundSterling className="size-4" aria-hidden />} label="Recovered revenue" value={f.revenue ? formatMinor({ amount_minor: f.revenue.confirmedMinor }) : "Not known"} sub={f.revenue ? `Commission outstanding ${formatMinor({ amount_minor: f.revenue.commissionOutstandingMinor })}` : "Not available"} />
        )}
        <Tile icon={<Activity className="size-4" aria-hidden />} label="SMS" value={q.sms ? `${q.sms.active} active` : "Not set up"}
          sub={q.sms ? (q.sms.sentMessages ? `${q.sms.delivered} delivered · ${q.sms.failed} failed` : "No live texts sent") : "SMS migration not applied"} />
      </div>
      {f.quotations && f.quotations.outstanding > 0 && (
        <p className="text-sm text-muted">Outstanding quotations: <strong className="text-navy">{f.quotations.outstanding}</strong> · known value <strong className="text-navy">{formatMinor({ amount_minor: f.quotations.valueMinor })}</strong>{f.quotations.withValue < f.quotations.outstanding ? ` (${f.quotations.outstanding - f.quotations.withValue} without a value)` : ""}</p>
      )}
    </section>
  );
}

function FilterChip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined}
      className={`shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap ${active ? "border-brand bg-brand text-white" : "border-line bg-white text-navy hover:border-brand/50"}`}>
      {children}
    </Link>
  );
}

function Tile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-white p-4 shadow-[var(--shadow-card)]">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-muted">{icon}{label}</p>
      <p className="mt-1 truncate text-xl font-bold text-navy">{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted">{sub}</p>
    </div>
  );
}
