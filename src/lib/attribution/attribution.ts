/**
 * Customer → campaign → reply → sale attribution, and the recovery report.
 * Pure and browser-safe. Rules:
 *  - Only stored links count. A campaign NAME typed on a reply is not a link,
 *    and nothing is inferred from text or timing: unverified means "Not linked".
 *  - A sale's own link wins; otherwise it inherits its linked reply's link
 *    ("via reply"). The database refuses links that disagree.
 *  - Money figures are the database's (sale amount, stored commission). This
 *    file only adds them up; it never calculates commission.
 */

import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import type { RevenueEntry } from "@/lib/data/workflow-mappers";
import type { LeadActivity } from "@/lib/replies/lead-types";

export type LinkState = "linked" | "via_reply" | "not_linked";

export interface AttributionLink {
  state: LinkState;
  id: string | null;
  label: string;
}

export interface SaleAttribution {
  customer: AttributionLink;
  campaign: AttributionLink;
  reply: AttributionLink;
  /** Counted as campaign revenue: the campaign link is stored (directly or via the reply). */
  campaignAttributed: boolean;
}

export type ReplyRef = Pick<DemoReplyRecord, "id" | "contactId" | "campaignId" | "campaignName" | "createdAt">;

export interface AttributionContext {
  replies: Map<string, ReplyRef>;
  campaigns: Map<string, { id: string; name: string }>;
  contacts: Map<string, { id: string; name: string }>;
}

export function attributionContext(
  replies: ReplyRef[],
  campaigns: { id: string; name: string }[],
  contacts: { id: string; name: string }[],
): AttributionContext {
  return {
    replies: new Map(replies.map((r) => [r.id, r])),
    campaigns: new Map(campaigns.map((c) => [c.id, c])),
    contacts: new Map(contacts.map((c) => [c.id, c])),
  };
}

const NOT_LINKED: AttributionLink = { state: "not_linked", id: null, label: "Not linked" };

function link(state: LinkState, id: string, label: string | undefined, fallback: string): AttributionLink {
  return { state, id, label: label || fallback };
}

export function saleAttribution(e: Pick<RevenueEntry, "replyId" | "contactId" | "campaignId">, ctx: AttributionContext): SaleAttribution {
  const reply = e.replyId ? ctx.replies.get(e.replyId) : undefined;
  const replyLink: AttributionLink = e.replyId
    ? link("linked", e.replyId, reply ? `Reply of ${reply.createdAt.slice(0, 10)}` : undefined, "Linked reply (archived or not loaded)")
    : NOT_LINKED;

  let customer = NOT_LINKED;
  if (e.contactId) customer = link("linked", e.contactId, ctx.contacts.get(e.contactId)?.name, "Linked customer");
  else if (reply?.contactId) customer = link("via_reply", reply.contactId, ctx.contacts.get(reply.contactId)?.name, "Customer of the linked reply");

  let campaign = NOT_LINKED;
  if (e.campaignId) campaign = link("linked", e.campaignId, ctx.campaigns.get(e.campaignId)?.name, "Linked campaign");
  else if (reply?.campaignId) campaign = link("via_reply", reply.campaignId, ctx.campaigns.get(reply.campaignId)?.name, "Campaign of the linked reply");

  return { customer, campaign, reply: replyLink, campaignAttributed: campaign.state !== "not_linked" };
}

/** Counted in verified totals: verified, invoiced or paid (not pending, not cancelled). */
export const isCountedSale = (e: Pick<RevenueEntry, "paymentStatus">) => e.paymentStatus === "verified" || e.paymentStatus === "invoiced" || e.paymentStatus === "paid";

export interface RevenueAttributionTotals {
  verifiedSalesPence: number;
  commissionEarnedPence: number;
  commissionOutstandingPence: number;
  commissionPaidPence: number;
  pendingVerification: number;
  campaignAttributedPence: number;
  unattributedPence: number;
  campaignAttributedSales: number;
  unattributedSales: number;
}

export function revenueAttributionTotals(entries: RevenueEntry[], ctx: AttributionContext): RevenueAttributionTotals {
  const t: RevenueAttributionTotals = {
    verifiedSalesPence: 0, commissionEarnedPence: 0, commissionOutstandingPence: 0, commissionPaidPence: 0, pendingVerification: 0,
    campaignAttributedPence: 0, unattributedPence: 0, campaignAttributedSales: 0, unattributedSales: 0,
  };
  for (const e of entries) {
    if (e.paymentStatus === "pending_verification") t.pendingVerification++;
    if (!isCountedSale(e)) continue;
    t.verifiedSalesPence += e.saleAmountPence;
    t.commissionEarnedPence += e.commissionPence;
    if (e.paymentStatus === "paid") t.commissionPaidPence += e.commissionPence;
    else t.commissionOutstandingPence += e.commissionPence;
    if (saleAttribution(e, ctx).campaignAttributed) {
      t.campaignAttributedPence += e.saleAmountPence;
      t.campaignAttributedSales++;
    } else {
      t.unattributedPence += e.saleAmountPence;
      t.unattributedSales++;
    }
  }
  return t;
}

/** A figure, or null when this app can't know it (shown as "Not available", never estimated). */
export interface RecoveryReport {
  repliesAnalysed: number;
  interestedLeads: number;
  interestedAwaitingReview: number;
  leadsAwaitingContact: number;
  appointmentsRecorded: number;
  /** null when lead actions aren't available (only lead statuses are counted then). */
  appointmentActions: number | null;
  revenue: RevenueAttributionTotals;
  unavailable: { label: string; reason: string }[];
}

export const NOT_TRACKED = [
  { label: "Open rate", reason: "Emails are sent from Brevo; this app doesn't receive open data." },
  { label: "Click rate", reason: "Not recorded in this app." },
  { label: "Conversion rate", reason: "Not calculated: sends aren't recorded here, so there is no reliable denominator." },
  { label: "Return on investment", reason: "Costs aren't recorded in this app." },
];

/** The parts of a reply the report counts (no reply text needed). */
export interface ReportReply {
  status: DemoReplyRecord["status"];
  analysis: Pick<DemoReplyRecord["analysis"], "category">;
  activities?: Pick<LeadActivity, "kind" | "voidedAt">[] | null;
}

export function recoveryReport(replies: ReportReply[], revenue: RevenueEntry[], ctx: AttributionContext): RecoveryReport {
  const activitiesKnown = replies.length === 0 || replies.every((r) => Array.isArray(r.activities));
  const withAppointment = new Set<ReportReply>();
  let appointmentActions = 0;
  for (const r of replies) {
    if (r.status === "appointment_booked") withAppointment.add(r);
    for (const a of r.activities ?? []) {
      if (a.kind === "appointment_booked" && !a.voidedAt) {
        appointmentActions++;
        withAppointment.add(r);
      }
    }
  }
  return {
    repliesAnalysed: replies.length,
    interestedLeads: replies.filter((r) => r.analysis.category === "interested").length,
    interestedAwaitingReview: replies.filter((r) => r.analysis.category === "interested" && r.status === "awaiting_review").length,
    leadsAwaitingContact: replies.filter((r) => r.status === "contact_required").length,
    appointmentsRecorded: withAppointment.size,
    appointmentActions: activitiesKnown ? appointmentActions : null,
    revenue: revenueAttributionTotals(revenue, ctx),
    unavailable: NOT_TRACKED,
  };
}

/** Sales related to a lead: linked to the reply itself, or to the same customer. */
export function salesForLead(entries: RevenueEntry[], reply: Pick<DemoReplyRecord, "id" | "contactId">): RevenueEntry[] {
  return entries.filter((e) => e.replyId === reply.id || (!!reply.contactId && e.contactId === reply.contactId));
}
