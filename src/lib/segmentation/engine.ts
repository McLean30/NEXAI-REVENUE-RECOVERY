/**
 * Deterministic, industry-agnostic customer segmentation.
 *
 * Groups a client's customers by the purchase values that are ACTUALLY stored
 * on their records (previous service, category or customer type). Nothing is
 * hard-coded for any business: the groups come from the data.
 *
 * Rules (the same input always gives the same output):
 *  - A field may hold several values separated by ";", "|", ",", " + " or a
 *    line break. Each value is compared after normalising: capital letters,
 *    punctuation, extra spaces, "&" vs "and" and simple plurals are ignored.
 *  - A customer belongs to a value group when one of their values equals one
 *    of the group's values. A customer can belong to several groups.
 *  - Customers with two or more different values form a "more than one" group.
 *  - Customers with no value form a "missing information" group, which is
 *    never recommended for a campaign.
 *  - Values shared by fewer than `minGroupSize` customers are combined into one
 *    "less common" group rather than invented into categories.
 *  - Eligibility is reported, never inferred: being in a group says nothing
 *    about whether someone may be emailed.
 *
 * AI may suggest names or campaign ideas elsewhere, but it never decides who
 * is a member: membership comes only from these rules.
 */

export const SEGMENT_BASES = ["service", "category", "customer_type"] as const;
export type SegmentBasis = (typeof SEGMENT_BASES)[number];

export const BASIS_LABELS: Record<SegmentBasis, { field: string; plural: string; singular: string }> = {
  service: { field: "Previous service or product", plural: "services", singular: "service" },
  category: { field: "Purchase category", plural: "categories", singular: "category" },
  customer_type: { field: "Customer type", plural: "customer types", singular: "customer type" },
};

export const BUCKETS = ["eligible", "unverified", "ineligible", "suppressed"] as const;
export type Bucket = (typeof BUCKETS)[number];

export const BUCKET_LABELS: Record<Bucket, string> = {
  eligible: "Verified eligible",
  unverified: "Unverified",
  ineligible: "Ineligible",
  suppressed: "Suppressed",
};

export interface SegmentationContact {
  id: string;
  service: string | null;
  category: string | null;
  customerType: string | null;
  /** YYYY-MM-DD or null. */
  lastPurchaseDate: string | null;
  bucket: Bucket;
}

export type RuleMatch = "values" | "multiple" | "missing";

export interface SegmentRule {
  version: 1;
  basis: SegmentBasis;
  match: RuleMatch;
  /** Normalised keys (match = "values" only). */
  values?: string[];
  /** Optional last-purchase window (YYYY-MM-DD). */
  purchase_from?: string;
  purchase_to?: string;
}

export const MIN_GROUP_SIZE = 3;
const MAX_RULE_VALUES = 200;

/* --------------------------------------------------------------- normalising */

const SPLIT = /\s*(?:[;|,\n\r]|\s\+\s)\s*/;

/** Normalise one value into a comparison key. */
export function normaliseValue(raw: string): string {
  const words = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w));
  return words.join(" ");
}

/** Split a stored field into its distinct values: [{ key, label }]. */
export function splitValues(raw: string | null | undefined): { key: string; label: string }[] {
  if (!raw) return [];
  const out = new Map<string, string>();
  for (const part of raw.split(SPLIT)) {
    const label = part.trim().replace(/\s+/g, " ");
    const key = normaliseValue(label);
    if (key && !out.has(key)) out.set(key, label.slice(0, 200));
  }
  return [...out].map(([key, label]) => ({ key, label }));
}

function fieldOf(c: SegmentationContact, basis: SegmentBasis): string | null {
  return basis === "service" ? c.service : basis === "category" ? c.category : c.customerType;
}

export function valuesOf(c: SegmentationContact, basis: SegmentBasis) {
  return splitValues(fieldOf(c, basis));
}

/* ------------------------------------------------------------------- matching */

function inWindow(date: string | null, rule: SegmentRule): boolean {
  if (!rule.purchase_from && !rule.purchase_to) return true;
  if (!date) return false;
  if (rule.purchase_from && date < rule.purchase_from) return false;
  if (rule.purchase_to && date > rule.purchase_to) return false;
  return true;
}

/** The stored values that put this contact in the segment, or null if it isn't a member. */
export function matchContact(c: SegmentationContact, rule: SegmentRule): string[] | null {
  if (!inWindow(c.lastPurchaseDate, rule)) return null;
  const vals = valuesOf(c, rule.basis);
  if (rule.match === "missing") return vals.length === 0 ? [] : null;
  if (rule.match === "multiple") return vals.length >= 2 ? vals.map((v) => v.label) : null;
  const wanted = new Set(rule.values ?? []);
  const hit = vals.filter((v) => wanted.has(v.key)).map((v) => v.label);
  return hit.length ? hit : null;
}

export interface Member { contactId: string; values: string[] }

export function membersFor(contacts: readonly SegmentationContact[], rule: SegmentRule): Member[] {
  const out: Member[] = [];
  for (const c of contacts) {
    const m = matchContact(c, rule);
    if (m) out.push({ contactId: c.id, values: m.slice(0, 20) });
  }
  return out;
}

/* ------------------------------------------------------------- rule checking */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Strictly validate a rule (from the browser or the database). */
export function parseRule(v: unknown): SegmentRule | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const allowed = new Set(["version", "basis", "match", "values", "purchase_from", "purchase_to"]);
  if (Object.keys(o).some((k) => !allowed.has(k))) return null;
  if (o.version !== 1) return null;
  if (!SEGMENT_BASES.includes(o.basis as SegmentBasis)) return null;
  if (o.match !== "values" && o.match !== "multiple" && o.match !== "missing") return null;
  const rule: SegmentRule = { version: 1, basis: o.basis as SegmentBasis, match: o.match };
  if (o.match === "values") {
    if (!Array.isArray(o.values) || o.values.length === 0 || o.values.length > MAX_RULE_VALUES) return null;
    const keys = o.values.map((x) => (typeof x === "string" ? normaliseValue(x) : ""));
    if (keys.some((k) => !k || k.length > 200)) return null;
    rule.values = [...new Set(keys)].sort();
  } else if (o.values !== undefined) return null;
  for (const k of ["purchase_from", "purchase_to"] as const) {
    if (o[k] === undefined || o[k] === null || o[k] === "") continue;
    if (typeof o[k] !== "string" || !DATE.test(o[k] as string)) return null;
    rule[k] = o[k] as string;
  }
  if (rule.purchase_from && rule.purchase_to && rule.purchase_from > rule.purchase_to) return null;
  return rule;
}

/** Plain-English explanation of a rule, using the original spellings where known. */
export function describeRule(rule: SegmentRule, labels: Record<string, string> = {}): string {
  const field = BASIS_LABELS[rule.basis].field.toLowerCase();
  let text: string;
  if (rule.match === "missing") text = `No ${field} recorded`;
  else if (rule.match === "multiple") text = `Two or more different values recorded in ${field}`;
  else {
    const names = (rule.values ?? []).map((k) => `“${labels[k] ?? k}”`);
    text = names.length === 1 ? `${capitalise(field)} is ${names[0]}` : `${capitalise(field)} is any of ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}`;
  }
  if (rule.purchase_from || rule.purchase_to) text += `, last purchase ${rule.purchase_from ?? "any time"} to ${rule.purchase_to ?? "today"}`;
  return `${text}. Matching ignores capitals, punctuation, “&”/“and” and simple plurals.`;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------------------------------------------ counting */

export interface BucketCounts { total: number; eligible: number; unverified: number; ineligible: number; suppressed: number }

export function countBuckets(contacts: readonly SegmentationContact[]): BucketCounts {
  const r: BucketCounts = { total: contacts.length, eligible: 0, unverified: 0, ineligible: 0, suppressed: 0 };
  for (const c of contacts) r[c.bucket] += 1;
  return r;
}

function monthsBetween(date: string, today: string): number {
  const [y1, m1, d1] = date.split("-").map(Number);
  const [y2, m2, d2] = today.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
}

export interface RecencyProfile { dated: number; unknown: number; recent: number; anniversary: number; lapsed: number; latest: string | null }

/** recent: < 6 months; anniversary: 11–13 months; lapsed: 12+ months. */
export function recencyProfile(contacts: readonly SegmentationContact[], today: string): RecencyProfile {
  const p: RecencyProfile = { dated: 0, unknown: 0, recent: 0, anniversary: 0, lapsed: 0, latest: null };
  for (const c of contacts) {
    if (!c.lastPurchaseDate) { p.unknown += 1; continue; }
    p.dated += 1;
    if (!p.latest || c.lastPurchaseDate > p.latest) p.latest = c.lastPurchaseDate;
    const m = monthsBetween(c.lastPurchaseDate, today);
    if (m < 6) p.recent += 1;
    if (m >= 11 && m < 13) p.anniversary += 1;
    if (m >= 12) p.lapsed += 1;
  }
  return p;
}

/* --------------------------------------------------------------- opportunity */

export const OPPORTUNITIES = {
  data_cleanup: { label: "Complete the missing information first", campaign: false },
  loyalty: { label: "Account review for customers who bought more than one thing", campaign: true },
  follow_up: { label: "Follow-up or complementary offer for recent customers", campaign: true },
  anniversary: { label: "Annual review or renewal reminder", campaign: true },
  reactivation: { label: "Win back customers who haven't bought for over a year", campaign: true },
  check_in: { label: "General check-in with past customers", campaign: true },
} as const;
export type OpportunityKey = keyof typeof OPPORTUNITIES;

/** Deterministic recommendation from the group's own recency profile. */
export function recommendOpportunity(match: RuleMatch, p: RecencyProfile): { key: OpportunityKey; reason: string } {
  if (match === "missing") return { key: "data_cleanup", reason: "These records don't say what was bought, so any campaign copy would be guesswork." };
  if (match === "multiple") return { key: "loyalty", reason: "Each of these customers has bought more than one service or product." };
  if (p.dated === 0) return { key: "check_in", reason: "No purchase dates are recorded, so timing can't be judged." };
  const share = (n: number) => n / p.dated;
  if (share(p.recent) >= 0.5) return { key: "follow_up", reason: `${pct(share(p.recent))} of dated purchases were in the last 6 months.` };
  if (share(p.anniversary) >= 0.3) return { key: "anniversary", reason: `${pct(share(p.anniversary))} of dated purchases were 11–13 months ago.` };
  if (share(p.lapsed) >= 0.5) return { key: "reactivation", reason: `${pct(share(p.lapsed))} of dated purchases were more than a year ago.` };
  return { key: "check_in", reason: "Purchase dates are spread out, with no dominant timing." };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/* --------------------------------------------------------------- suggestions */

export interface SegmentSuggestion {
  /** Stable key, e.g. "service:values:professional website". */
  key: string;
  name: string;
  rule: SegmentRule;
  explanation: string;
  memberIds: string[];
  members: Member[];
  counts: BucketCounts;
  latestPurchase: string | null;
  unknownDates: number;
  opportunity: { key: OpportunityKey; label: string; reason: string; campaign: boolean };
  /** Values combined into a "less common" group. */
  smallGroup: boolean;
}

export interface SegmentationResult {
  basis: SegmentBasis;
  total: number;
  coverage: Record<SegmentBasis, number>;
  distinctValues: number;
  suggestions: SegmentSuggestion[];
  overlaps: { a: string; b: string; count: number; eligible: number }[];
  /** Original spelling for every normalised key (most common spelling wins). */
  labels: Record<string, string>;
  limitations: string[];
  /** How the group totals relate to the number of unique customers. */
  reconciliation: Reconciliation;
}

export interface Reconciliation {
  /** Distinct customers in the database. */
  unique: number;
  singleValue: number;
  multiValue: number;
  missing: number;
  /** Customers in exactly one suggested group / in two or more / in none. */
  groupedOnce: number;
  groupedMoreThanOnce: number;
  ungrouped: number;
  /** Sum of all suggested group sizes, and how much of it is double counting. */
  sumOfGroups: number;
  extraCounts: number;
  /** Which groups the multi-group customers fall into (most common first). */
  combinations: { keys: string[]; names: string[]; count: number }[];
}

/** Explains why group sizes can add up to more than the number of customers. */
export function reconcile(contacts: readonly SegmentationContact[], basis: SegmentBasis, suggestions: readonly Pick<SegmentSuggestion, "key" | "name" | "memberIds">[]): Reconciliation {
  const ids = [...new Set(contacts.map((c) => c.id))];
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const groupsOf = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const s of suggestions) for (const id of new Set(s.memberIds)) groupsOf.get(id)?.push(s.key);
  let single = 0, multi = 0, missing = 0, once = 0, more = 0, none = 0;
  const combos = new Map<string, number>();
  for (const id of ids) {
    const n = valuesOf(byId.get(id)!, basis).length;
    if (n === 0) missing += 1; else if (n === 1) single += 1; else multi += 1;
    const g = groupsOf.get(id)!;
    if (g.length === 0) none += 1;
    else if (g.length === 1) once += 1;
    else { more += 1; const k = [...g].sort().join("\u0000"); combos.set(k, (combos.get(k) ?? 0) + 1); }
  }
  const names = new Map(suggestions.map((s) => [s.key, s.name]));
  const sumOfGroups = suggestions.reduce((t, s) => t + new Set(s.memberIds).size, 0);
  return {
    unique: ids.length, singleValue: single, multiValue: multi, missing,
    groupedOnce: once, groupedMoreThanOnce: more, ungrouped: none,
    sumOfGroups, extraCounts: sumOfGroups - (ids.length - none),
    combinations: [...combos].map(([k, count]) => { const keys = k.split("\u0000"); return { keys, names: keys.map((x) => names.get(x) ?? x), count }; })
      .sort((a, b) => b.count - a.count || a.names.join().localeCompare(b.names.join())),
  };
}

/** The best field to group by: the one recorded for the most customers (ties: service, category, type). */
export function chooseBasis(coverage: Record<SegmentBasis, number>): SegmentBasis {
  return SEGMENT_BASES.reduce((best, b) => (coverage[b] > coverage[best] ? b : best), "service" as SegmentBasis);
}

export function labelMap(contacts: readonly SegmentationContact[], basis: SegmentBasis): Record<string, string> {
  const spellings = new Map<string, Map<string, number>>();
  for (const c of contacts) for (const v of valuesOf(c, basis)) {
    const m = spellings.get(v.key) ?? new Map<string, number>();
    m.set(v.label, (m.get(v.label) ?? 0) + 1);
    spellings.set(v.key, m);
  }
  const out: Record<string, string> = {};
  for (const [key, m] of spellings) {
    out[key] = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  }
  return out;
}

export function suggestSegments(
  contacts: readonly SegmentationContact[],
  opts: { basis?: SegmentBasis; today: string; minGroupSize?: number },
): SegmentationResult {
  const min = opts.minGroupSize ?? MIN_GROUP_SIZE;
  const coverage = { service: 0, category: 0, customer_type: 0 } as Record<SegmentBasis, number>;
  for (const c of contacts) for (const b of SEGMENT_BASES) if (valuesOf(c, b).length) coverage[b] += 1;
  const basis = opts.basis ?? chooseBasis(coverage);
  const labels = labelMap(contacts, basis);
  const byId = new Map(contacts.map((c) => [c.id, c]));

  const groups = new Map<string, string[]>(); // key -> contact ids
  let multi = 0;
  for (const c of contacts) {
    const vals = valuesOf(c, basis);
    if (vals.length >= 2) multi += 1;
    for (const v of vals) groups.set(v.key, [...(groups.get(v.key) ?? []), c.id]);
  }
  const keys = [...groups.keys()].sort((a, b) => groups.get(b)!.length - groups.get(a)!.length || (labels[a] ?? a).localeCompare(labels[b] ?? b));
  const big = keys.filter((k) => groups.get(k)!.length >= min);
  const small = keys.filter((k) => groups.get(k)!.length < min);
  const word = BASIS_LABELS[basis];

  const suggestions: SegmentSuggestion[] = [];
  const add = (key: string, name: string, rule: SegmentRule, smallGroup = false) => {
    const members = membersFor(contacts, rule);
    if (members.length === 0) return;
    const list = members.map((m) => byId.get(m.contactId)!);
    const profile = recencyProfile(list, opts.today);
    const opp = recommendOpportunity(rule.match, profile);
    suggestions.push({
      key, name: name.slice(0, 80), rule, explanation: describeRule(rule, labels), memberIds: members.map((m) => m.contactId), members,
      counts: countBuckets(list), latestPurchase: profile.latest, unknownDates: profile.unknown,
      opportunity: { key: opp.key, label: OPPORTUNITIES[opp.key].label, reason: opp.reason, campaign: OPPORTUNITIES[opp.key].campaign },
      smallGroup,
    });
  };
  for (const k of big) add(`${basis}:values:${k}`, `${labels[k] ?? k} customers`, { version: 1, basis, match: "values", values: [k] });
  if (small.length) add(`${basis}:values:other`, `Less common ${word.plural}`, { version: 1, basis, match: "values", values: [...small].sort() }, true);
  if (multi > 0) add(`${basis}:multiple`, `Customers with more than one ${word.singular}`, { version: 1, basis, match: "multiple" });
  add(`${basis}:missing`, `${capitalise(word.singular)} information missing`, { version: 1, basis, match: "missing" });

  // Overlaps between suggested groups (customers who would be targeted twice).
  const overlaps: SegmentationResult["overlaps"] = [];
  for (let i = 0; i < suggestions.length; i++) {
    const a = new Set(suggestions[i].memberIds);
    for (let j = i + 1; j < suggestions.length; j++) {
      const shared = suggestions[j].memberIds.filter((id) => a.has(id));
      if (shared.length) overlaps.push({
        a: suggestions[i].key, b: suggestions[j].key, count: shared.length,
        eligible: shared.filter((id) => byId.get(id)!.bucket === "eligible").length,
      });
    }
  }

  return {
    basis, total: contacts.length, coverage, distinctValues: keys.length, suggestions, overlaps, labels,
    limitations: limitationsFor(contacts, basis, coverage, keys.length, multi, min, big.length),
    reconciliation: reconcile(contacts, basis, suggestions),
  };
}

function limitationsFor(
  contacts: readonly SegmentationContact[], basis: SegmentBasis, coverage: Record<SegmentBasis, number>,
  distinct: number, multi: number, min: number, bigGroups: number,
): string[] {
  const out: string[] = [];
  const total = contacts.length;
  if (total === 0) return ["This client has no customer records yet, so no groups can be suggested."];
  const word = BASIS_LABELS[basis];
  const missing = total - coverage[basis];
  if (coverage[basis] === 0) out.push(`No customer has a ${word.field.toLowerCase()} recorded, so groups can't be formed from it. Add this information to the import.`);
  else if (missing > 0) out.push(`${missing} of ${total} customers (${pct(missing / total)}) have no ${word.field.toLowerCase()}; they are kept in a separate group and are never guessed.`);
  for (const b of SEGMENT_BASES) if (b !== basis && coverage[b] === 0) out.push(`${BASIS_LABELS[b].field} is empty for every customer, so it can't be used for grouping.`);
  if (distinct === 1) out.push(`Every recorded ${word.singular} is the same, so there is only one meaningful group.`);
  if (coverage[basis] > 0 && multi === 0) out.push(`Every customer has a single ${word.singular} recorded, so no "more than one ${word.singular}" group can be formed.`);
  if (distinct > 0 && bigGroups === 0) out.push(`No ${word.singular} is shared by ${min} or more customers, so the values are shown as one combined group.`);
  const undated = contacts.filter((c) => !c.lastPurchaseDate).length;
  if (undated > 0) out.push(`${undated} customers (${pct(undated / total)}) have no purchase date, so timing-based recommendations ignore them.`);
  const eligible = contacts.filter((c) => c.bucket === "eligible").length;
  if (eligible === 0) out.push("No customer is verified eligible for marketing yet. Groups can be planned and drafted, but no one can be included in a send until eligibility is reviewed.");
  return out;
}

/* ------------------------------------------------------- strategy for NRR 02 */

/**
 * A plain campaign strategy for one segment, sent to NRR 02 as
 * campaign_strategy. No customer counts, names, dates or contact details.
 */
export function strategyForSegment(input: { name: string; ruleText: string; opportunity: OpportunityKey; goal?: string }): string {
  const approach: Record<OpportunityKey, string> = {
    data_cleanup: "Do not market to this group until the missing purchase information is added.",
    loyalty: "Thank them for working with the business on more than one project and offer a short account review to see what would help next.",
    follow_up: "Check the recent work is going well and mention one closely related service that builds on it.",
    anniversary: "Remind them it has been about a year and offer a simple annual review or renewal.",
    reactivation: "Reconnect warmly after a long gap, mention what has improved since, and invite a no-pressure conversation.",
    check_in: "Send a friendly check-in that is relevant to what they bought and invite a reply if anything is needed.",
  };
  const goal = input.goal?.trim() ? ` Business goal: ${input.goal.trim()}` : "";
  return `Audience: ${input.name} (${input.ruleText.replace(/ Matching ignores.*$/, "")}). Approach: ${approach[input.opportunity]} Write only about what this group bought; don't mention other services as if they had bought them.${goal}`.slice(0, 3000);
}

/* ------------------------------------------- linking NRR 01's recommendation */

/**
 * Match NRR 01's free-text recommended segment to one of the client's real
 * segments. Deterministic: an exact or contained name/value wins, otherwise
 * the segment whose name or values share the most words (at least half of
 * that name's words). Returns null rather than guessing.
 */
export function matchRecommendation<T extends { id: string; name: string; valueLabels?: string[] }>(segments: readonly T[], text: string): T | null {
  const t = normaliseValue(text);
  if (!t) return null;
  const names = (s: T) => [s.name, ...(s.valueLabels ?? [])].map(normaliseValue).filter(Boolean);
  const exact = segments.find((s) => names(s).some((n) => n === t));
  if (exact) return exact;
  const contained = segments
    .map((s) => ({ s, len: Math.max(0, ...names(s).filter((n) => ` ${t} `.includes(` ${n} `)).map((n) => n.length)) }))
    .filter((x) => x.len > 0)
    .sort((a, b) => b.len - a.len);
  if (contained.length) return contained[0].s;
  const words = new Set(t.split(" ").filter((w) => w.length > 2 && !STOP_WORDS.has(w)));
  let best: { s: T; score: number } | null = null;
  for (const s of segments) {
    for (const n of names(s)) {
      const ws = n.split(" ").filter((w) => w.length > 2 && !STOP_WORDS.has(w));
      if (!ws.length) continue;
      const hit = ws.filter((w) => words.has(w)).length;
      const score = hit / ws.length;
      if (hit > 0 && score >= 0.5 && (!best || score > best.score)) best = { s, score };
    }
  }
  return best?.s ?? null;
}

const STOP_WORDS = new Set(["customer", "client", "the", "and", "with", "who", "for", "past", "previou", "recent", "lapsed", "dormant", "inactive", "segment"]);
