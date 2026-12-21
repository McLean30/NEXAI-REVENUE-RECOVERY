/**
 * Mock Atlas provider: deterministic, rule-based answers built ONLY from the
 * gathered facts. It invents nothing: a figure that isn't in the facts is
 * reported as missing information, never as £0. Used until the Make NRR 10
 * adapter is enabled, and in tests.
 */

import { moneyFigure, type AtlasRequest, type AtlasResponse, type MoneyFigure } from "./contract";
import { DORMANT_MONTHS, type AtlasFacts } from "./facts";
import { formatMoney } from "@/lib/revenue/money";

const gbp = (pence: number | null) => (pence === null ? "an unknown amount" : formatMoney(pence, { whole: true }));

type FullRec = AtlasResponse["recommendations"][number];
type Rec = Omit<FullRec, "value"> & { value?: FullRec["value"] };
type Opp = AtlasResponse["opportunities"][number];

/** Unknown counts read as "an unknown number of", never 0. */
const n = (x: number | null) => (x === null ? "an unknown number of" : x.toLocaleString("en-GB"));
const plural = (x: number | null, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

function financials(f: AtlasFacts): MoneyFigure[] {
  const r = f.revenue;
  const ri = f.intelligence;
  const common = [
    moneyFigure("historical_revenue", r?.historicalMinor ?? null, r ? `Known for ${plural(r.historicalKnownCustomers, "customer")}` : undefined),
    moneyFigure("outstanding_quotation_value", f.quotations?.valueMinor ?? null, f.quotations ? `${plural(f.quotations.withValue, "quotation")} with a value of ${plural(f.quotations.outstanding, "outstanding quotation")}` : undefined),
    moneyFigure("estimated_opportunity_value", null, "Not estimated: no reliable basis yet"),
  ];
  if (ri) {
    // One financial system: the Revenue Intelligence ledger. Legacy entries are history and never added.
    return [
      ...common,
      moneyFigure("confirmed_recovered_revenue", ri.revenueThisMonthMinor, "Verified, attributed payments this month (Jobs & Payments)"),
      moneyFigure("commission_earned", ri.commissionThisMonthMinor, ri.commissionThisMonthMinor === null ? "Owners and admins only" : "Commission ledger, this month"),
      moneyFigure("commission_received", null, "See the commission statement"),
      moneyFigure("commission_outstanding", ri.commissionOutstandingMinor, ri.commissionOutstandingMinor === null ? "Owners and admins only" : "Commission ledger balance"),
    ];
  }
  return [
    ...common,
    moneyFigure("confirmed_recovered_revenue", r?.confirmedMinor ?? null, r ? `Verified, invoiced or paid sales (${plural(r.entries, "entry", "entries")} recorded)` : undefined),
    moneyFigure("commission_earned", r?.commissionEarnedMinor ?? null),
    moneyFigure("commission_received", r?.commissionReceivedMinor ?? null),
    moneyFigure("commission_outstanding", r?.commissionOutstandingMinor ?? null),
  ];
}

function missing(f: AtlasFacts): string[] {
  const m: string[] = [];
  if (!f.customers) m.push("Customer database figures couldn't be read.");
  else if (f.customers.total === 0) m.push("No customers have been imported yet.");
  if (f.customers && (f.customers.unknownLastPurchase ?? 0) > 0) m.push(`${plural(f.customers.unknownLastPurchase, "customer")} without a last purchase date.`);
  if (!f.quotations) m.push("Quotations aren't recorded in this database yet.");
  if (!f.replies) m.push("Reply triage (unified inbox) isn't available in this database yet.");
  if (f.intelligence) {
    if (f.revenue && f.revenue.entries > 0) m.push(`${plural(f.revenue.entries, "older sale")} on the Revenue history page are kept as history and not included in these figures.`);
  } else if (!f.revenue) m.push("Revenue entries couldn't be read.");
  else if (f.revenue.entries === 0) m.push("No recovered sales have been recorded yet.");
  if (f.revenue && f.revenue.historicalMinor === null) m.push("Historical customer value hasn't been provided.");
  return m;
}

export function mockAtlas(req: AtlasRequest, f: AtlasFacts): AtlasResponse {
  const who = f.scope.clientName ?? (f.scope.clientCount === 1 ? "your client" : `your ${plural(f.scope.clientCount, "client")}`);
  const c = f.customers;
  const recs: Rec[] = [];
  const opps: Opp[] = [];
  const evidence: string[] = [];
  const warnings: string[] = [];
  let summary = "";
  let analysis = "";
  let priority: AtlasResponse["priority"] = "medium";
  let suggested: AtlasResponse["suggested_message"] = null;
  const actions: AtlasResponse["suggested_actions"] = [];

  if (c) evidence.push(`${plural(c.total, "customer")} on file; ${n(c.emailEligible)} eligible for email, ${n(c.smsEligible)} confirmed for SMS.`);
  if (f.replies) evidence.push(`${n(f.replies.unread)} unread replies, ${n(f.replies.urgent)} urgent, ${n(f.replies.awaitingHandover)} ready to hand over.`);
  if (f.quotations) evidence.push(`${plural(f.quotations.outstanding, "outstanding quotation")}.`);

  const urgentFirst = () => {
    if (f.replies && f.replies.urgent > 0) {
      priority = "urgent";
      recs.push({ title: "Deal with urgent replies first", detail: `${plural(f.replies.urgent, "reply", "replies")} marked urgent (including any possible safety emergencies). Contact these customers personally before anything else.`, priority: "urgent", confidence: "high", evidence: [`${n(f.replies.urgent)} urgent in the inbox`], requires_human_review: true });
      actions.push({ label: "Open urgent replies", kind: "review_leads", requires_human_review: true });
    }
  };

  switch (req.request_type) {
    case "morning_briefing": {
      summary = `Good morning. Here is where things stand for ${who}.`;
      urgentFirst();
      if (f.replies && f.replies.unread > 0) recs.push({ title: "Read new replies", detail: `${plural(f.replies.unread, "unread reply", "unread replies")}.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
      if (f.replies && f.replies.followUpDue > 0) recs.push({ title: "Follow-ups due", detail: `${plural(f.replies.followUpDue, "lead")} need a follow-up today or earlier.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
      if (f.replies && f.replies.awaitingHandover > 0) recs.push({ title: "Hand over qualified leads", detail: `${plural(f.replies.awaitingHandover, "lead")} ready to pass to the client.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
      if (f.sms?.criticalOrOffline) { warnings.push("The SMS phone needs attention (offline, paused or reporting a problem)."); actions.push({ label: "Check SMS Health", kind: "check_device", requires_human_review: true }); }
      if (f.customerIntelligence) {
        const ci = f.customerIntelligence;
        if (ci.newToday > 0) recs.push({ title: "New opportunities today", detail: `${plural(ci.newToday, "opportunity", "opportunities")} found since midnight; ${n(ci.pendingReview)} await review in total.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
        if (ci.serviceOverdue > 0) recs.push({ title: "Overdue services", detail: `${plural(ci.serviceOverdue, "customer")} are past their usual service interval.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
        if (ci.approved > 0) recs.push({ title: "Approved opportunities without a draft", detail: `${plural(ci.approved, "opportunity", "opportunities")} approved; drafts still need Campaign Studio approval before anything is sent.`, priority: "low", confidence: "high", evidence: [], requires_human_review: true });
      }
      if (f.quotations && f.quotations.expiringSoon > 0) recs.push({ title: "Quotations expiring soon", detail: `${plural(f.quotations.expiringSoon, "quotation")} expire in the next 30 days.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
      if (recs.length === 0) analysis = "Nothing needs urgent attention in the data available.";
      break;
    }
    case "losing_revenue": {
      summary = `Possible revenue leaks for ${who}, from the data available.`;
      if (c && (c.dormant ?? 0) > 0) opps.push({ title: "Dormant customers", description: `${plural(c.dormant, "customer")} haven't bought in over ${DORMANT_MONTHS} months.`, priority: "high", confidence: "medium", customer_count: c.dormant, value: null, evidence: [`Last purchase date before the ${DORMANT_MONTHS}-month cut-off`] });
      if (f.quotations && f.quotations.outstanding > 0) opps.push({ title: "Unconverted quotations", description: `${plural(f.quotations.outstanding, "quotation")} still outstanding.`, priority: "high", confidence: "high", customer_count: null, value: moneyFigure("outstanding_quotation_value", f.quotations.valueMinor), evidence: [] });
      if (f.replies && f.replies.unread + f.replies.followUpDue > 0) opps.push({ title: "Replies waiting", description: `${n(f.replies.unread)} unread and ${n(f.replies.followUpDue)} follow-ups due — interested customers can go cold.`, priority: "high", confidence: "high", customer_count: null, value: null, evidence: [] });
      if (c && (c.serviceOverdue ?? 0) > 0) opps.push({ title: "Overdue services", description: `${plural(c.serviceOverdue, "customer")} are past their next service date.`, priority: "medium", confidence: "high", customer_count: c.serviceOverdue, value: null, evidence: [] });
      if (opps.length === 0) analysis = "No clear leaks are visible in the data available.";
      break;
    }
    case "dormant_customers": {
      summary = c ? `${plural(c.dormant, "customer")} of ${who} haven't bought in over ${DORMANT_MONTHS} months.` : "Customer data isn't available.";
      if (c && (c.dormant ?? 0) > 0) {
        opps.push({ title: "Win back dormant customers", description: "A reactivation campaign to eligible dormant customers.", priority: "high", confidence: "medium", customer_count: c.dormant, value: null, evidence: [] });
        actions.push({ label: "Review a dormant-customer segment", kind: "review_segment", requires_human_review: true });
      }
      if (c && (c.unknownLastPurchase ?? 0) > 0) warnings.push(`${plural(c.unknownLastPurchase, "customer")} have no last purchase date, so they can't be judged dormant or not.`);
      break;
    }
    case "outstanding_quotations": {
      const q = f.quotations;
      summary = q ? `${plural(q.outstanding, "outstanding quotation")} for ${who}.` : "Quotations aren't recorded yet.";
      if (q && q.outstanding > 0) {
        recs.push({ title: "Follow up quotations personally", detail: `Start with the ${plural(q.expiringSoon, "quotation")} expiring in the next 30 days.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
        actions.push({ label: "Review outstanding quotations", kind: "review_quotations", requires_human_review: true });
        if (q.withValue < q.outstanding) warnings.push(`${n(q.outstanding - q.withValue)} quotations have no value recorded, so the total is incomplete.`);
      }
      break;
    }
    case "fill_diary": {
      summary = `Ways to fill the diary for ${who}.`;
      if (c && (c.serviceDueSoon ?? 0) > 0) opps.push({ title: "Services due in the next 30 days", description: "Remind customers whose next service is due.", priority: "high", confidence: "high", customer_count: c.serviceDueSoon, value: null, evidence: [] });
      if (c && (c.serviceOverdue ?? 0) > 0) opps.push({ title: "Overdue services", description: "Customers past their service date.", priority: "medium", confidence: "high", customer_count: c.serviceOverdue, value: null, evidence: [] });
      if (f.replies && f.replies.callbacks > 0) opps.push({ title: "Callback requests", description: "Customers who asked to be called.", priority: "high", confidence: "high", customer_count: f.replies.callbacks, value: null, evidence: [] });
      if (opps.length) suggested = { channel: "sms", text: `Hi {first_name}, it's ${f.scope.clientName ?? "{business_name}"}. Your service is due — reply YES and we'll find a time that suits you. Reply STOP to opt out.` };
      break;
    }
    case "priority_leads": {
      summary = f.replies ? `Lead priorities for ${who}.` : "Lead triage isn't available yet.";
      urgentFirst();
      if (f.replies) {
        if (f.replies.callbacks) recs.push({ title: "Return callback requests", detail: `${plural(f.replies.callbacks, "customer")} asked for a call.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
        if (f.replies.interested) recs.push({ title: "Progress interested customers", detail: `${plural(f.replies.interested, "interested reply", "interested replies")}.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
      }
      break;
    }
    case "next_campaign": {
      summary = `A suggested next campaign for ${who}.`;
      const best = c && (c.serviceDueSoon ?? 0) > 0 ? "service reminders" : c && (c.dormant ?? 0) > 0 ? "dormant customer reactivation" : f.topServices[0] ? `a follow-up to customers who had ${f.topServices[0].label}` : null;
      if (best) recs.push({ title: `Consider ${best}`, detail: "Prepare a draft and check the audience; only eligible customers can be contacted, and nothing is sent without approval.", priority: "medium", confidence: "medium", evidence: [], requires_human_review: true });
      else analysis = "There isn't enough customer data to suggest a campaign.";
      actions.push({ label: "Draft a campaign in Campaign Studio", kind: "draft_campaign", requires_human_review: true });
      break;
    }
    case "campaign_performance": {
      summary = `Campaign activity for ${who}: ${plural(f.campaigns.emailDrafts, "email draft")}${f.campaigns.smsCampaigns !== null ? `, ${plural(f.campaigns.smsCampaigns, "active SMS campaign")}` : ""}.`;
      if (f.replies) evidence.push(`${n(f.replies.interested)} interested replies recorded.`);
      warnings.push("Open and click rates aren't available to Atlas yet; only recorded replies and sales are used.");
      break;
    }
    case "recovered_revenue":
    case "outstanding_commission": {
      const r = f.revenue;
      if (f.intelligence) {
        const ri = f.intelligence;
        summary = `Confirmed recovered revenue for ${who} this month: ${gbp(ri.revenueThisMonthMinor)} (last month ${gbp(ri.revenueLastMonthMinor)}).${ri.commissionOutstandingMinor === null ? "" : ` Commission outstanding: ${gbp(ri.commissionOutstandingMinor)}.`}`;
        actions.push({ label: "Review revenue and commission", kind: "review_revenue", requires_human_review: true });
        break;
      }
      summary = r ? (r.entries ? `${plural(r.entries, "sale")} recorded for ${who}. Figures below separate confirmed revenue from commission earned, received and outstanding.` : `No recovered sales recorded for ${who} yet.`) : "Revenue data isn't available.";
      if (r && r.commissionOutstandingMinor && r.commissionOutstandingMinor > 0) actions.push({ label: "Review revenue and commissions", kind: "review_revenue", requires_human_review: true });
      break;
    }
    case "system_health": {
      summary = "System health from the data available.";
      if (!f.sms) analysis = "SMS isn't set up in this database.";
      else if (f.sms.devices === 0) analysis = "No SMS phone is registered.";
      else if (f.sms.criticalOrOffline) { warnings.push("The SMS phone needs attention."); priority = "high"; actions.push({ label: "Check SMS Health", kind: "check_device", requires_human_review: true }); }
      else analysis = `SMS phone last reported at ${f.sms.lastHeartbeatAt ?? "an unknown time"}.`;
      break;
    }
    case "cross_selling": {
      if (f.customerIntelligence) {
        ciAnswer("cross_selling", f, who, { recs, opps, evidence, warnings, actions }, (s2, a2) => { summary = s2; analysis = a2; });
        break;
      }
      summary = f.topServices.length ? `Most common previous services for ${who}.` : "No service history to base cross-selling on.";
      for (const s of f.topServices.slice(0, 3)) opps.push({ title: `Customers who had ${s.label}`, description: "Consider a related service for this group.", priority: "medium", confidence: "low", customer_count: s.count, value: null, evidence: [`${plural(s.count, "customer")} with this previous service`] });
      break;
    }
    case "highest_value_quotes":
    case "price_review":
    case "fill_tomorrow":
    case "awaiting_client_updates":
    case "unpaid_completed_jobs":
    case "commission_this_month":
    case "overdue_settlements":
    case "campaigns_by_revenue":
    case "attribution_discrepancies":
    case "explain_month":
    case "top_actions": {
      const ri = f.intelligence;
      if (!ri) {
        summary = "Revenue Intelligence isn't set up in this database yet, so I can't answer that from records.";
        warnings.push("Revenue Intelligence figures are unavailable.");
        break;
      }
      evidence.push(`Confirmed revenue this month: ${gbp(ri.revenueThisMonthMinor)} (last month ${gbp(ri.revenueLastMonthMinor)}). Outstanding quotations are not revenue.`);
      const t = req.request_type;
      if (t === "highest_value_quotes") {
        summary = ri.topQuotations.length ? `The highest-value outstanding quotations for ${who}.` : `No outstanding quotations for ${who}.`;
        for (const q of ri.topQuotations) opps.push({ title: `Quotation ${q.reference}`, description: `${q.valueMinor === null ? "Value unknown" : gbp(q.valueMinor)}${q.score !== null ? `, score ${q.score}/100 (priority, not probability)` : ""}${q.expired ? " — the price has expired and must be reviewed before it's mentioned" : ""}.`, priority: q.expired ? "medium" : "high", confidence: "high", customer_count: null, value: moneyFigure("outstanding_quotation_value", q.valueMinor), evidence: [`Stage: ${q.stage.replace(/_/g, " ")}`] });
        if (ri.topQuotations.length) actions.push({ label: "Review outstanding quotations", kind: "review_quotations", requires_human_review: true });
      } else if (t === "price_review") {
        summary = `${plural(ri.priceReview, "quotation")} need a price review before anyone mentions the price.`;
        if (ri.priceReview > 0) { recs.push({ title: "Review expired or changed prices", detail: "Check each price with the client and record the decision. An expired price is never presented as still valid.", priority: "high", confidence: "high", evidence: [], requires_human_review: true }); actions.push({ label: "Open quotations needing a price check", kind: "review_quotations", requires_human_review: true }); }
      } else if (t === "fill_tomorrow") {
        summary = ri.tomorrow.freePlaces > 0 ? `${plural(ri.tomorrow.freePlaces, "free place")} tomorrow across ${plural(ri.tomorrow.slots, "slot")}${ri.tomorrow.services.length ? ` (${ri.tomorrow.services.join(", ")})` : ""}.` : "No free places recorded for tomorrow.";
        if (ri.tomorrow.freePlaces > 0) {
          recs.push({ title: "Use the matching shortlist", detail: "Open each slot, review the suggested customers and queue a small group. Groups are capped at the free places, and a person confirms every booking.", priority: "high", confidence: "high", evidence: [`${n(ri.freePlacesNext7)} free places in the next 7 days`], requires_human_review: true });
          actions.push({ label: "Open Fill My Diary", kind: "review_diary", requires_human_review: true });
        }
      } else if (t === "awaiting_client_updates") {
        summary = `${plural(ri.awaitingClientUpdates, "handed-over lead")} are waiting for, or overdue, a client update.`;
        if (ri.awaitingClientUpdates > 0) { recs.push({ title: "Ask the client how each lead went", detail: "Record the outcome so revenue can be confirmed and follow-ups stop where they should.", priority: "medium", confidence: "high", evidence: [], requires_human_review: true }); actions.push({ label: "Contact the client about outcomes", kind: "contact_client", requires_human_review: true }); }
      } else if (t === "unpaid_completed_jobs") {
        summary = `${plural(ri.completedUnpaid, "completed job")} don't have full payment confirmed.`;
        if (ri.completedUnpaid > 0) { recs.push({ title: "Confirm payment with the client", detail: "Ask for payment evidence; an owner or admin verifies it before it counts as revenue.", priority: "medium", confidence: "high", evidence: [], requires_human_review: true }); actions.push({ label: "Review jobs awaiting payment", kind: "review_jobs", requires_human_review: true }); }
      } else if (t === "commission_this_month") {
        summary = ri.commissionThisMonthMinor === null ? "Commission figures are visible to owners and admins only." : `Commission earned this month: ${gbp(ri.commissionThisMonthMinor)}, plus running charges of ${gbp(ri.runningChargesThisMonthMinor)}. Total outstanding: ${gbp(ri.commissionOutstandingMinor)}.`;
        if (ri.commissionThisMonthMinor !== null) actions.push({ label: "Review the commission statement", kind: "review_revenue", requires_human_review: true });
      } else if (t === "overdue_settlements") {
        summary = ri.overdueSettlements === null ? "Settlements are visible to owners and admins only." : ri.overdueSettlements.clients ? `${plural(ri.overdueSettlements.clients, "client")} overdue, ${gbp(ri.overdueSettlements.overdueMinor)} in total.` : "No settlements are overdue.";
        if (ri.overdueSettlements?.clients) { recs.push({ title: "Chase overdue settlements", detail: "Contact each client about the overdue balance. Atlas doesn't create invoices or record receipts.", priority: "high", confidence: "high", evidence: [], requires_human_review: true }); actions.push({ label: "Open the settlement queue", kind: "review_revenue", requires_human_review: true }); }
      } else if (t === "campaigns_by_revenue") {
        summary = ri.campaignsByRevenue.length ? `Campaigns ranked by confirmed revenue this month for ${who}.` : "No confirmed revenue is linked to a campaign this month.";
        for (const c of ri.campaignsByRevenue) evidence.push(`${c.name} (${c.channel}): ${gbp(c.revenueMinor)} from ${plural(c.payingJobs, "paying job")}.`);
      } else if (t === "attribution_discrepancies") {
        summary = `${plural(ri.attributionIssues, "attribution or payment discrepancy", "attribution or payment discrepancies")} to resolve.`;
        if (ri.attributionIssues > 0) { recs.push({ title: "Resolve discrepancies before approving reports", detail: "Review each job's link to NRR activity and any possible duplicate payments.", priority: "high", confidence: "high", evidence: [], requires_human_review: true }); actions.push({ label: "Open the attribution review", kind: "review_jobs", requires_human_review: true }); }
      } else if (t === "explain_month") {
        const diff = ri.revenueThisMonthMinor - ri.revenueLastMonthMinor;
        summary = `So far this month ${who} has ${gbp(ri.revenueThisMonthMinor)} of confirmed recovered revenue, ${diff === 0 ? "the same as" : diff > 0 ? `${gbp(diff)} more than` : `${gbp(-diff)} less than`} last month in total.`;
        analysis = `Jobs completed: ${n(ri.jobsCompletedThisMonth)} this month (${n(ri.jobsCompletedLastMonth)} last month). Revenue counts only verified, attributed payments, so it can lag behind completed work while payment is confirmed (${plural(ri.completedUnpaid, "job")} awaiting payment).`;
        if (ri.campaignsByRevenue[0]) evidence.push(`Top campaign: ${ri.campaignsByRevenue[0].name} with ${gbp(ri.campaignsByRevenue[0].revenueMinor)}.`);
      } else {
        summary = `The most important things to do now for ${who}, from the records.`;
        urgentFirst();
        const cands: Rec[] = [];
        if (ri.attributionIssues > 0) cands.push({ title: "Resolve attribution discrepancies", detail: `${plural(ri.attributionIssues, "item")} could cause revenue to be missed or counted twice.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
        if (ri.overdueSettlements?.clients) cands.push({ title: "Chase overdue settlements", detail: `${gbp(ri.overdueSettlements.overdueMinor)} overdue.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
        if (ri.tomorrow.freePlaces > 0) cands.push({ title: "Fill tomorrow's free places", detail: `${plural(ri.tomorrow.freePlaces, "place")} free tomorrow.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
        if (ri.priceReview > 0) cands.push({ title: "Review quotation prices", detail: `${plural(ri.priceReview, "quotation")} need a price check.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
        if (ri.completedUnpaid > 0) cands.push({ title: "Confirm payment for completed jobs", detail: `${plural(ri.completedUnpaid, "job")} awaiting payment.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
        if (ri.awaitingClientUpdates > 0) cands.push({ title: "Get client updates on handed-over leads", detail: `${plural(ri.awaitingClientUpdates, "lead")} waiting.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
        if (ri.eligibleQuotations > 0) cands.push({ title: "Prepare a quotation recovery campaign", detail: `${plural(ri.eligibleQuotations, "eligible quotation")}. Drafts need approval before anything is sent.`, priority: "medium", confidence: "medium", evidence: [], requires_human_review: true });
        recs.push(...cands.slice(0, Math.max(0, 5 - recs.length)));
        if (recs.length === 0) analysis = "Nothing needs attention in the records available.";
      }
      break;
    }
    case "database_audit":
    case "database_health":
    case "top_opportunities":
    case "service_reminders":
    case "high_value_dormant":
    case "overdue_quotes":
    case "spare_appointments":
    case "explain_opportunity":
    case "explain_customer":
    case "weekly_priorities":
    case "contact_conflicts": {
      ciAnswer(req.request_type, f, who, { recs, opps, evidence, warnings, actions }, (s2, a2, p2) => { summary = s2; analysis = a2; if (p2) priority = p2; });
      break;
    }
    default: {
      summary = `I can answer from ${who}'s data: customers, quotations, replies, campaigns, revenue and SMS health. Try one of the quick actions.`;
      analysis = "This is the built-in assistant. Free-text questions are answered fully once the Atlas AI scenario is connected.";
    }
  }

  return {
    request_id: req.request_id,
    conversation_id: req.conversation_id,
    client_id: req.client_id,
    summary,
    analysis,
    recommendations: recs.map((r) => ({ ...r, value: r.value ?? null })),
    opportunities: opps,
    suggested_actions: actions,
    suggested_message: suggested,
    priority,
    supporting_evidence: evidence,
    missing_information: missing(f),
    requires_human_review: true,
    warnings,
    financials: financials(f),
  };
}

// ------------------------------------------------------------ Customer Intelligence
const TYPE_TEXT: Record<string, string> = {
  service_due: "service due soon", service_overdue: "service overdue", dormant_emerging: "recently dormant", dormant_long: "long-term dormant",
  high_value_dormant: "high-value dormant", repeat_business: "repeat business", unconverted_interest: "interest not followed up", seasonal: "seasonal",
  cross_sell: "cross-selling", lost_quote: "lost quotation", expired_quote_review: "quotation needing a price review", spare_capacity: "spare appointments",
  cancelled_appointment: "cancelled appointment", stalled_lead: "stalled lead", unconverted_enquiry: "enquiry not converted", later_contact: "asked to be contacted later",
  missed_followup: "missed follow-up",
};
const PROTECTION_TEXT: Record<string, string> = {
  not_eligible: "not eligible or suppressed", unresolved_complaint: "unresolved complaint", safety: "possible safety emergency", declined_recently: "declined recently",
  asked_for_later: "asked to be contacted later", upcoming_appointment: "upcoming appointment", uncertain_send: "uncertain text outcome", frequency_limit: "contact limit reached",
  campaign_conflict: "already in a prepared campaign", email_cooldown: "emailed recently", sms_cooldown: "texted recently", recent_contact: "contacted recently",
  unanswered_question: "unanswered question", possible_duplicate: "possible duplicate", followups_stopped: "follow-ups stopped",
};

type Bag = { recs: Rec[]; opps: Opp[]; evidence: string[]; warnings: string[]; actions: AtlasResponse["suggested_actions"] };

function ciAnswer(t: string, f: AtlasFacts, who: string, b: Bag, set: (summary: string, analysis: string, priority?: AtlasResponse["priority"]) => void) {
  const ci = f.customerIntelligence;
  if (!ci) { set("Customer Intelligence isn't set up in this database yet, so I can't answer that from records.", ""); b.warnings.push("Customer Intelligence figures are unavailable."); return; }
  const est = (o: { estimatedMinor: number | null }) => (o.estimatedMinor === null ? null : moneyFigure("estimated_opportunity_value", o.estimatedMinor, "Estimate from recorded prices or history (not revenue)"));
  const oppOf = (o: AtlasFacts["customerIntelligence"] extends infer C ? C extends { top: (infer X)[] } ? X : never : never) => ({
    title: `${TYPE_TEXT[o.type] ?? o.type} (priority ${o.priority})`, description: o.rationale, priority: (o.priority >= 70 ? "high" : o.priority >= 40 ? "medium" : "low") as Opp["priority"],
    confidence: "medium" as const, customer_count: null, value: est(o), evidence: [o.blocked ? "Contact is currently blocked by protections" : "Contact checks passed when last scanned"],
  });
  b.evidence.push(`${plural(ci.open, "open opportunity", "open opportunities")}; ${n(ci.pendingReview)} awaiting review; ${n(ci.blocked)} blocked by contact protections.`);
  if (ci.lastScanAt) b.evidence.push(`Last successful scan: ${ci.lastScanAt.slice(0, 16).replace("T", " ")} (UTC).`); else b.warnings.push("No successful opportunity scan yet: run one from Customer Intelligence.");
  const review = (label: string) => b.actions.push({ label, kind: "open_page", requires_human_review: true });
  switch (t) {
    case "top_opportunities": {
      set(ci.top.length ? `The highest-priority opportunities for ${who}. Priority ranks work; it isn't a probability.` : `No open opportunities for ${who}.`, "");
      for (const o of ci.top.slice(0, 5)) b.opps.push(oppOf(o));
      if (ci.top.length) review("Open the Opportunity Centre");
      break;
    }
    case "service_reminders": {
      set(`${plural(ci.serviceOverdue, "customer")} overdue and ${plural(ci.serviceDue, "customer")} due soon for ${who}.`, "Worked out from approved catalogue intervals and each customer's own service history; customers with a matching booking are left out.");
      if (ci.servicesApproved === 0) b.warnings.push("No services are approved in this client's catalogue, so no reminders can be worked out.");
      if (ci.serviceOverdue + ci.serviceDue > 0) { b.recs.push({ title: "Prepare a service reminder campaign", detail: "Approve the reminders you agree with, then create a draft. Only customers who pass the contact checks are included, and the draft still needs approval.", priority: "high", confidence: "high", evidence: [], requires_human_review: true }); b.actions.push({ label: "Review service reminders", kind: "draft_campaign", requires_human_review: true }); }
      break;
    }
    case "high_value_dormant": {
      set(`${plural(ci.highValueDormant, "high-value customer")} of ${who} have gone quiet.`, "High value uses the client's own threshold. Customers without a recorded date are never counted as dormant.");
      for (const o of ci.top.filter((x) => x.type === "high_value_dormant").slice(0, 5)) b.opps.push(oppOf(o));
      if (ci.highValueDormant > 0) b.recs.push({ title: "Personal win-back approach", detail: "Consider a call or personal email from the client for these customers, after checking each one's contact protections.", priority: "high", confidence: "medium", evidence: [], requires_human_review: true });
      break;
    }
    case "cross_selling": {
      set(ci.crossSell ? `${plural(ci.crossSell, "cross-selling opportunity", "cross-selling opportunities")} for ${who}, from approved rules and recorded purchases only.` : `No cross-selling opportunities for ${who}.`, "Suggestions never assume faults, needs or equipment that aren't in the records.");
      for (const o of ci.top.filter((x) => x.type === "cross_sell").slice(0, 5)) b.opps.push(oppOf(o));
      review("Open Cross-Selling");
      break;
    }
    case "overdue_quotes": {
      set(`${plural(ci.quotation, "quotation opportunity", "quotation opportunities")} for ${who}${ci.byType.expired_quote_review ? `, ${n(ci.byType.expired_quote_review)} needing a price review first` : ""}.`, "An expired price is never presented as still valid.");
      if (ci.quotationValueMinor !== null) b.evidence.push(`Quoted value of these opportunities: ${gbp(ci.quotationValueMinor)} (quoted, not revenue).`);
      b.actions.push({ label: "Review quotations", kind: "review_quotations", requires_human_review: true });
      break;
    }
    case "spare_appointments": {
      set(ci.capacity ? `${plural(ci.capacity, "slot")} with free places in the next two weeks for ${who}.` : "No spare appointments in the next two weeks.", ci.capacityValueMinor !== null ? `Free places × estimated job value: ${gbp(ci.capacityValueMinor)} (capacity, not revenue).` : "");
      if (ci.capacity) b.actions.push({ label: "Open Fill My Diary", kind: "review_diary", requires_human_review: true });
      break;
    }
    case "explain_opportunity": {
      const o = ci.focus?.opportunity;
      if (!o) { set("I couldn't find that opportunity, or you can't see its client.", ""); break; }
      set(`This is a ${TYPE_TEXT[o.type] ?? o.type} opportunity with priority ${o.priority} of 100 (a ranking, not a probability).`, o.rationale);
      for (const r of [...(o.reasons ?? [])].sort((x, y) => y.points - x.points)) b.evidence.push(`${r.factor.replace(/_/g, " ")}: ${r.points} of ${r.max} points`);
      b.evidence.push(`Evidence ${o.evidence ?? "unknown"}, confidence ${o.confidence ?? "unknown"}.`);
      if (o.missing?.length) b.warnings.push(`Missing: ${o.missing.join(", ")}.`);
      if (o.protections?.length) b.warnings.push(`Contact restrictions: ${o.protections.map((p) => PROTECTION_TEXT[p] ?? p).join(", ")}.`);
      if (o.estimatedMinor !== null) b.evidence.push(`Estimated value ${gbp(o.estimatedMinor)}${o.valueBasis ? ` (${o.valueBasis})` : ""}: an estimate, not revenue.`);
      break;
    }
    case "explain_customer": {
      const c = ci.focus?.customer;
      if (!c) { set("I couldn't find that customer, or you can't see their client.", ""); break; }
      set(`This customer has ${plural(c.openOpportunities.length, "open opportunity", "open opportunities")} and ${plural(c.completedJobs, "completed job")}${c.dormancyMonths !== null ? `; last activity ${c.dormancyMonths} months ago` : "; no activity date recorded"}.`, "");
      for (const o of c.openOpportunities.slice(0, 5)) b.opps.push(oppOf(o));
      for (const s of c.services) b.evidence.push(`${s.name}: last ${s.lastDate ?? "unknown"}${s.nextDue ? `, next due ${s.nextDue}` : ""}`);
      if (c.protections.length) b.warnings.push(`Contact restrictions: ${c.protections.map((p) => PROTECTION_TEXT[p] ?? p).join(", ")}.`);
      break;
    }
    case "contact_conflicts": {
      const entries = Object.entries(ci.conflicts).sort((x, y) => y[1] - x[1]);
      set(entries.length ? `${plural(ci.blocked, "open opportunity", "open opportunities")} for ${who} are blocked by contact protections.` : "No open opportunities are blocked by contact protections.", "Protections can't be overridden by scores, approvals or segments. Atlas can't change consent or suppressions.");
      for (const [k, v] of entries) b.evidence.push(`${PROTECTION_TEXT[k] ?? k}: ${n(v)}`);
      if (ci.conflicts.unresolved_complaint) b.recs.push({ title: "Resolve complaints first", detail: `${plural(ci.conflicts.unresolved_complaint, "customer")} with an unresolved complaint can't be contacted for marketing.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
      break;
    }
    case "database_audit":
    case "database_health": {
      if (ci.scope === "all" || !ci.customers) { set("Choose a single client for a database audit: health is worked out per customer database.", ""); break; }
      const cu = ci.customers;
      set(`${who}'s customer database scores ${ci.healthScore ?? "—"} out of 100 for health.`, `${n(cu.total)} records; ${n(cu.anyEligible)} can currently be contacted for marketing; ${n(cu.dormant)} dormant; ${n(cu.historyUnknown)} with no history recorded (unknown, not inactive).`);
      for (const i of ci.improvements.slice(0, 5)) b.recs.push({ title: i.action, detail: `${n(i.count)} records.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
      if (t === "database_audit") { b.evidence.push(`Estimated opportunity (primary per customer): ${gbp(ci.estimatedOpportunityMinor)} (estimate, not revenue).`); b.actions.push({ label: "Open the Database Audit", kind: "open_page", requires_human_review: true }); }
      break;
    }
    case "weekly_priorities": {
      set(`This week's priorities for ${who}, from the records.`, "");
      const cands: Rec[] = [];
      if (ci.pendingReview > 0) cands.push({ title: "Review new opportunities", detail: `${plural(ci.pendingReview, "opportunity", "opportunities")} waiting for review.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
      if (ci.serviceOverdue > 0) cands.push({ title: "Service reminders", detail: `${plural(ci.serviceOverdue, "customer")} overdue.`, priority: "high", confidence: "high", evidence: [], requires_human_review: true });
      if (ci.highValueDormant > 0) cands.push({ title: "High-value win-back", detail: `${plural(ci.highValueDormant, "customer")}.`, priority: "medium", confidence: "medium", evidence: [], requires_human_review: true });
      if (ci.capacity > 0) cands.push({ title: "Fill spare appointments", detail: `${plural(ci.capacity, "slot")} with free places.`, priority: "medium", confidence: "high", evidence: [], requires_human_review: true });
      if (ci.crossSell > 0) cands.push({ title: "Cross-selling", detail: `${plural(ci.crossSell, "opportunity", "opportunities")} from approved rules.`, priority: "low", confidence: "medium", evidence: [], requires_human_review: true });
      b.recs.push(...cands.slice(0, 5));
      if (cands.length === 0) set(`Nothing stands out for ${who} this week.`, "");
      break;
    }
  }
}
