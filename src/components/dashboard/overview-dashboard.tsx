"use client";

import Link from "next/link";
import {
  ArrowRight,
  BellRing,
  CalendarCheck,
  ClipboardCheck,
  Inbox,
  Megaphone,
  PhoneCall,
  PoundSterling,
  ReceiptText,
  TrendingUp,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useMemo } from "react";
import { Card, CardHeader } from "@/components/ui/card";
import { CampaignStatusBadge, DemoTag, PriorityBadge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/misc";
import { StatCard } from "./stat-card";
import { computeOverview } from "@/lib/clients/metrics";
import { useClientData } from "@/lib/data/use-clients";
import { DEMO_CAMPAIGNS, DEMO_PERFORMANCE, DEMO_PRIORITIES } from "@/lib/demo/seed";
import { formatDate, formatNumber, formatPence } from "@/lib/format";
import type { Client, PriorityKind } from "@/lib/types/domain";
import { cn, initials } from "@/lib/utils";

const PRIORITY_ICONS: Record<PriorityKind, { icon: LucideIcon; style: string }> = {
  replies: { icon: Inbox, style: "bg-[#fdeeee] text-[#b42318]" },
  approval: { icon: ClipboardCheck, style: "bg-[#fff3dc] text-[#9a5800]" },
  follow_up: { icon: PhoneCall, style: "bg-ice text-brand" },
  payment: { icon: ReceiptText, style: "bg-teal-50 text-teal-700" },
  review: { icon: TrendingUp, style: "bg-[#f1ecff] text-[#5b3cc4]" },
};

export function OverviewDashboard() {
  const { ready, clients } = useClientData();
  const stats = useMemo(() => computeOverview(clients, DEMO_CAMPAIGNS, DEMO_PERFORMANCE), [clients]);
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  return (
    <div className="space-y-6 lg:space-y-8">
      <section aria-labelledby="summary-heading">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="summary-heading" className="text-sm font-semibold tracking-wide text-muted uppercase">
            Portfolio summary
          </h2>
          <DemoTag label="Fictional demo figures" />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-6 2xl:grid-cols-5">
          <StatCard
            label="Total clients"
            className="lg:col-span-2 2xl:col-span-1"
            value={formatNumber(stats.totalClients)}
            icon={Users}
            accent="navy"
            loading={!ready}
            footnote={ready ? `${stats.activeClients} active · archived excluded` : undefined}
          />
          <StatCard
            label="Active campaigns"
            className="lg:col-span-2 2xl:col-span-1"
            value={formatNumber(stats.activeCampaigns)}
            icon={Megaphone}
            accent="blue"
            footnote={`${stats.campaignsAwaitingReview} awaiting review`}
          />
          <StatCard
            label="Interested enquiries"
            className="lg:col-span-2 2xl:col-span-1"
            value={formatNumber(stats.interestedEnquiries)}
            icon={BellRing}
            accent="violet"
            loading={!ready}
            footnote="Handed to business owners"
          />
          <StatCard
            label="Revenue recovered"
            className="lg:col-span-3 2xl:col-span-1"
            value={formatPence(stats.revenueRecoveredPence)}
            icon={TrendingUp}
            accent="teal"
            loading={!ready}
            footnote="Verified client sales"
          />
          <StatCard
            label="Outstanding commission"
            value={formatPence(stats.outstandingCommissionPence, { alwaysShowPence: true })}
            icon={PoundSterling}
            accent="amber"
            loading={!ready}
            footnote="Earned, not yet paid"
            className="col-span-2 lg:col-span-3 2xl:col-span-1"
          />
        </div>
      </section>

      <div className="grid gap-6 lg:gap-8 2xl:grid-cols-5">
        <Card className="2xl:col-span-2">
          <CardHeader
            title="Today's priorities"
            description="What needs attention across your clients"
            icon={<CalendarCheck className="size-[18px]" />}
            action={<DemoTag />}
          />
          <ul className="divide-y divide-line" aria-label="Today's priorities">
            {DEMO_PRIORITIES.map((p) => {
              const { icon: Icon, style } = PRIORITY_ICONS[p.kind];
              const client = p.clientId ? clientById.get(p.clientId) : undefined;
              return (
                <li key={p.id} className="flex gap-3.5 px-5 py-4 sm:px-6">
                  <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", style)} aria-hidden>
                    <Icon className="size-[18px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                      <p className="text-sm font-semibold text-navy">{p.title}</p>
                      <PriorityBadge level={p.level} />
                    </div>
                    <p className="mt-0.5 text-sm text-muted">{p.detail}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                      {client ? (
                        <Link href={`/clients/${client.id}`} className="-my-2 inline-flex min-h-10 items-center font-semibold text-brand hover:text-brand-700 hover:underline sm:my-0 sm:min-h-0">
                          {client.businessName}
                        </Link>
                      ) : (
                        <span className="font-medium">{p.clientId ? (ready ? "Client unavailable" : "Loading…") : "Multiple clients"}</span>
                      )}
                      <span aria-hidden>·</span>
                      <span>{p.statusLabel}</span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="border-t border-line px-5 py-3 text-xs text-muted sm:px-6">
            Illustrative only — automated reminders are not active in Milestone 1.
          </p>
        </Card>

        <Card className="2xl:col-span-3">
          <CardHeader
            title="Recent campaigns"
            description="Latest activity across client campaigns"
            icon={<Megaphone className="size-[18px]" />}
            action={<DemoTag />}
          />
          <RecentCampaigns ready={ready} clientById={clientById} />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3 sm:px-6">
            <p className="text-xs text-muted">No emails are sent or scheduled from this demo.</p>
            <Link
              href="/campaign-studio"
              className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-brand hover:text-brand-700"
            >
              Campaign Studio <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}

function RecentCampaigns({ ready, clientById }: { ready: boolean; clientById: Map<string, Client> }) {
  const campaigns = [...DEMO_CAMPAIGNS].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);

  if (!ready) {
    return (
      <div className="space-y-3 p-5 sm:p-6" aria-busy="true" aria-label="Loading campaigns">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  return (
    <>
      {/* Mobile & tablet: stacked list */}
      <ul className="divide-y divide-line md:hidden">
        {campaigns.map((c) => {
          const client = clientById.get(c.clientId);
          return (
            <li key={c.id} className="px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-navy">{c.name}</p>
                  <p className="mt-0.5 truncate text-xs text-muted">{client?.businessName ?? "Unknown client"}</p>
                </div>
                <CampaignStatusBadge status={c.status} />
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-muted">
                <span>
                  {c.dateLabel} {formatDate(c.date)}
                </span>
                <span className="font-semibold text-navy tabular">
                  {c.interestedEnquiries} <span className="font-normal text-muted">interested</span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      {/* Desktop: table */}
      <div className="hidden md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Recent campaigns (fictional demo data)</caption>
          <thead>
            <tr className="border-b border-line text-xs font-semibold tracking-wide text-muted uppercase">
              <th scope="col" className="py-3 pr-3 pl-6 font-semibold">Campaign</th>
              <th scope="col" className="px-3 py-3 font-semibold">Status</th>
              <th scope="col" className="px-3 py-3 font-semibold">Date</th>
              <th scope="col" className="py-3 pr-6 pl-3 text-right font-semibold">Interested</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {campaigns.map((c) => {
              const client = clientById.get(c.clientId);
              return (
                <tr key={c.id} className="transition-colors hover:bg-canvas/70">
                  <td className="py-3.5 pr-3 pl-6">
                    <div className="flex items-center gap-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ice text-xs font-bold text-brand-700" aria-hidden>
                        {initials(client?.businessName ?? "?")}
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold text-navy">{c.name}</p>
                        {client ? (
                          <Link href={`/clients/${client.id}`} className="text-xs text-muted hover:text-brand hover:underline">
                            {client.businessName}
                          </Link>
                        ) : (
                          <span className="text-xs text-muted">Unknown client</span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3.5">
                    <CampaignStatusBadge status={c.status} />
                  </td>
                  <td className="px-3 py-3.5 whitespace-nowrap text-muted">
                    <span className="block text-[11px] tracking-wide uppercase">{c.dateLabel}</span>
                    {formatDate(c.date)}
                  </td>
                  <td className="py-3.5 pr-6 pl-3 text-right font-semibold text-navy tabular">{c.interestedEnquiries}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
