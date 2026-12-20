import { calculateCommissionPence } from "@/lib/commission";
import type { Campaign, Client, ClientPerformance } from "@/lib/types/domain";

export interface ClientSummary {
  campaignCount: number;
  activeCampaignCount: number;
  interestedEnquiries: number;
  bookingsMade: number;
  revenueRecoveredPence: number;
  commissionEarnedPence: number;
  commissionPaidPence: number;
  commissionOutstandingPence: number;
  /** Where the revenue figures come from. Absent = demo/legacy figures. */
  ledger?: "revenue_intelligence" | "legacy";
  /** Commission figures exist but this user may not see them (owners/admins only). */
  commissionHidden?: boolean;
}

export function summariseClient(
  client: Pick<Client, "id" | "commissionRate">,
  campaigns: Campaign[],
  performance: ClientPerformance[],
): ClientSummary {
  const own = campaigns.filter((c) => c.clientId === client.id);
  const perf = performance.find((p) => p.clientId === client.id);
  const revenue = perf?.revenueRecoveredPence ?? 0;
  const earned = calculateCommissionPence(revenue, client.commissionRate);
  const paid = Math.min(perf?.commissionPaidPence ?? 0, earned);
  return {
    campaignCount: own.length,
    activeCampaignCount: own.filter((c) => c.status === "active").length,
    interestedEnquiries: own.reduce((sum, c) => sum + c.interestedEnquiries, 0),
    bookingsMade: perf?.bookingsMade ?? 0,
    revenueRecoveredPence: revenue,
    commissionEarnedPence: earned,
    commissionPaidPence: paid,
    commissionOutstandingPence: earned - paid,
  };
}

export interface OverviewStats {
  totalClients: number;
  activeClients: number;
  activeCampaigns: number;
  campaignsAwaitingReview: number;
  interestedEnquiries: number;
  revenueRecoveredPence: number;
  outstandingCommissionPence: number;
}

/** Portfolio-level figures. "Total clients" excludes archived clients. */
export function computeOverview(
  clients: Client[],
  campaigns: Campaign[],
  performance: ClientPerformance[],
): OverviewStats {
  const summaries = clients.map((c) => summariseClient(c, campaigns, performance));
  return {
    totalClients: clients.filter((c) => c.status !== "archived").length,
    activeClients: clients.filter((c) => c.status === "active").length,
    activeCampaigns: campaigns.filter((c) => c.status === "active").length,
    campaignsAwaitingReview: campaigns.filter((c) => c.status === "awaiting_review").length,
    interestedEnquiries: summaries.reduce((s, x) => s + x.interestedEnquiries, 0),
    revenueRecoveredPence: summaries.reduce((s, x) => s + x.revenueRecoveredPence, 0),
    outstandingCommissionPence: summaries.reduce((s, x) => s + x.commissionOutstandingPence, 0),
  };
}
