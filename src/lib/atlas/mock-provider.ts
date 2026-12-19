/**
 * Mock Atlas provider: deterministic, rule-based answers built ONLY from the
 * gathered facts. It invents nothing: a figure that isn't in the facts is
 * reported as missing information, never as £0. Used until the Make NRR 10
 * adapter is enabled, and in tests.
 */

import { moneyFigure, type AtlasRequest, type AtlasResponse, type MoneyFigure } from "./contract";
import { DORMANT_MONTHS, type AtlasFacts } from "./facts";

type FullRec = AtlasResponse["recommendations"][number];
type Rec = Omit<FullRec, "value"> & { value?: FullRec["value"] };
type Opp = AtlasResponse["opportunities"][number];

/** Unknown counts read as "an unknown number of", never 0. */
const n = (x: number | null) => (x === null ? "an unknown number of" : x.toLocaleString("en-GB"));
const plural = (x: number | null, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

function financials(f: AtlasFacts): MoneyFigure[] {
  const r = f.revenue;
  return [
    moneyFigure("historical_revenue", r?.historicalMinor ?? null, r ? `Known for ${plural(r.historicalKnownCustomers, "customer")}` : undefined),
    moneyFigure("outstanding_quotation_value", f.quotations?.valueMinor ?? null, f.quotations ? `${plural(f.quotations.withValue, "quotation")} with a value of ${plural(f.quotations.outstanding, "outstanding quotation")}` : undefined),
    moneyFigure("estimated_opportunity_value", null, "Not estimated: no reliable basis yet"),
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
  if (!f.revenue) m.push("Revenue entries couldn't be read.");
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
      summary = f.topServices.length ? `Most common previous services for ${who}.` : "No service history to base cross-selling on.";
      for (const s of f.topServices.slice(0, 3)) opps.push({ title: `Customers who had ${s.label}`, description: "Consider a related service for this group.", priority: "medium", confidence: "low", customer_count: s.count, value: null, evidence: [`${plural(s.count, "customer")} with this previous service`] });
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
