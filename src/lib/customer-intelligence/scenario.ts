import { pctOfBps } from "@/lib/revenue/money";

/*
 * Revenue potential calculator. Mirrors nrr_private.calc_scenario exactly so
 * figures can be edited live; the database recalculates on save.
 *
 *   responses   = floor(eligible × response rate)
 *   qualified   = floor(responses × qualification rate)
 *   paying jobs = floor(qualified × conversion rate)
 *   gross       = paying jobs × average job value
 *   refunds     = gross × refund rate (rounded half up to the penny)
 *   net         = gross − refunds
 *   commission  = net × commission rate (half up)
 *   costs total = commission + running costs + campaign costs
 *   client revenue after fees = net − costs total
 *   return multiple = net ÷ costs total (2 dp; none when costs total is 0)
 *
 * People are rounded DOWN at each step so a projection never overstates.
 * Rates are basis points (100 = 1%). Amounts are integer pence.
 * Projections are illustrative: never revenue, never posted to a ledger.
 */

export interface ScenarioInputs {
  database_size?: number | null;
  eligible_audience: number | null;
  response_rate_bps: number | null;
  qualification_rate_bps: number | null;
  conversion_rate_bps: number | null;
  average_job_value_pence: number | null;
  refund_rate_bps?: number | null;
  commission_bps?: number | null;
  running_costs_pence?: number | null;
  campaign_costs_pence?: number | null;
}

export type ScenarioResult =
  | { ok: false; missing: string[]; invalid: string[]; illustrative: true }
  | {
      ok: true;
      illustrative: true;
      database_size: number | null;
      eligible_audience: number;
      responses: number;
      qualified_leads: number;
      paying_jobs: number;
      gross_revenue_pence: number;
      refunds_pence: number;
      net_revenue_pence: number;
      commission_pence: number;
      running_costs_pence: number;
      campaign_costs_pence: number;
      costs_total_pence: number;
      client_revenue_after_fees_pence: number;
      return_multiple: number | null;
      roi_percent: number | null;
    };

const REQUIRED = ["eligible_audience", "response_rate_bps", "qualification_rate_bps", "conversion_rate_bps", "average_job_value_pence"] as const;
const NUMERIC = ["database_size", "eligible_audience", "response_rate_bps", "qualification_rate_bps", "conversion_rate_bps", "refund_rate_bps",
  "commission_bps", "average_job_value_pence", "running_costs_pence", "campaign_costs_pence"] as const;
const RATES = ["response_rate_bps", "qualification_rate_bps", "conversion_rate_bps", "refund_rate_bps", "commission_bps"] as const;

const present = (v: unknown) => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "");

export function calcScenario(p: ScenarioInputs): ScenarioResult {
  const rec = p as unknown as Record<string, unknown>;
  const missing = REQUIRED.filter((k) => !present(rec[k]));
  const invalid: string[] = NUMERIC.filter((k) => present(rec[k]) && (typeof rec[k] !== "number" || !Number.isInteger(rec[k]) || (rec[k] as number) < 0));
  if (invalid.length === 0) {
    for (const k of RATES) if (present(rec[k]) && (rec[k] as number) > 10000) invalid.push(k);
    if (present(p.database_size) && present(p.eligible_audience) && (p.eligible_audience as number) > (p.database_size as number)) invalid.push("eligible_audience");
  }
  if (missing.length > 0 || invalid.length > 0) return { ok: false, missing: [...missing], invalid, illustrative: true };
  const elig = p.eligible_audience as number;
  const responses = Math.floor((elig * (p.response_rate_bps as number)) / 10000);
  const qualified = Math.floor((responses * (p.qualification_rate_bps as number)) / 10000);
  const jobs = Math.floor((qualified * (p.conversion_rate_bps as number)) / 10000);
  const gross = jobs * (p.average_job_value_pence as number);
  const refunds = pctOfBps(gross, p.refund_rate_bps ?? 0);
  const net = gross - refunds;
  const commission = pctOfBps(net, p.commission_bps ?? 0);
  const running = p.running_costs_pence ?? 0;
  const campaign = p.campaign_costs_pence ?? 0;
  const costs = commission + running + campaign;
  return {
    ok: true, illustrative: true, database_size: p.database_size ?? null, eligible_audience: elig, responses, qualified_leads: qualified, paying_jobs: jobs,
    gross_revenue_pence: gross, refunds_pence: refunds, net_revenue_pence: net, commission_pence: commission, running_costs_pence: running,
    campaign_costs_pence: campaign, costs_total_pence: costs, client_revenue_after_fees_pence: net - costs,
    return_multiple: costs === 0 ? null : Math.round((net / costs) * 100) / 100,
    roi_percent: costs === 0 ? null : Math.round((1000 * (net - costs)) / costs) / 10,
  };
}

/**
 * Starting points for the three scenarios. ILLUSTRATIVE ONLY: these are not
 * benchmarks or industry figures. Every rate must be reviewed for the client.
 */
export const ILLUSTRATIVE_PRESETS: Record<"conservative" | "moderate" | "optimistic", Pick<ScenarioInputs, "response_rate_bps" | "qualification_rate_bps" | "conversion_rate_bps" | "refund_rate_bps">> = {
  conservative: { response_rate_bps: 200, qualification_rate_bps: 3000, conversion_rate_bps: 2000, refund_rate_bps: 200 },
  moderate: { response_rate_bps: 400, qualification_rate_bps: 4000, conversion_rate_bps: 3000, refund_rate_bps: 100 },
  optimistic: { response_rate_bps: 700, qualification_rate_bps: 5000, conversion_rate_bps: 4000, refund_rate_bps: 100 },
};

export const SCENARIO_FIELD_LABELS: Record<string, string> = {
  database_size: "Database size", eligible_audience: "Eligible audience", response_rate_bps: "Response rate", qualification_rate_bps: "Qualification rate",
  conversion_rate_bps: "Conversion rate", average_job_value_pence: "Average job value", refund_rate_bps: "Refund rate", commission_bps: "Commission rate",
  running_costs_pence: "Running costs", campaign_costs_pence: "Campaign costs",
};
