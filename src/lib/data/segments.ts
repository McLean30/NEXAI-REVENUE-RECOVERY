import "server-only";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  BUCKETS, describeRule, labelMap, OPPORTUNITIES, parseRule, suggestSegments, type Bucket, type OpportunityKey, type SegmentBasis,
  type SegmentationContact, type SegmentationResult, type SegmentRule, valuesOf,
} from "@/lib/segmentation/engine";
import { isUuid } from "./supabase-clients";

/*
 * Server-side reads for Phase 6 segments. Every read runs as the signed-in
 * user, so Row Level Security decides what is returned. Customer details
 * never leave the server except on the member list a staff member opens.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

async function db(): Promise<Db> {
  await requireStaff();
  return createSupabaseServerClient();
}

const FACTS_PAGE = 1000;
const FACTS_MAX = 10_000;
export const MEMBER_PAGE_SIZE = 25;

/** Is the Phase 6 database update applied? (Missing function/column → false.) */
export function isMissingSchema(error: { code?: string } | null | undefined) {
  return error?.code === "PGRST202" || error?.code === "PGRST204" || error?.code === "42883" || error?.code === "42703" || error?.code === "42P01";
}

/** Today's date in UK time (YYYY-MM-DD), so recency doesn't shift at midnight UTC. */
export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Grouping inputs for one client (purchase fields + eligibility bucket only). */
export async function loadSegmentationContacts(supabase: Db, clientId: string): Promise<SegmentationContact[] | "not_ready"> {
  const out: SegmentationContact[] = [];
  for (let from = 0; from < FACTS_MAX; from += FACTS_PAGE) {
    const { data, error } = await supabase.rpc("nrr_segmentation_facts", { p_client_id: clientId }).range(from, from + FACTS_PAGE - 1);
    if (error) {
      if (isMissingSchema(error)) return "not_ready";
      throw new Error("Unable to load customer purchase information.");
    }
    const rows = (data ?? []) as { id: string; previous_service: string | null; previous_category: string | null; customer_type: string | null; last_purchase_date: string | null; bucket: string }[];
    for (const r of rows) {
      out.push({
        id: r.id, service: r.previous_service, category: r.previous_category, customerType: r.customer_type,
        lastPurchaseDate: r.last_purchase_date, bucket: (BUCKETS as readonly string[]).includes(r.bucket) ? (r.bucket as Bucket) : "ineligible",
      });
    }
    if (rows.length < FACTS_PAGE) break;
  }
  return out;
}

export interface SavedSegment {
  id: string;
  name: string;
  description: string | null;
  rule: SegmentRule | null;
  ruleText: string;
  opportunity: { key: OpportunityKey; label: string } | null;
  recalculatedAt: string | null;
  createdAt: string;
  counts: { total: number; eligible: number; unverified: number; ineligible: number; suppressed: number; excluded: number; unknownDate: number };
  latestPurchase: string | null;
  changedSince: number;
  campaigns: { id: string; name: string; hasBrevoDraft: boolean }[];
}

function opportunityOf(v: unknown): SavedSegment["opportunity"] {
  return typeof v === "string" && v in OPPORTUNITIES ? { key: v as OpportunityKey, label: OPPORTUNITIES[v as OpportunityKey].label } : null;
}

/** Active membership segments for a client with live counts. */
export async function listSavedSegments(supabase: Db, clientId: string, labels: Record<string, string> = {}): Promise<SavedSegment[] | "not_ready"> {
  const [{ data: segs, error }, { data: sums, error: sumError }, { data: camps }] = await Promise.all([
    supabase.from("nrr_segments").select("id, name, description, rule, opportunity, recalculated_at, created_at")
      .eq("client_id", clientId).eq("kind", "membership").is("archived_at", null).order("created_at"),
    supabase.rpc("nrr_segment_summaries", { p_client_id: clientId }),
    supabase.from("nrr_campaigns").select("id, name, segment_id, brevo_campaign_id").eq("client_id", clientId).eq("status", "draft").not("segment_id", "is", null),
  ]);
  if (isMissingSchema(error) || isMissingSchema(sumError)) return "not_ready";
  if (error || sumError) throw new Error("Unable to load segments.");
  const byId = new Map(((sums ?? []) as Record<string, unknown>[]).map((s) => [s.segment_id as string, s]));
  const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
  return ((segs ?? []) as { id: string; name: string; description: string | null; rule: unknown; opportunity: string | null; recalculated_at: string | null; created_at: string }[]).map((s) => {
    const sum = byId.get(s.id) ?? {};
    const rule = parseRule(s.rule);
    return {
      id: s.id, name: s.name, description: s.description, rule, ruleText: rule ? describeRule(rule, labels) : "Rule not readable.",
      opportunity: opportunityOf(s.opportunity), recalculatedAt: s.recalculated_at, createdAt: s.created_at,
      counts: {
        total: n(sum.total), eligible: n(sum.eligible), unverified: n(sum.unverified), ineligible: n(sum.ineligible),
        suppressed: n(sum.suppressed), excluded: n(sum.excluded), unknownDate: n(sum.unknown_date),
      },
      latestPurchase: (sum.latest_purchase as string | null) ?? null,
      changedSince: n(sum.changed_since),
      campaigns: ((camps ?? []) as { id: string; name: string; segment_id: string; brevo_campaign_id: string | null }[])
        .filter((c) => c.segment_id === s.id).map((c) => ({ id: c.id, name: c.name, hasBrevoDraft: !!c.brevo_campaign_id })),
    };
  });
}

/** Rule equality (to mark a suggestion as already saved). */
export function sameRule(a: SegmentRule | null, b: SegmentRule): boolean {
  if (!a) return false;
  return a.basis === b.basis && a.match === b.match && (a.values ?? []).join("\u0001") === (b.values ?? []).join("\u0001")
    && (a.purchase_from ?? "") === (b.purchase_from ?? "") && (a.purchase_to ?? "") === (b.purchase_to ?? "");
}

export type SuggestionView = Omit<SegmentationResult["suggestions"][number], "memberIds" | "members"> & { savedSegmentId: string | null };

export interface SegmentWorkspace {
  ready: boolean;
  result: Omit<SegmentationResult, "suggestions"> & { suggestions: SuggestionView[] } | null;
  saved: SavedSegment[];
  /** Every value seen for the chosen basis: [{ key, label, count }] (for adjusting rules). */
  values: { key: string; label: string; count: number }[];
}

export async function getSegmentWorkspace(clientId: string, basis?: SegmentBasis): Promise<SegmentWorkspace> {
  if (!isUuid(clientId)) return { ready: true, result: null, saved: [], values: [] };
  const supabase = await db();
  const contacts = await loadSegmentationContacts(supabase, clientId);
  if (contacts === "not_ready") return { ready: false, result: null, saved: [], values: [] };
  const result = suggestSegments(contacts, { basis, today: todayIso() });
  const saved = await listSavedSegments(supabase, clientId, result.labels);
  if (saved === "not_ready") return { ready: false, result: null, saved: [], values: [] };
  // Member ids stay on the server: the page only needs the counts.
  const suggestions = result.suggestions.map((full) => {
    const s: Partial<typeof full> = { ...full };
    delete s.memberIds;
    delete s.members;
    return { ...(s as SuggestionView), savedSegmentId: saved.find((g) => sameRule(g.rule, full.rule))?.id ?? null };
  });
  return { ready: true, result: { ...result, suggestions }, saved, values: valueList(contacts, result.basis) };
}

function valueList(contacts: SegmentationContact[], basis: SegmentBasis) {
  const labels = labelMap(contacts, basis);
  const counts = new Map<string, number>();
  for (const c of contacts) for (const v of valuesOf(c, basis)) counts.set(v.key, (counts.get(v.key) ?? 0) + 1);
  return [...counts].map(([key, count]) => ({ key, label: labels[key] ?? key, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export interface MemberRow {
  contactId: string;
  name: string;
  email: string | null;
  reference: string | null;
  service: string | null;
  lastPurchaseDate: string | null;
  bucket: Bucket;
  matchedValues: string[];
  excludedAt: string | null;
  exclusionReason: string | null;
}

export interface SegmentDetail {
  segment: SavedSegment & { clientId: string; clientName: string; basis: SegmentBasis | null };
  members: MemberRow[];
  total: number;
  values: { key: string; label: string; count: number }[];
}

export async function getSegmentDetail(
  segmentId: string,
  opts: { search: string; bucket: Bucket | null; excluded: boolean; page: number },
): Promise<SegmentDetail | "not_ready" | null> {
  if (!isUuid(segmentId)) return null;
  const supabase = await db();
  const { data: seg, error } = await supabase.from("nrr_segments").select("id, client_id, kind, archived_at, nrr_clients(business_name)").eq("id", segmentId).maybeSingle();
  if (isMissingSchema(error)) return "not_ready";
  if (error) throw new Error("Unable to load this segment.");
  if (!seg || seg.kind !== "membership" || seg.archived_at) return null;
  const contacts = await loadSegmentationContacts(supabase, seg.client_id);
  if (contacts === "not_ready") return "not_ready";
  const ruleRow = await supabase.from("nrr_segments").select("rule").eq("id", segmentId).maybeSingle();
  const rule = parseRule(ruleRow.data?.rule);
  const basis = rule?.basis ?? "service";
  const labels = labelMap(contacts, basis);
  const saved = await listSavedSegments(supabase, seg.client_id, labels);
  if (saved === "not_ready") return "not_ready";
  const found = saved.find((s) => s.id === segmentId);
  if (!found) return null;
  const from = (opts.page - 1) * MEMBER_PAGE_SIZE;
  const { data: rows, error: listError, count } = await supabase
    .rpc("nrr_segment_member_list", { p_segment_id: segmentId, p_search: opts.search || null, p_bucket: opts.bucket, p_excluded: opts.excluded }, { count: "exact" })
    .range(from, from + MEMBER_PAGE_SIZE - 1);
  if (listError) throw new Error("Unable to load segment members.");
  const members = ((rows ?? []) as Record<string, unknown>[]).map((r) => ({
    contactId: r.contact_id as string,
    name: [r.first_name, r.last_name].filter(Boolean).join(" ") || "(no name recorded)",
    email: (r.email as string | null) ?? null,
    reference: (r.customer_reference as string | null) ?? null,
    service: (basis === "category" ? r.previous_category : r.previous_service) as string | null,
    lastPurchaseDate: (r.last_purchase_date as string | null) ?? null,
    bucket: (BUCKETS as readonly string[]).includes(r.bucket as string) ? (r.bucket as Bucket) : "ineligible",
    matchedValues: (r.matched_values as string[] | null) ?? [],
    excludedAt: (r.excluded_at as string | null) ?? null,
    exclusionReason: (r.exclusion_reason as string | null) ?? null,
  }));
  return {
    segment: { ...found, clientId: seg.client_id, clientName: (seg.nrr_clients as { business_name?: string } | null)?.business_name ?? "", basis: rule?.basis ?? null },
    members, total: count ?? 0, values: valueList(contacts, basis),
  };
}

/** Segment options for campaign creation (membership segments with live counts). */
export async function listSegmentOptions(clientId: string): Promise<SavedSegment[] | "not_ready"> {
  if (!isUuid(clientId)) return [];
  const supabase = await db();
  return listSavedSegments(supabase, clientId);
}
