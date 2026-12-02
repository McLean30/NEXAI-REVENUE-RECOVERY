"use client";

import Link from "next/link";
import { ArrowUpRight, Building2, Plus, Search, SearchX, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { ButtonLink, Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ClientStatusBadge, DemoTag } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form-controls";
import { EmptyState, Skeleton } from "@/components/ui/misc";
import {
  DEFAULT_CLIENT_FILTERS,
  filterClients,
  hasActiveFilters,
  type ClientFilters,
  type ClientSort,
  type StatusFilter,
} from "@/lib/clients/filter";
import { summariseClient, type ClientSummary } from "@/lib/clients/metrics";
import { useClientData } from "@/lib/data/client-data";
import { formatDate, formatPence } from "@/lib/format";
import { CLIENT_STATUSES, CLIENT_STATUS_LABELS, INDUSTRIES, type Client, type Industry } from "@/lib/types/domain";
import { cn, initials } from "@/lib/utils";

const STATUS_CHIPS: { value: StatusFilter; label: string }[] = [
  { value: "current", label: "All current" },
  ...CLIENT_STATUSES.map((s) => ({ value: s as StatusFilter, label: CLIENT_STATUS_LABELS[s] })),
];

export function ClientList() {
  const { ready, clients, campaigns, performance, mode, canEdit, summaries: liveSummaries } = useClientData();
  const [filters, setFilters] = useState<ClientFilters>(DEFAULT_CLIENT_FILTERS);
  const searchId = useId();

  const summaries = useMemo(() => {
    const map = new Map<string, ClientSummary>();
    for (const c of clients) map.set(c.id, liveSummaries?.[c.id] ?? summariseClient(c, campaigns, performance));
    return map;
  }, [clients, campaigns, performance, liveSummaries]);

  const visible = useMemo(
    () => filterClients(clients, filters, (id) => summaries.get(id)?.revenueRecoveredPence ?? 0),
    [clients, filters, summaries],
  );

  const counts = useMemo(() => {
    const result: Record<string, number> = { current: 0, all: clients.length };
    for (const c of clients) {
      result[c.status] = (result[c.status] ?? 0) + 1;
      if (c.status !== "archived") result.current += 1;
    }
    return result;
  }, [clients]);

  const update = (patch: Partial<ClientFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const filtersActive = hasActiveFilters(filters);

  return (
    <Card>
      {/* Toolbar */}
      <div className="space-y-4 border-b border-line p-4 sm:p-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <label htmlFor={searchId} className="sr-only">
              Search clients
            </label>
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              id={searchId}
              type="search"
              placeholder="Search by business, contact, email or industry"
              value={filters.query}
              onChange={(e) => update({ query: e.target.value })}
              className="pr-10 pl-10"
              autoComplete="off"
            />
            {filters.query && (
              <button
                type="button"
                onClick={() => update({ query: "" })}
                className="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-navy"
                aria-label="Clear search"
              >
                <X className="size-4" aria-hidden />
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3 md:flex md:w-auto">
            <div className="md:w-52">
              <label htmlFor={`${searchId}-industry`} className="sr-only">
                Filter by industry
              </label>
              <Select
                id={`${searchId}-industry`}
                value={filters.industry}
                onChange={(e) => update({ industry: e.target.value as Industry | "all" })}
              >
                <option value="all">All industries</option>
                {INDUSTRIES.map((i) => (
                  <option key={i} value={i}>
                    {i}
                  </option>
                ))}
              </Select>
            </div>
            <div className="md:w-44">
              <label htmlFor={`${searchId}-sort`} className="sr-only">
                Sort clients
              </label>
              <Select id={`${searchId}-sort`} value={filters.sort} onChange={(e) => update({ sort: e.target.value as ClientSort })}>
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="name">Name A–Z</option>
                <option value="revenue">Highest revenue</option>
              </Select>
            </div>
          </div>
        </div>

        {/* Status chips: scroll horizontally inside the card on small screens */}
        <div className="-mx-4 overflow-x-auto px-4 sm:-mx-5 sm:px-5" role="group" aria-label="Filter by status">
          <div className="flex w-max gap-2">
            {STATUS_CHIPS.map((chip) => {
              const selected = filters.status === chip.value;
              return (
                <button
                  key={chip.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => update({ status: chip.value })}
                  className={cn(
                    "inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors",
                    selected
                      ? "border-navy bg-navy text-white"
                      : "border-line bg-surface text-navy hover:border-line-strong hover:bg-canvas",
                  )}
                >
                  {chip.label}
                  <span
                    className={cn(
                      "rounded-full px-1.5 text-xs font-semibold tabular",
                      selected ? "bg-white/15 text-white" : "bg-canvas text-muted",
                    )}
                  >
                    {ready ? (counts[chip.value] ?? 0) : "–"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Result summary */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <p className="text-sm text-muted" aria-live="polite">
          {ready ? (
            <>
              Showing <strong className="font-semibold text-navy">{visible.length}</strong> of {clients.length} clients
            </>
          ) : (
            "Loading clients…"
          )}
        </p>
        <div className="flex items-center gap-2">
          {filtersActive && (
            <Button variant="ghost" size="sm" onClick={() => setFilters(DEFAULT_CLIENT_FILTERS)}>
              Clear filters
            </Button>
          )}
          {mode === "demo" && <DemoTag className="hidden sm:inline-flex" />}
        </div>
      </div>

      {!ready ? (
        <ListSkeleton />
      ) : visible.length === 0 ? (
        clients.length === 0 ? (
          <EmptyState
            icon={<Building2 className="size-6" />}
            title="No clients yet"
            description={mode === "demo" ? "Add your first fictional client to explore the client workspace." : "Add your first client business to start building its workspace."}
            action={
              canEdit &&
              <ButtonLink href="/clients/new" icon={<Plus className="size-4" aria-hidden />}>
                Add client
              </ButtonLink>
            }
          />
        ) : (
          <EmptyState
            icon={<SearchX className="size-6" />}
            title="No clients match your filters"
            description="Try a different search term, or clear the filters to see every client."
            action={
              <Button variant="secondary" onClick={() => setFilters(DEFAULT_CLIENT_FILTERS)}>
                Clear filters
              </Button>
            }
          />
        )
      ) : (
        <>
          <ClientCards clients={visible} summaries={summaries} />
          <ClientTable clients={visible} summaries={summaries} demo={mode === "demo"} />
        </>
      )}
    </Card>
  );
}

function ClientAvatar({ name, archived }: { name: string; archived?: boolean }) {
  return (
    <span
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-xl text-sm font-bold",
        archived ? "bg-[#eef2f6] text-muted" : "bg-gradient-to-br from-ice to-[#cfe6fb] text-brand-700",
      )}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

/** Mobile / tablet card layout. */
function ClientCards({ clients, summaries }: { clients: Client[]; summaries: Map<string, ClientSummary> }) {
  return (
    <ul className="grid gap-3 border-t border-line bg-canvas/50 p-3 sm:p-4 md:grid-cols-2 xl:hidden">
      {clients.map((c) => {
        const s = summaries.get(c.id);
        return (
          <li key={c.id}>
            <Link
              href={`/clients/${c.id}`}
              className="block h-full rounded-2xl border border-line bg-surface p-4 shadow-card transition-[box-shadow,border-color] hover:border-line-strong hover:shadow-card-hover"
            >
              <div className="flex items-start gap-3">
                <ClientAvatar name={c.businessName} archived={c.status === "archived"} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-navy">{c.businessName}</p>
                    <ClientStatusBadge status={c.status} />
                  </div>
                  <p className="text-sm text-muted">{c.industry}</p>
                </div>
              </div>
              <div className="mt-3 min-w-0 text-sm">
                <p className="truncate font-medium text-navy">{c.contactName}</p>
                <p className="truncate text-muted">{c.contactEmail}</p>
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3 text-center">
                <div>
                  <dt className="text-[11px] font-medium tracking-wide text-muted uppercase">Campaigns</dt>
                  <dd className="mt-0.5 font-semibold text-navy tabular">{s?.campaignCount ?? 0}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium tracking-wide text-muted uppercase">Revenue</dt>
                  <dd className="mt-0.5 font-semibold text-navy tabular">{formatPence(s?.revenueRecoveredPence ?? 0)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium tracking-wide text-muted uppercase">Added</dt>
                  <dd className="mt-0.5 font-semibold whitespace-nowrap text-navy">{formatDate(c.createdAt)}</dd>
                </div>
              </dl>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Desktop table layout. */
function ClientTable({ clients, summaries, demo }: { clients: Client[]; summaries: Map<string, ClientSummary>; demo: boolean }) {
  return (
    <div className="hidden border-t border-line xl:block">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{demo ? "Clients (fictional demo data)" : "Clients"}</caption>
        <thead>
          <tr className="border-b border-line bg-canvas/60 text-xs tracking-wide text-muted uppercase">
            <th scope="col" className="py-3 pr-3 pl-5 font-semibold">Business</th>
            <th scope="col" className="px-3 py-3 font-semibold">Main contact</th>
            <th scope="col" className="px-3 py-3 font-semibold">Status</th>
            <th scope="col" className="px-3 py-3 text-right font-semibold">Campaigns</th>
            <th scope="col" className="px-3 py-3 text-right font-semibold">Revenue</th>
            <th scope="col" className="px-3 py-3 font-semibold">Added</th>
            <th scope="col" className="py-3 pr-5 pl-3 font-semibold"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {clients.map((c) => {
            const s = summaries.get(c.id);
            return (
              <tr key={c.id} className="group transition-colors hover:bg-canvas/70">
                <td className="py-3.5 pr-3 pl-5">
                  <div className="flex items-center gap-3">
                    <ClientAvatar name={c.businessName} archived={c.status === "archived"} />
                    <div className="min-w-0">
                      <Link href={`/clients/${c.id}`} className="font-semibold text-navy hover:text-brand">
                        {c.businessName}
                      </Link>
                      <p className="text-xs text-muted">{c.industry}</p>
                    </div>
                  </div>
                </td>
                <td className="max-w-64 px-3 py-3.5">
                  <p className="truncate font-medium text-navy">{c.contactName}</p>
                  <p className="truncate text-xs text-muted">{c.contactEmail}</p>
                </td>
                <td className="px-3 py-3.5">
                  <ClientStatusBadge status={c.status} />
                </td>
                <td className="px-3 py-3.5 text-right font-medium text-navy tabular">{s?.campaignCount ?? 0}</td>
                <td className="px-3 py-3.5 text-right font-semibold text-navy tabular">{formatPence(s?.revenueRecoveredPence ?? 0)}</td>
                <td className="px-3 py-3.5 whitespace-nowrap text-muted">{formatDate(c.createdAt)}</td>
                <td className="py-3.5 pr-5 pl-3 text-right">
                  <Link
                    href={`/clients/${c.id}`}
                    className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-sm font-semibold text-brand transition-colors hover:bg-ice"
                  >
                    View<span className="sr-only"> {c.businessName}</span>
                    <ArrowUpRight className="size-4" aria-hidden />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3 border-t border-line p-4 sm:p-5" aria-busy="true" aria-label="Loading clients">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-10 rounded-xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}
