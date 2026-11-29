import "server-only";
import Link from "next/link";
import { BadgeCheck, Ban, Bot, ChevronRight, CircleHelp, Database, FlaskConical, PieChart, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { StatCard } from "@/components/dashboard/stat-card";
import { ClientPicker } from "@/components/contacts/client-picker";
import { Pagination } from "@/components/contacts/pagination";
import { DemoContactFilters } from "./demo-contact-filters";
import { DemoEligibilityBadge } from "./demo-eligibility-badge";
import { DEMO_CLIENTS } from "@/lib/demo/seed";
import {
  CUSTOMER_STATUSES, DEMO_AS_OF, DEMO_BUSINESS, DEMO_SEGMENTS, DEMO_SEGMENT_KEYS, ELIGIBILITY_INDICATOR_LABELS,
  RECENCY_BUCKETS, demoDatabaseStats, eligibilityIndicator, getDemoContacts, queryDemoContacts,
} from "@/lib/demo/customer-database";
import { buildNrr01DemoPayload } from "@/lib/demo/nrr01-payload";
import { formatDate, formatNumber } from "@/lib/format";

export const DEMO_PAGE_SIZE = 25;
const STATUS_SHORT: Record<keyof typeof CUSTOMER_STATUSES, string> = { active: "Active", lapsed: "Lapsed", dormant: "Dormant" };
const SEGMENT_COLOURS = ["bg-brand", "bg-teal", "bg-[#7c5cf0]", "bg-[#94a3b8]"];

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** DEMO mode Customer Databases: fictional, read-only, server-rendered. */
export function DemoCustomerDatabase({ params }: { params: Params }) {
  const clients = DEMO_CLIENTS.map((c) => ({ id: c.id, businessName: c.businessName, archived: false }));
  const clientId = clients.some((c) => c.id === one(params.client)) ? one(params.client) : DEMO_BUSINESS.clientId;
  const clientName = clients.find((c) => c.id === clientId)!.businessName;
  const all = getDemoContacts(clientId);

  const picker = (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <ClientPicker clients={clients} value={clientId} basePath="/customer-databases" />
        <Badge tone="amber" className="self-start md:self-auto">Fictional demo data · read-only</Badge>
      </div>
    </Card>
  );

  if (all.length === 0) {
    return (
      <div className="space-y-6">
        {picker}
        <Card>
          <EmptyState
            icon={<Database className="size-6" />}
            title={`No fictional database for ${clientName}`}
            description={`Only ${DEMO_BUSINESS.businessName} has a fictional customer database in this demo.`}
            action={<ButtonLink href={`/customer-databases?client=${DEMO_BUSINESS.clientId}`} variant="secondary">Open {DEMO_BUSINESS.businessName}</ButtonLink>}
          />
        </Card>
      </div>
    );
  }

  const query = {
    search: one(params.q),
    segment: one(params.segment),
    eligibility: one(params.eligibility),
    status: one(params.status),
    recency: one(params.recency),
  };
  const stats = demoDatabaseStats(all);
  const matches = queryDemoContacts(all, query);
  const pages = Math.max(1, Math.ceil(matches.length / DEMO_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(one(params.page) || "1", 10) || 1));
  const rows = matches.slice((page - 1) * DEMO_PAGE_SIZE, page * DEMO_PAGE_SIZE);
  const filtered = Object.values(query).some(Boolean);
  const hrefFor = (p: number) => {
    const s = new URLSearchParams({ client: clientId });
    for (const [k, v] of Object.entries({ q: query.search, segment: query.segment, eligibility: query.eligibility, status: query.status, recency: query.recency })) if (v) s.set(k, v);
    if (p > 1) s.set("page", String(p));
    return `/customer-databases?${s.toString()}`;
  };
  const segmentHref = (seg: string) => `/customer-databases?client=${clientId}&segment=${seg}`;
  const payload = buildNrr01DemoPayload(all);

  return (
    <div className="space-y-6 lg:space-y-8">
      {picker}

      <Card className="p-4 sm:p-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
          {[
            ["Business", DEMO_BUSINESS.businessName],
            ["Industry", DEMO_BUSINESS.industry],
            ["Location", DEMO_BUSINESS.location],
            ["Status", DEMO_BUSINESS.status],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs font-semibold tracking-wide text-muted uppercase">{k}</dt>
              <dd className="mt-0.5 font-semibold break-words text-navy">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <section aria-labelledby="db-stats" className="space-y-3">
        <h2 id="db-stats" className="sr-only">Customer database figures</h2>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <StatCard label="Total contacts" value={<span data-testid="total-contacts">{formatNumber(stats.total)}</span>} icon={Users} accent="navy" footnote="Fictional customers" />
          <StatCard label="Eligible" value={formatNumber(stats.byIndicator.eligible)} icon={BadgeCheck} accent="teal" footnote="Verified, not suppressed" />
          <StatCard label="Unverified" value={formatNumber(stats.byIndicator.unverified)} icon={CircleHelp} accent="amber" footnote="Eligibility NOT VERIFIED" />
          <StatCard label="Ineligible" value={formatNumber(stats.byIndicator.ineligible)} icon={Ban} accent="violet" footnote={`${formatNumber(stats.suppressed)} suppressed`} />
        </div>
        <p className="text-xs text-muted">
          Every fictional contact&rsquo;s marketing eligibility is <strong>NOT VERIFIED</strong>. Suppressed contacts always count as ineligible.
          Recency is calculated as of {formatDate(DEMO_AS_OF)}.
        </p>
      </section>

      <Card>
        <CardHeader title="Segmentation breakdown" description={`${formatNumber(stats.total)} contacts across ${DEMO_SEGMENT_KEYS.length} segments`} icon={<PieChart className="size-[18px]" />} />
        <CardBody>
          <div className="flex h-3 overflow-hidden rounded-full bg-canvas" aria-hidden>
            {DEMO_SEGMENT_KEYS.map((k, i) => (
              <span key={k} className={SEGMENT_COLOURS[i]} style={{ width: `${(stats.bySegment[k] / stats.total) * 100}%` }} />
            ))}
          </div>
          <ul className="mt-5 grid gap-3 sm:grid-cols-2" data-testid="segment-breakdown">
            {DEMO_SEGMENT_KEYS.map((k, i) => (
              <li key={k}>
                <Link
                  href={segmentHref(k)}
                  className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 transition-colors hover:border-brand/40 hover:bg-canvas/70"
                >
                  <span className={`size-3 shrink-0 rounded-full ${SEGMENT_COLOURS[i]}`} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-navy">{DEMO_SEGMENTS[k].label}</span>
                    <span className="block text-xs text-muted">{Math.round((stats.bySegment[k] / stats.total) * 100)}% of database</span>
                  </span>
                  <span className="text-lg font-bold text-navy" data-segment-count={k}>{formatNumber(stats.bySegment[k])}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-muted">
            Customer status: {formatNumber(stats.byStatus.active)} active · {formatNumber(stats.byStatus.lapsed)} lapsed · {formatNumber(stats.byStatus.dormant)} dormant.
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Contacts"
          description={<span data-testid="contacts-count">{clientName} · {formatNumber(matches.length)} {filtered ? "matching" : "in total"}</span>}
          icon={<Users className="size-[18px]" />}
        />
        <div className="border-b border-line p-4 sm:p-5">
          <DemoContactFilters
            segments={Object.fromEntries(DEMO_SEGMENT_KEYS.map((k) => [k, DEMO_SEGMENTS[k].label]))}
            eligibility={ELIGIBILITY_INDICATOR_LABELS}
            statuses={STATUS_SHORT}
            recency={Object.fromEntries(Object.entries(RECENCY_BUCKETS).map(([k, v]) => [k, `Last service ${v.label} ago`]))}
          />
        </div>
        {rows.length === 0 ? (
          <EmptyState className="py-10" icon={<Users className="size-6" />} title="No contacts match" description="Try a different search or clear the filters." />
        ) : (
          <>
            <ul className="divide-y divide-line lg:hidden" data-testid="contact-list-mobile">
              {rows.map((c) => (
                <li key={c.id}>
                  <Link href={`/customer-databases/contacts/${c.id}`} className="flex items-start justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-canvas/70 sm:px-5">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-navy">{c.firstName} {c.lastName}</p>
                      <p className="truncate text-sm text-muted">{c.email}</p>
                      <p className="mt-1 text-xs text-muted">{DEMO_SEGMENTS[c.segment].label} · Last service {formatDate(c.lastServiceDate)}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <DemoEligibilityBadge value={eligibilityIndicator(c)} />
                      <ChevronRight className="size-4 text-muted" aria-hidden />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="hidden lg:block">
              <table className="w-full text-left text-sm" data-testid="contact-table">
                <caption className="sr-only">Fictional contacts for {clientName}</caption>
                <thead>
                  <tr className="border-b border-line bg-canvas/60 text-xs tracking-wide text-muted uppercase">
                    <th scope="col" className="py-3 pr-3 pl-5 font-semibold">Customer</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Segment</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Previous service</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Last service</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Status</th>
                    <th scope="col" className="py-3 pr-5 pl-3 font-semibold">Eligibility</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((c) => (
                    <tr key={c.id} className="transition-colors hover:bg-canvas/70">
                      <td className="max-w-72 py-3 pr-3 pl-5">
                        <Link href={`/customer-databases/contacts/${c.id}`} className="block truncate font-semibold text-navy hover:text-brand">
                          {c.firstName} {c.lastName}
                        </Link>
                        <span className="block truncate text-xs text-muted">{c.email} · {c.id}</span>
                      </td>
                      <td className="px-3 py-3 text-ink">{DEMO_SEGMENTS[c.segment].category}</td>
                      <td className="max-w-56 truncate px-3 py-3 text-ink">{c.previousService}</td>
                      <td className="px-3 py-3 whitespace-nowrap text-ink">{formatDate(c.lastServiceDate)}</td>
                      <td className="px-3 py-3 whitespace-nowrap text-muted">{STATUS_SHORT[c.customerStatus]}</td>
                      <td className="py-3 pr-5 pl-3"><DemoEligibilityBadge value={eligibilityIndicator(c)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={DEMO_PAGE_SIZE} total={matches.length} hrefFor={hrefFor} />
          </>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Analyse Customer Database"
          description="NRR 01 – AI Customer & Campaign Analyser (Milestone 3)"
          icon={<Bot className="size-[18px]" />}
          action={<Badge tone="amber">test_mode: true</Badge>}
        />
        <CardBody className="space-y-4">
          <p className="text-sm text-muted">
            When NRR 01 is connected, this sends <strong className="text-navy">only the aggregate summary below</strong>: segment counts and
            recency, with no names, email addresses or individual records. Counts under 5 are withheld. It isn&rsquo;t connected yet, so nothing is sent.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button disabled icon={<FlaskConical className="size-4" aria-hidden />} aria-describedby="analyse-hint">
              Analyse Customer Database
            </Button>
            <span id="analyse-hint" className="text-xs text-muted">Available once Make.com NRR 01 is connected (Milestone 3).</span>
          </div>
          <details className="rounded-xl border border-line bg-canvas/50">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-navy">Preview the aggregate payload</summary>
            <pre className="max-h-96 overflow-auto border-t border-line px-4 py-3 text-xs leading-relaxed text-ink" data-testid="nrr01-payload">
              {JSON.stringify(payload, null, 2)}
            </pre>
          </details>
        </CardBody>
      </Card>
    </div>
  );
}
