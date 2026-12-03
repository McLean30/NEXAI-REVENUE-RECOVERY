/**
 * Presentation model for an NRR 01 analysis.
 *
 * It keeps two kinds of information apart:
 *  - DATABASE FACTS: counts calculated from the client's stored records
 *    (aggregates only). They are shown as verified.
 *  - AI RECOMMENDATIONS: the text NRR 01 returned. It is shortened for
 *    display, never rewritten, and always labelled as AI.
 *
 * Nothing here invents a number. A segment count is shown only when the AI's
 * recommended segment matches exactly one database segment; otherwise the
 * page says so (or lists the possible matches with their real counts).
 * The NRR 01 webhook contract is unchanged: this only reads its output.
 */

import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";

export interface SegmentFact {
  name: string;
  category: string;
  /** e.g. "6-12 months"; null when the segment isn't split by recency. */
  period: string | null;
  customers: number;
  /** Verified eligible (groups under the minimum size are reported as 0). */
  eligible: number;
}

export interface AnalysisFacts {
  totalContacts: number;
  /** Verified eligible and not suppressed. */
  eligibleContacts: number;
  /** Contacts with a known last purchase date, when recorded with the analysis. */
  purchaseDateKnown: number | null;
  segments: SegmentFact[];
  /** "analysis": the figures sent with this analysis; "current": today's figures (older analyses didn't store them). */
  segmentsAsOf: "analysis" | "current";
  approvedOffer: string | null;
}

export type SegmentMatch =
  | { kind: "one"; segment: SegmentFact }
  | { kind: "several"; segments: SegmentFact[] }
  | { kind: "none" };

export interface Notice {
  source: "database" | "ai";
  tone: "risk" | "info";
  text: string;
}

export interface NextAction {
  kind: "review_eligibility" | "import" | "create_draft";
  title: string;
  detail: string;
}

export interface AnalysisView {
  segment: string;
  match: SegmentMatch;
  /** Short AI summary: the opening of the AI's own reasoning. */
  summary: string;
  why: string[];
  strategy: string[];
  /** The largest database segments by verified-eligible customers, then size (facts). */
  opportunities: SegmentFact[];
  notices: Notice[];
  next: NextAction;
  /** True when the reasoning or strategy had more than is shown in the short lists. */
  hasMore: boolean;
}

const PERIOD_WORDS: Record<string, string[]> = {
  "0-6 months": ["recent", "0-6 month", "last 6 months", "past 6 months", "within 6 months"],
  "6-12 months": ["lapsing", "6-12 month", "6 to 12 months", "6–12 month"],
  "12-24 months": ["dormant", "12-24 month", "1-2 year", "12 to 24 months", "12–24 month"],
  "24+ months": ["long-dormant", "long dormant", "24+ month", "over 2 years", "more than 2 years", "2+ years"],
  unknown: ["unknown-recency", "unknown recency", "no purchase date"],
};

const norm = (s: string) => s.toLowerCase().replace(/[‐-–—]/g, "-").replace(/[^a-z0-9+\- ]+/g, " ").replace(/\s+/g, " ").trim();

/** Match the AI's segment text to database segments. Conservative: a count is only attributed to an unambiguous match. */
export function matchSegment(recommended: string, segments: SegmentFact[]): SegmentMatch {
  const text = norm(recommended);
  if (!text || segments.length === 0) return { kind: "none" };
  const equal = segments.filter((s) => norm(s.name) === text);
  if (equal.length === 1) return { kind: "one", segment: equal[0] };
  // Names contained in the text; a name that is part of a longer matching name ("dormant…" in "long-dormant…") gives way to it.
  const contained = segments.filter((s) => norm(s.name).length > 3 && text.replace(/-/g, " ").includes(norm(s.name).replace(/-/g, " ")));
  const specific = contained.filter((s) => !contained.some((o) => o !== s && norm(o.name).replace(/-/g, " ").includes(norm(s.name).replace(/-/g, " "))));
  if (specific.length === 1) return { kind: "one", segment: specific[0] };
  const periodHit = (s: SegmentFact) => {
    if (!s.period) return true;
    const words = PERIOD_WORDS[s.period] ?? [s.period];
    // "long-dormant" contains "dormant": don't let the shorter word match the longer period's text.
    if (s.period === "12-24 months" && /long[- ]dormant/.test(text)) return false;
    return words.some((w) => text.includes(norm(w)));
  };
  const candidates = segments.filter((s) => {
    const cat = norm(s.category);
    return cat.length > 1 && cat !== "other" && cat !== "uncategorised" && text.includes(cat) && periodHit(s);
  });
  if (candidates.length === 1) return { kind: "one", segment: candidates[0] };
  if (candidates.length > 1) return { kind: "several", segments: candidates.slice(0, 6) };
  return { kind: "none" };
}

/** Split AI prose into short points without changing the words. */
export function toPoints(text: string, max = 4): { points: string[]; more: boolean } {
  const clean = text.replace(/\r/g, "").trim();
  if (!clean) return { points: [], more: false };
  const lines = clean.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean);
  const parts = lines.length > 1 ? lines : clean.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).map((s) => s.trim()).filter(Boolean);
  return { points: parts.slice(0, max), more: parts.length > max };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

export function buildAnalysisView(a: Nrr01Analysis, facts: AnalysisFacts): AnalysisView {
  const match = matchSegment(a.recommended_segment, facts.segments);
  const reasoning = toPoints(a.reasoning, 4);
  const strategy = toPoints(a.campaign_strategy, 4);
  const summary = toPoints(a.reasoning, 2).points.join(" ");

  const opportunities = [...facts.segments]
    .filter((s) => s.customers > 0)
    .sort((x, y) => y.eligible - x.eligible || y.customers - x.customers)
    .slice(0, 3);

  const notices: Notice[] = [];
  if (facts.totalContacts === 0) {
    notices.push({ source: "database", tone: "risk", text: "This client has no contacts yet, so there is nobody to contact." });
  } else if (facts.eligibleContacts === 0) {
    notices.push({ source: "database", tone: "risk", text: `None of the ${plural(facts.totalContacts, "contact")} are verified eligible for marketing, so no campaign can be sent to anyone yet.` });
  } else {
    notices.push({ source: "database", tone: "info", text: `Only the ${plural(facts.eligibleContacts, "verified-eligible contact")} (not suppressed) may ever receive this campaign, and only after human review.` });
  }
  if (match.kind === "one" && match.segment.eligible === 0 && match.segment.customers > 0) {
    notices.push({ source: "database", tone: "risk", text: `The recommended segment has no verified-eligible customers (or fewer than the minimum group size of 5).` });
  }
  if (match.kind === "none" && facts.segments.length > 0) {
    notices.push({ source: "database", tone: "info", text: "The AI's segment doesn't match one of the database segments exactly, so no count is shown for it. Check the segment before creating a campaign." });
  }
  if (facts.purchaseDateKnown !== null && facts.totalContacts > 0 && facts.purchaseDateKnown < facts.totalContacts) {
    const missing = facts.totalContacts - facts.purchaseDateKnown;
    notices.push({ source: "database", tone: "info", text: `${plural(missing, "contact has", "contacts have")} no last purchase date, so recency-based segments leave them out.` });
  }
  if (!facts.approvedOffer) {
    notices.push({ source: "database", tone: "info", text: "No approved offer was given, so campaign copy must not mention discounts, prices or promotions." });
  }
  for (const w of a.warnings) if (w.trim()) notices.push({ source: "ai", tone: "risk", text: w.trim() });

  const next: NextAction =
    facts.totalContacts === 0
      ? { kind: "import", title: "Import a customer list", detail: "Upload the client's customer database before planning a campaign." }
      : facts.eligibleContacts === 0
        ? {
            kind: "review_eligibility",
            title: "Review marketing eligibility",
            detail: "Record evidence for the customers you can lawfully contact. You can still create a draft now, but nothing can be sent until contacts are verified.",
          }
        : { kind: "create_draft", title: "Create a campaign draft", detail: "Turn this analysis into editable campaign copy in Campaign Studio. Nothing is sent." };

  return {
    segment: a.recommended_segment,
    match,
    summary,
    why: reasoning.points,
    strategy: strategy.points,
    opportunities,
    notices,
    next,
    hasMore: reasoning.more || strategy.more,
  };
}

/** Segment facts from the live aggregate payload (customer_segments of buildCustomerAnalysisPayload). */
export function segmentFactsFromPayload(segments: unknown): SegmentFact[] {
  if (!Array.isArray(segments)) return [];
  const out: SegmentFact[] = [];
  for (const s of segments.slice(0, 60)) {
    if (!s || typeof s !== "object") continue;
    const o = s as Record<string, unknown>;
    const name = typeof o.segment_name === "string" ? o.segment_name : null;
    const customers = Number(o.customer_count);
    if (!name || !Number.isFinite(customers)) continue;
    const eligible = Number(o.marketing_eligible_count ?? o.verified_eligible_count ?? 0);
    out.push({
      name: name.slice(0, 200),
      category: typeof o.previous_service_category === "string" ? o.previous_service_category.slice(0, 120) : "",
      period: typeof o.last_purchase_period === "string" ? o.last_purchase_period : null,
      customers: Math.max(0, Math.trunc(customers)),
      eligible: Number.isFinite(eligible) ? Math.max(0, Math.trunc(eligible)) : 0,
    });
  }
  return out;
}
