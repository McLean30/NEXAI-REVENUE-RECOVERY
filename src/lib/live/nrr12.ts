/**
 * NRR 12 — Revenue Opportunity Scanner (Make 9302287): ADVISORY, simulation-tested.
 *
 * The dashboard's own scanner (nrr_private opportunity scan, Customer
 * Intelligence) is the source of truth for opportunities, eligibility,
 * exclusions, audiences and money. NRR 12's report is parsed here only to
 * compare it with the dashboard's figures; it is never written into
 * opportunity, campaign or revenue records, and fictional scanner output can't
 * reach live records.
 *
 * Two accepted outputs: the scenario's current FLAT outputs (parseNrr12Flat) or the
 * proposed envelope (report_json, JSON text or object):
 *   { request_id, simulation: true|false, generated_at,
 *     categories: [{ category, customers, recommended_campaign, priority: high|medium|low,
 *                    reason, estimated_value_pence: int|null, needs_review: int }] }
 * Money: integer pence; unknown is null (never 0); an estimate is never confirmed revenue.
 */
import { outputObject, type RunResult } from "./make-run";

export const NRR12_CATEGORIES = [
  "lost_quotations", "service_reminders", "dormant_customers", "cross_selling", "appointment_capacity",
  "predictive_reactivation", "stalled_leads", "incomplete_bookings", "data_quality", "campaign_recommendations",
] as const;
export type Nrr12Category = (typeof NRR12_CATEGORIES)[number];

export interface Nrr12Line { category: Nrr12Category; customers: number; recommendedCampaign: string | null; priority: "high" | "medium" | "low"; reason: string | null; estimatedValuePence: number | null; needsReview: number }
export interface Nrr12Report { simulation: boolean; lines: Nrr12Line[]; rejected: number; label: string }

export interface Nrr12Opportunity {
  opportunityId: string; type: string; customerId: string; sourceRecordId: string | null; serviceType: string | null; priorityScore: number | null;
  priorityCategory: "high" | "medium" | "low"; recommendedChannel: string | null; recommendedAction: string | null; financialValuePence: number | null; valueBasis: string | null;
  contactEligible: boolean; primary: boolean; humanReviewRequired: boolean; evidence: string[]; missing: string[];
}
export interface Nrr12FlatReport {
  format: "flat"; simulation: boolean; label: string; clientId: string | null; scanDate: string | null;
  counts: Record<string, number | null>; opportunities: Nrr12Opportunity[]; campaigns: { campaignType: string; audienceSize: number; requiresHumanReview: boolean }[];
  rejected: number; warnings: string[];
}

const UUIDRE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const intOrNull = (v: unknown): number | null | undefined => v === null || v === undefined ? null : typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 300)).slice(0, 20) : []);
const COUNT_FIELDS = ["customer_records_scanned", "unique_customers_scanned", "eligible_customers", "excluded_customers", "opportunities_identified",
  "primary_opportunities", "secondary_opportunities", "high_priority_opportunities"] as const;

/**
 * NRR 12's CURRENT output: separate scenario outputs (success, status, request_id,
 * client_id, …, opportunities[], recommended_campaigns[], sent_count). Strict:
 * a report that claims automatic action or any sent message, a request/client
 * mismatch, or a non-integer amount anywhere is refused as a whole. Advisory
 * only: nothing here is written to records or affects dispatch or revenue.
 */
export function parseNrr12Flat(o: Record<string, unknown>, requestId: string, expectedClientId: string | null): { ok: true; report: Nrr12FlatReport } | { ok: false; reason: string } {
  if (o.request_id !== requestId) return { ok: false, reason: "NRR 12 answered for a different request." };
  const clientId = o.client_id === null || o.client_id === undefined || o.client_id === "" ? null : typeof o.client_id === "string" && UUIDRE.test(o.client_id) ? o.client_id.toLowerCase() : "invalid";
  if (clientId === "invalid") return { ok: false, reason: "NRR 12 returned an invalid client_id." };
  if (expectedClientId && clientId !== expectedClientId.toLowerCase()) return { ok: false, reason: "NRR 12 answered for a different client." };
  if (o.automatic_action_allowed === true) return { ok: false, reason: "NRR 12 claimed automatic action is allowed: refused (advisory only)." };
  if (o.sent_count !== undefined && o.sent_count !== 0 && o.sent_count !== "0") return { ok: false, reason: "NRR 12 reported sent messages: refused (it must never send)." };
  if (o.success === false) return { ok: false, reason: `NRR 12 reported failure (${String(o.status ?? "unknown").slice(0, 60)}).` };
  const counts: Record<string, number | null> = {};
  for (const k of COUNT_FIELDS) { const v = intOrNull(o[k]); if (v === undefined) return { ok: false, reason: `NRR 12 ${k} isn't a whole number.` }; counts[k] = v; }
  let fin: unknown = o.financial_summary;
  if (typeof fin === "string") { try { fin = JSON.parse(fin); } catch { return { ok: false, reason: "NRR 12 financial_summary is unreadable." }; } }
  if (fin && typeof fin === "object") {
    for (const [k, v] of Object.entries(fin as Record<string, unknown>)) {
      if (/(_minor|_pence)$/.test(k) && intOrNull(v) === undefined) return { ok: false, reason: `NRR 12 financial_summary.${k} isn't integer pence.` };
    }
  }
  let rejected = 0;
  const opportunities: Nrr12Opportunity[] = [];
  for (const r of Array.isArray(o.opportunities) ? o.opportunities.slice(0, 500) : []) {
    const x = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
    const value = intOrNull(x.financial_value_minor);
    if (value === undefined) return { ok: false, reason: "An NRR 12 opportunity has a non-integer financial_value_minor." };
    const id = text(x.opportunity_id, 100), customer = typeof x.customer_id === "string" && UUIDRE.test(x.customer_id) ? x.customer_id.toLowerCase() : null;
    if (!id || !customer || !text(x.opportunity_type, 60)) { rejected++; continue; }
    const pc = String(x.priority_category ?? "").toLowerCase();
    opportunities.push({
      opportunityId: id, type: text(x.opportunity_type, 60)!, customerId: customer, sourceRecordId: text(x.source_record_id, 120), serviceType: text(x.service_type, 120),
      priorityScore: typeof x.priority_score === "number" && Number.isFinite(x.priority_score) ? x.priority_score : null,
      priorityCategory: pc === "high" || pc === "low" ? pc : "medium", recommendedChannel: text(x.recommended_channel, 20), recommendedAction: text(x.recommended_action, 300),
      financialValuePence: value, valueBasis: text(x.value_basis, 200), contactEligible: x.contact_eligible === true, primary: x.primary_opportunity === true,
      humanReviewRequired: x.human_review_required !== false, evidence: texts(x.supporting_evidence), missing: texts(x.missing_information),
    });
  }
  const campaigns = (Array.isArray(o.recommended_campaigns) ? o.recommended_campaigns.slice(0, 50) : []).flatMap((r) => {
    const x = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
    const size = intOrNull(x.audience_size);
    if (!text(x.campaign_type, 80) || size === undefined || size === null) { rejected++; return []; }
    return [{ campaignType: text(x.campaign_type, 80)!, audienceSize: size, requiresHumanReview: x.requires_human_review !== false }];
  });
  const simulation = o.simulation_mode !== false;
  return { ok: true, report: { format: "flat", simulation, label: simulation ? "NRR 12 simulation (fictional fixtures; not your records)" : "NRR 12 report (advisory; the dashboard scanner is authoritative)",
    clientId, scanDate: text(o.scan_date, 40), counts, opportunities, campaigns, rejected, warnings: texts(o.warnings) } };
}

/** Either envelope: report_json (proposed) or the scenario's current flat outputs. */
export function parseNrr12Any(run: RunResult, requestId: string, expectedClientId: string | null) {
  if (run.kind !== "finished") return { ok: false as const, reason: "NRR 12 didn't finish." };
  const outs = run.outputs ?? {};
  if ("report_json" in outs) return parseNrr12(run, requestId);
  return parseNrr12Flat(outs, requestId, expectedClientId);
}

export function parseNrr12(run: RunResult, requestId: string): { ok: true; report: Nrr12Report } | { ok: false; reason: string } {
  if (run.kind !== "finished") return { ok: false, reason: "NRR 12 didn't finish." };
  const o = outputObject(run.outputs, "report_json");
  if (!o) return { ok: false, reason: "NRR 12 returned no readable report_json." };
  if (o.request_id !== requestId) return { ok: false, reason: "NRR 12 answered for a different request." };
  const lines: Nrr12Line[] = []; let rejected = 0;
  const seen = new Set<string>();
  for (const r of Array.isArray(o.categories) ? o.categories.slice(0, 50) : []) {
    const x = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
    const cat = String(x.category ?? "") as Nrr12Category;
    const customers = Number(x.customers);
    const v = x.estimated_value_pence;
    const valueOk = v === null || v === undefined || (typeof v === "number" && Number.isInteger(v) && v >= 0);
    if (!(NRR12_CATEGORIES as readonly string[]).includes(cat) || seen.has(cat) || !Number.isInteger(customers) || customers < 0 || !valueOk) { rejected++; continue; }
    seen.add(cat);
    lines.push({
      category: cat, customers, recommendedCampaign: typeof x.recommended_campaign === "string" ? x.recommended_campaign.slice(0, 120) : null,
      priority: x.priority === "high" || x.priority === "low" ? x.priority : "medium", reason: typeof x.reason === "string" ? x.reason.slice(0, 300) : null,
      estimatedValuePence: typeof v === "number" ? v : null, needsReview: Number.isInteger(Number(x.needs_review)) ? Math.max(0, Number(x.needs_review)) : 0,
    });
  }
  const simulation = o.simulation !== false;
  return { ok: true, report: { simulation, lines, rejected, label: simulation ? "NRR 12 simulation (advisory, not your records)" : "NRR 12 report (advisory; the dashboard scanner is authoritative)" } };
}
