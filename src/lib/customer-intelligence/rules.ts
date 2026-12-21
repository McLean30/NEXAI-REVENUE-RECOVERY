/*
 * Dynamic segment rules: nested AND/OR groups of conditions over per-customer
 * facts. Mirrors nrr_private.segment_fields / validate_segment_rule; the
 * database validates again and evaluates. Unknown values never match a
 * comparison, only "is unknown" — missing history is not inactivity.
 */

export type FieldType = "number" | "array" | "boolean" | "text";
export type Comparison = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "not_contains" | "starts_with" | "in" | "is_null" | "not_null";

export interface Condition { field: string; cmp: Comparison; value?: string | number | boolean | (string | number)[] }
export interface Group { op: "and" | "or"; rules: Rule[] }
export type Rule = Condition | Group;

export const isGroup = (r: Rule): r is Group => (r as Group).op === "and" || (r as Group).op === "or";

export interface FieldDef { key: string; label: string; type: FieldType; unit?: "months" | "days" | "pence"; hint?: string; options?: string[] }

export const SEGMENT_FIELDS: FieldDef[] = [
  { key: "dormancy_months", label: "Months since last activity", type: "number", unit: "months" },
  { key: "last_service_months", label: "Months since last service", type: "number", unit: "months" },
  { key: "next_service_days", label: "Days until next service due", type: "number", unit: "days", hint: "Negative means overdue" },
  { key: "value_pence", label: "Historical value", type: "number", unit: "pence" },
  { key: "confirmed_revenue_pence", label: "Confirmed recovered revenue", type: "number", unit: "pence" },
  { key: "high_value", label: "High-value customer", type: "boolean" },
  { key: "completed_jobs", label: "Completed jobs", type: "number" },
  { key: "purchased_services", label: "Services purchased", type: "array" },
  { key: "categories", label: "Service category", type: "array" },
  { key: "quotation_statuses", label: "Quotation status", type: "array", options: ["outstanding", "accepted", "declined", "expired"] },
  { key: "quotation_value_pence", label: "Outstanding quotation value", type: "number", unit: "pence" },
  { key: "campaigns_received", label: "Email campaigns received", type: "number" },
  { key: "replied", label: "Has replied", type: "boolean" },
  { key: "interested", label: "Showed interest", type: "boolean" },
  { key: "last_reply_days", label: "Days since last reply", type: "number", unit: "days" },
  { key: "postcode_outward", label: "Postcode area (e.g. G12)", type: "text" },
  { key: "postcode", label: "Postcode", type: "text" },
  { key: "has_upcoming_booking", label: "Has an upcoming booking", type: "boolean" },
  { key: "opportunity_types", label: "Opportunity type", type: "array" },
  { key: "opportunity_score", label: "Highest opportunity priority", type: "number" },
  { key: "cross_sell_suitable", label: "Suitable for cross-selling", type: "boolean" },
  { key: "email_eligible", label: "Email allowed now", type: "boolean" },
  { key: "sms_eligible", label: "Text allowed now", type: "boolean" },
  { key: "contact_blocked", label: "Contact blocked", type: "boolean" },
  { key: "tags", label: "Tags", type: "array" },
  { key: "name_present", label: "Has a name", type: "boolean" },
];

export const FIELD_BY_KEY: Record<string, FieldDef> = Object.fromEntries(SEGMENT_FIELDS.map((f) => [f.key, f]));

export const COMPARISONS_FOR: Record<FieldType, { value: Comparison; label: string }[]> = {
  number: [
    { value: "gte", label: "is at least" }, { value: "lte", label: "is at most" }, { value: "gt", label: "is more than" }, { value: "lt", label: "is less than" },
    { value: "eq", label: "equals" }, { value: "neq", label: "is not" }, { value: "is_null", label: "is unknown" }, { value: "not_null", label: "is known" },
  ],
  array: [
    { value: "contains", label: "includes" }, { value: "not_contains", label: "does not include" }, { value: "in", label: "includes any of" },
    { value: "is_null", label: "is empty or unknown" }, { value: "not_null", label: "has any" },
  ],
  boolean: [{ value: "eq", label: "is" }, { value: "neq", label: "is not" }],
  text: [
    { value: "eq", label: "is" }, { value: "neq", label: "is not" }, { value: "starts_with", label: "starts with" }, { value: "contains", label: "contains" },
    { value: "in", label: "is any of" }, { value: "is_null", label: "is unknown" }, { value: "not_null", label: "is known" },
  ],
};

export const MAX_DEPTH = 4;
export const MAX_CONDITIONS = 50;

/** Returns an error message, or null when the rule is valid. */
export function validateRule(rule: Rule, depth = 0): string | null {
  let count = 0;
  const walk = (r: Rule, d: number): string | null => {
    if (d > MAX_DEPTH) return `Rules can be nested at most ${MAX_DEPTH} levels deep.`;
    if (isGroup(r)) {
      for (const child of r.rules) { const e = walk(child, d + 1); if (e) return e; }
      return null;
    }
    count += 1;
    const f = FIELD_BY_KEY[r.field];
    if (!f) return `Unknown field: ${r.field}`;
    if (!COMPARISONS_FOR[f.type].some((c) => c.value === r.cmp)) return `"${f.label}" can't be compared that way.`;
    if (r.cmp === "is_null" || r.cmp === "not_null") return null;
    if (["gt", "gte", "lt", "lte"].includes(r.cmp) && typeof r.value !== "number") return `Enter a number for "${f.label}".`;
    if (r.cmp === "in" && (!Array.isArray(r.value) || r.value.length === 0)) return `Give at least one value for "${f.label}".`;
    if (r.cmp !== "in" && (r.value === undefined || r.value === "")) return `Enter a value for "${f.label}".`;
    return null;
  };
  const err = walk(rule, depth);
  if (err) return err;
  if (count > MAX_CONDITIONS) return `Use at most ${MAX_CONDITIONS} conditions.`;
  return null;
}

function formatValue(f: FieldDef, v: Condition["value"]): string {
  if (Array.isArray(v)) return v.map((x) => formatValue(f, x)).join(", ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number" && f.unit === "pence") return `£${(v / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`;
  if (typeof v === "number" && f.unit) return `${v.toLocaleString("en-GB")} ${f.unit}`;
  return String(v ?? "");
}

/** Plain-English description of a rule. */
export function describeRule(rule: Rule): string {
  if (isGroup(rule)) {
    if (rule.rules.length === 0) return rule.op === "and" ? "everyone" : "no one";
    const parts = rule.rules.map((r) => (isGroup(r) && r.rules.length > 1 ? `(${describeRule(r)})` : describeRule(r)));
    return parts.join(rule.op === "and" ? " and " : " or ");
  }
  const f = FIELD_BY_KEY[rule.field];
  if (!f) return rule.field;
  const cmp = COMPARISONS_FOR[f.type].find((c) => c.value === rule.cmp)?.label ?? rule.cmp;
  if (rule.cmp === "is_null" || rule.cmp === "not_null") return `${f.label} ${cmp}`;
  return `${f.label} ${cmp} ${formatValue(f, rule.value)}`;
}

export const STARTER_RULES: { name: string; description: string; rule: Group }[] = [
  {
    name: "High-value, dormant 12+ months",
    description: "Valuable past customers with no activity for a year or more.",
    rule: { op: "and", rules: [{ field: "dormancy_months", cmp: "gte", value: 12 }, { field: "high_value", cmp: "eq", value: true }] },
  },
  {
    name: "Service due in the next 30 days",
    description: "Customers whose recorded next service date is within 30 days.",
    rule: { op: "and", rules: [{ field: "next_service_days", cmp: "lte", value: 30 }, { field: "next_service_days", cmp: "gte", value: 0 }] },
  },
  {
    name: "Emailable, no reply yet",
    description: "Email allowed now and never replied.",
    rule: { op: "and", rules: [{ field: "email_eligible", cmp: "eq", value: true }, { field: "replied", cmp: "eq", value: false }] },
  },
];
