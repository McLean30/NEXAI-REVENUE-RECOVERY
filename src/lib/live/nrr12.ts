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
 * Expected output (report_json, JSON text or object):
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
