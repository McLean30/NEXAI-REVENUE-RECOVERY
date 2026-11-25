import type { Client, ClientStatus, Industry } from "@/lib/types/domain";

/** "current" = every status except archived (the default view). */
export type StatusFilter = "current" | "all" | ClientStatus;
export type ClientSort = "newest" | "oldest" | "name" | "revenue";

export interface ClientFilters {
  query: string;
  status: StatusFilter;
  industry: Industry | "all";
  sort: ClientSort;
}

export const DEFAULT_CLIENT_FILTERS: ClientFilters = {
  query: "",
  status: "current",
  industry: "all",
  sort: "newest",
};

function matchesQuery(client: Client, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [client.businessName, client.contactName, client.contactEmail, client.industry]
    .some((field) => field.toLowerCase().includes(q));
}

function matchesStatus(client: Client, status: StatusFilter): boolean {
  if (status === "all") return true;
  if (status === "current") return client.status !== "archived";
  return client.status === status;
}

/**
 * Filter and sort clients. `revenueOf` supplies revenue for the revenue sort,
 * keeping this function independent of where performance data comes from.
 */
export function filterClients(
  clients: Client[],
  filters: ClientFilters,
  revenueOf: (clientId: string) => number = () => 0,
): Client[] {
  const result = clients.filter(
    (c) =>
      matchesQuery(c, filters.query) &&
      matchesStatus(c, filters.status) &&
      (filters.industry === "all" || c.industry === filters.industry),
  );

  const byName = (a: Client, b: Client) => a.businessName.localeCompare(b.businessName, "en-GB");
  switch (filters.sort) {
    case "name":
      return result.sort(byName);
    case "oldest":
      return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    case "revenue":
      return result.sort((a, b) => revenueOf(b.id) - revenueOf(a.id) || byName(a, b));
    case "newest":
    default:
      return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

export function hasActiveFilters(filters: ClientFilters): boolean {
  return (
    filters.query.trim() !== "" ||
    filters.status !== DEFAULT_CLIENT_FILTERS.status ||
    filters.industry !== DEFAULT_CLIENT_FILTERS.industry
  );
}
