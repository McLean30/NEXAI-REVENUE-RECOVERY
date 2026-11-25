/**
 * Aggregated customer analysis payload for the future NRR 01 – AI Customer &
 * Campaign Analyser (Make.com). Milestone 2B only BUILDS this payload; it is
 * never sent anywhere.
 *
 * Privacy rules:
 *  - Contains only counts and approved business information — no names,
 *    emails, phone numbers, references, notes or individual dates.
 *  - Groups smaller than MIN_GROUP_SIZE are merged so that no segment can
 *    single out an individual customer.
 */

export const MIN_GROUP_SIZE = 5;
export const PAYLOAD_SCHEMA_VERSION = "nrr01.customer-analysis.v1";

export interface AnalysisAggregates {
  total: number;
  eligible: number;
  by_period: { period: string; total: number; eligible: number }[];
  by_category_period: { category: string | null; period: string; total: number; eligible: number }[];
}

export interface AnalysisBusinessInfo {
  businessName: string;
  industry: string;
  businessDescription: string;
  servicesOffered: string[];
}

export interface CustomerAnalysisPayload {
  schema_version: typeof PAYLOAD_SCHEMA_VERSION;
  business_name: string;
  industry: string;
  business_description: string;
  services_offered: string[];
  campaign_goal: string;
  database_summary: {
    total_contacts: number;
    marketing_eligible_contacts: number;
    purchase_date_known_contacts: number;
  };
  customer_segments: {
    segment_name: string;
    previous_service_category: string;
    last_purchase_period: string;
    customer_count: number;
    marketing_eligible_count: number;
  }[];
  privacy: { contains_personal_data: false; minimum_group_size: number; note: string };
}

const PERIOD_ORDER = ["0-6 months", "6-12 months", "12-24 months", "24+ months", "unknown"];
const PERIOD_NAMES: Record<string, string> = {
  "0-6 months": "Recent",
  "6-12 months": "Lapsing",
  "12-24 months": "Dormant",
  "24+ months": "Long-dormant",
  unknown: "Unknown-recency",
};

export function buildCustomerAnalysisPayload(
  business: AnalysisBusinessInfo,
  agg: AnalysisAggregates,
  campaignGoal = "Identify reactivation opportunities",
): CustomerAnalysisPayload {
  // Merge small category groups into "Other" per period, then drop any group
  // still below the threshold (its customers remain counted in the summary).
  const merged = new Map<string, { category: string; period: string; total: number; eligible: number }>();
  for (const g of agg.by_category_period) {
    const category = g.category?.trim() || "Uncategorised";
    const key = (g.total >= MIN_GROUP_SIZE ? category : "Other") + "|" + g.period;
    const cur = merged.get(key) ?? { category: g.total >= MIN_GROUP_SIZE ? category : "Other", period: g.period, total: 0, eligible: 0 };
    cur.total += g.total;
    cur.eligible += g.eligible;
    merged.set(key, cur);
  }
  const segments = [...merged.values()]
    .filter((g) => g.total >= MIN_GROUP_SIZE)
    .sort((a, b) => PERIOD_ORDER.indexOf(a.period) - PERIOD_ORDER.indexOf(b.period) || b.total - a.total)
    .map((g) => ({
      segment_name: `${PERIOD_NAMES[g.period] ?? g.period} ${g.category.toLowerCase()} customers`,
      previous_service_category: g.category,
      last_purchase_period: g.period,
      customer_count: g.total,
      // Small eligible counts are rounded down to 0 to avoid singling anyone out.
      marketing_eligible_count: g.eligible >= MIN_GROUP_SIZE ? g.eligible : 0,
    }));

  const unknown = agg.by_period.find((p) => p.period === "unknown")?.total ?? 0;
  return {
    schema_version: PAYLOAD_SCHEMA_VERSION,
    business_name: business.businessName,
    industry: business.industry,
    business_description: business.businessDescription,
    services_offered: business.servicesOffered,
    campaign_goal: campaignGoal,
    database_summary: {
      total_contacts: agg.total,
      marketing_eligible_contacts: agg.eligible,
      purchase_date_known_contacts: agg.total - unknown,
    },
    customer_segments: segments,
    privacy: {
      contains_personal_data: false,
      minimum_group_size: MIN_GROUP_SIZE,
      note: "Aggregated counts only. Groups under the minimum size are merged or omitted.",
    },
  };
}
