/**
 * Overview figures computed from real saved records (live mode). Pure, so it
 * can be unit-tested. Nothing here is estimated or illustrative.
 */

import type { Campaign, Priority } from "@/lib/types/domain";
import type { ClientSummary } from "@/lib/clients/metrics";
import type { DemoCampaignDraft } from "./demo-campaign-store";
import type { DemoReplyRecord } from "./demo-reply-store";
import type { RevenueEntry } from "./workflow-mappers";
import type { LedgerTotals } from "./revenue-source";
import { attributionContext, recoveryReport, type RecoveryReport } from "@/lib/attribution/attribution";

export interface LiveOverview {
  campaignDrafts: number;
  brevoDrafts: number;
  interestedEnquiries: number;
  repliesAwaitingReview: number;
  revenueRecoveredPence: number;
  outstandingCommissionPence: number;
  /** "revenue_intelligence" once the payment ledger exists; legacy figures are then history only. */
  ledger: "revenue_intelligence" | "legacy";
  /** Commission exists but this user may not see it (owners/admins only). */
  commissionHidden: boolean;
  recentCampaigns: Campaign[];
  priorities: Priority[];
  /** Real counts and sums only; "Not available" items are listed, never estimated. */
  report: RecoveryReport;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function byClient<T extends { clientId: string }>(items: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const i of items) m.set(i.clientId, [...(m.get(i.clientId) ?? []), i]);
  return m;
}

export function computeLiveOverview(campaigns: DemoCampaignDraft[], replies: DemoReplyRecord[], revenue: RevenueEntry[], ledger: LedgerTotals[] | null = null): LiveOverview {
  const counted = revenue.filter((r) => r.paymentStatus !== "cancelled");
  const verified = counted.filter((r) => r.paymentStatus !== "pending_verification");
  const interestedByCampaign = new Map<string, number>();
  for (const r of replies) {
    if (r.analysis.category === "interested") interestedByCampaign.set(`${r.clientId}|${r.campaignName}`, (interestedByCampaign.get(`${r.clientId}|${r.campaignName}`) ?? 0) + 1);
  }

  const recentCampaigns: Campaign[] = [...campaigns]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 7)
    .map((c) => ({
      id: c.id, clientId: c.clientId, name: c.campaignName, status: "draft", date: c.updatedAt, dateLabel: "Updated",
      interestedEnquiries: interestedByCampaign.get(`${c.clientId}|${c.campaignName}`) ?? 0, segment: c.targetSegment,
    }));

  const priorities: Priority[] = [];
  for (const [clientId, list] of byClient(replies)) {
    const awaiting = list.filter((r) => r.status === "awaiting_review").length;
    const toContact = list.filter((r) => r.status === "contact_required").length;
    const flagged = list.filter((r) => r.status === "awaiting_review" && (r.analysis.category === "complaint" || r.analysis.category === "unsubscribe")).length;
    if (awaiting) priorities.push({
      id: `replies-${clientId}`, kind: "replies", clientId, level: flagged ? "high" : "medium", statusLabel: "Replies & Leads",
      title: `${plural(awaiting, "reply", "replies")} awaiting review`,
      detail: flagged ? `${plural(flagged, "complaint or unsubscribe request", "complaints or unsubscribe requests")} among them.` : "Review the AI suggestion and record a decision.",
    });
    if (toContact) priorities.push({
      id: `contact-${clientId}`, kind: "follow_up", clientId, level: "medium", statusLabel: "Replies & Leads",
      title: `${plural(toContact, "customer")} to contact`, detail: "Marked “Contact required”. Contact is made personally.",
    });
  }
  for (const [clientId, list] of byClient(campaigns)) {
    const unprepared = list.filter((c) => !c.brevoDraft).length;
    if (unprepared) priorities.push({
      id: `campaigns-${clientId}`, kind: "approval", clientId, level: "low", statusLabel: "Campaign Studio",
      title: `${plural(unprepared, "campaign draft")} to review`, detail: "Edit and check the copy. Drafts are never approved for sending here.",
    });
  }
  for (const [clientId, list] of byClient(revenue)) {
    const pending = list.filter((r) => r.paymentStatus === "pending_verification").length;
    const unpaid = list.filter((r) => r.paymentStatus === "verified" || r.paymentStatus === "invoiced").length;
    if (pending) priorities.push({
      id: `verify-${clientId}`, kind: "review", clientId, level: "medium", statusLabel: ledger ? "Revenue history" : "Revenue & Commissions",
      title: `${plural(pending, "sale")} to verify`, detail: "Confirm with the client before commission is due.",
    });
    if (unpaid) priorities.push({
      id: `payment-${clientId}`, kind: "payment", clientId, level: "low", statusLabel: ledger ? "Revenue history" : "Revenue & Commissions",
      title: `${plural(unpaid, "commission")} not yet paid`, detail: ledger ? "Older sales on the history page, verified or invoiced and awaiting payment." : "Verified or invoiced, awaiting payment.",
    });
  }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  priorities.sort((a, b) => rank[a.level] - rank[b.level]);

  return {
    campaignDrafts: campaigns.length,
    brevoDrafts: campaigns.filter((c) => c.brevoDraft).length,
    interestedEnquiries: replies.filter((r) => r.analysis.category === "interested").length,
    repliesAwaitingReview: replies.filter((r) => r.status === "awaiting_review").length,
    // One financial system: with the ledger, legacy entries never add to these totals.
    revenueRecoveredPence: ledger ? ledger.reduce((s, r) => s + r.recoveredPence, 0) : verified.reduce((s, r) => s + r.saleAmountPence, 0),
    outstandingCommissionPence: ledger
      ? ledger.reduce((s, r) => s + (r.commissionOutstandingPence ?? 0), 0)
      : verified.filter((r) => r.paymentStatus !== "paid").reduce((s, r) => s + r.commissionPence, 0),
    ledger: ledger ? "revenue_intelligence" : "legacy",
    commissionHidden: !!ledger && ledger.some((r) => r.commissionOutstandingPence === null),
    recentCampaigns,
    priorities: priorities.slice(0, 8),
    report: recoveryReport(replies, revenue, attributionContext(replies, campaigns.map((c) => ({ id: c.id, name: c.campaignName })), [])),
  };
}

/** Campaign drafts in the shape the client pages list (status is always "draft": nothing is approved here). */
export function campaignsForClientPages(campaigns: DemoCampaignDraft[], replies: DemoReplyRecord[]): Campaign[] {
  const interested = new Map<string, number>();
  for (const r of replies) if (r.analysis.category === "interested") interested.set(`${r.clientId}|${r.campaignName}`, (interested.get(`${r.clientId}|${r.campaignName}`) ?? 0) + 1);
  return campaigns.map((c) => ({
    id: c.id, clientId: c.clientId, name: c.campaignName, status: "draft", date: c.updatedAt, dateLabel: "Updated",
    interestedEnquiries: interested.get(`${c.clientId}|${c.campaignName}`) ?? 0, segment: c.targetSegment,
  }));
}

/** Per-client figures from saved records. Each sale keeps the commission the database calculated at its own rate. */
export function liveClientSummaries(campaigns: DemoCampaignDraft[], replies: DemoReplyRecord[], revenue: RevenueEntry[], ledger: LedgerTotals[] | null = null): Record<string, ClientSummary> {
  const out: Record<string, ClientSummary> = {};
  const get = (id: string) => (out[id] ??= {
    campaignCount: 0, activeCampaignCount: 0, interestedEnquiries: 0, bookingsMade: 0,
    revenueRecoveredPence: 0, commissionEarnedPence: 0, commissionPaidPence: 0, commissionOutstandingPence: 0,
  });
  for (const c of campaigns) get(c.clientId).campaignCount++;
  for (const r of replies) {
    if (r.analysis.category === "interested") get(r.clientId).interestedEnquiries++;
    if (r.status === "appointment_booked") get(r.clientId).bookingsMade++;
  }
  if (ledger) {
    // Revenue Intelligence ledger: verified, attributed payments and the commission ledger. Legacy entries are history only.
    for (const t of ledger) {
      const s = get(t.clientId);
      s.ledger = "revenue_intelligence";
      s.revenueRecoveredPence = t.recoveredPence;
      s.commissionHidden = t.commissionEarnedPence === null;
      s.commissionEarnedPence = t.commissionEarnedPence ?? 0;
      s.commissionPaidPence = t.commissionReceivedPence ?? 0;
      s.commissionOutstandingPence = t.commissionOutstandingPence ?? 0;
    }
    return out;
  }
  for (const e of revenue) {
    if (e.paymentStatus === "cancelled" || e.paymentStatus === "pending_verification") continue;
    const s = get(e.clientId);
    s.revenueRecoveredPence += e.saleAmountPence;
    s.commissionEarnedPence += e.commissionPence;
    if (e.paymentStatus === "paid") s.commissionPaidPence += e.commissionPence;
    else s.commissionOutstandingPence += e.commissionPence;
  }
  return out;
}
