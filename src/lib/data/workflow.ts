import "server-only";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { DatabaseFacts } from "@/lib/campaigns/preparation";
import { segmentFactsFromPayload, type SegmentFact } from "@/lib/campaigns/analysis-view";
import type { ContactStats } from "@/lib/contacts/types";
import type { DemoCampaignDraft } from "./demo-campaign-store";
import type { DemoReplyRecord } from "./demo-reply-store";
import { isUuid } from "./supabase-clients";
import { loadActivities, loadInbound, loadLeadContacts, withInboundDetails, withLeadDetails } from "./lead-loaders";
import type { InboundItem } from "./lead-mappers";
import type { LeadContact } from "@/lib/replies/lead-types";
import {
  campaignFromRow, replyFromRow, revenueFromRow, type CampaignRow, type ReplyRow, type RevenueEntry, type RevenueRow,
} from "./workflow-mappers";

/*
 * Server-side reads of the live campaign workflow (nrr_campaign_analyses,
 * nrr_campaigns, nrr_replies, nrr_revenue_entries). Every call re-checks staff
 * access and runs as the signed-in user, so Row Level Security decides what
 * is returned. No contact details are read here.
 */

async function db() {
  await requireStaff();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await createSupabaseServerClient()) as any;
}

type WithClient<T> = T & { nrr_clients: { business_name: string } | null };
function split<T>(rows: WithClient<T>[]): { row: T; clientName: string }[] {
  return rows.map(({ nrr_clients: c, ...row }) => ({ row: row as T, clientName: c?.business_name ?? "" }));
}

/** Campaign drafts that haven't been archived, newest first. */
export async function listLiveCampaigns(): Promise<DemoCampaignDraft[]> {
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_campaigns").select("*, nrr_clients(business_name)").eq("status", "draft").order("updated_at", { ascending: false }).limit(200);
  if (error) throw new Error("Unable to load campaigns.");
  const drafts = split<CampaignRow>(data).map(({ row, clientName }) => campaignFromRow(row, clientName));
  // Phase 6: the linked segment's current name (looked up separately so this works before that update).
  const segmentIds = [...new Set(drafts.map((d) => d.segmentId).filter((v): v is string => !!v))];
  if (segmentIds.length) {
    const { data: segs } = await supabase.from("nrr_segments").select("id, name, archived_at").in("id", segmentIds);
    const byId = new Map(((segs ?? []) as { id: string; name: string; archived_at: string | null }[]).map((s) => [s.id, s]));
    for (const d of drafts) {
      const s = d.segmentId ? byId.get(d.segmentId) : undefined;
      if (s) { d.segmentName = s.name; d.segmentArchived = !!s.archived_at; }
    }
  }
  return drafts;
}

/** Campaign names per client, for linking a reply to the campaign it answered. */
export async function listCampaignChoices(): Promise<{ id: string; clientId: string; name: string; targetSegment: string }[]> {
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_campaigns").select("id, client_id, name, target_segment").order("updated_at", { ascending: false }).limit(500);
  if (error) throw new Error("Unable to load campaigns.");
  return (data as { id: string; client_id: string; name: string; target_segment: string }[])
    .map((c) => ({ id: c.id, clientId: c.client_id, name: c.name, targetSegment: c.target_segment }));
}

export async function listLiveReplies(): Promise<DemoReplyRecord[]> {
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_replies").select("*, nrr_clients(business_name)").is("archived_at", null).order("created_at", { ascending: false }).limit(500);
  if (error) throw new Error("Unable to load replies.");
  const rows = split<ReplyRow>(data);
  const noteTimes = await noteSaveTimes(supabase, rows.map(({ row }) => row.id));
  return rows.map(({ row, clientName }) => replyFromRow(row, clientName, noteTimes.get(row.id) ?? null));
}

export interface LeadWorkspaceData {
  replies: DemoReplyRecord[];
  /** The database has the Phase 4 update (customer links, lead actions). */
  phase4: boolean;
  /** Captured replies waiting for a person; null when inbound capture isn't installed. */
  inbound: InboundItem[] | null;
}

/** Replies with their lead actions and linked customers, plus captured replies awaiting analysis. */
export async function listLeadWorkspace(): Promise<LeadWorkspaceData> {
  const supabase = await db();
  const base = await withInboundDetails(supabase, await listLiveReplies());
  const [{ replies, activitiesAvailable }, inbound] = await Promise.all([withLeadDetails(supabase, base), loadInbound(supabase)]);
  return { replies, phase4: activitiesAvailable, inbound };
}

/** Replies with lead actions attached (no customer details): for the reports. */
export async function listRepliesForReport(): Promise<{ replies: DemoReplyRecord[]; phase4: boolean }> {
  const supabase = await db();
  const [replies, activities] = await Promise.all([listLiveReplies(), loadActivities(supabase)]);
  return { replies: replies.map((r) => ({ ...r, activities: activities ? activities.get(r.id) ?? [] : null })), phase4: activities !== null };
}

/** Names of the customers linked to sales or replies (for attribution labels only). */
export async function customerNames(contactIds: string[]): Promise<LeadContact[]> {
  const supabase = await db();
  return [...(await loadLeadContacts(supabase, contactIds)).values()];
}

/** Latest note-save time per reply, from the audit log (read-only). */
export async function noteSaveTimes(supabase: Awaited<ReturnType<typeof db>>, replyIds: string[]): Promise<Map<string, string>> {
  const times = new Map<string, string>();
  if (replyIds.length === 0) return times;
  // No id filter (keeps the request URL short for long lists); newest first, first hit per reply wins.
  const wanted = new Set(replyIds);
  const { data } = await supabase.from("nrr_audit_events").select("entity_id, occurred_at")
    .eq("entity", "reply").eq("action", "reply_updated").order("occurred_at", { ascending: false }).limit(5000);
  for (const e of (data ?? []) as { entity_id: string; occurred_at: string }[]) {
    if (wanted.has(e.entity_id) && !times.has(e.entity_id)) times.set(e.entity_id, e.occurred_at);
  }
  return times;
}

export async function listRevenueEntries(): Promise<RevenueEntry[]> {
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_revenue_entries").select("*, nrr_clients(business_name)").is("archived_at", null).order("sale_date", { ascending: false }).limit(1000);
  if (error) throw new Error("Unable to load revenue records.");
  return split<RevenueRow>(data).map(({ row, clientName }) => revenueFromRow(row, clientName));
}

export interface SavedAnalysis {
  id: string;
  targetCustomer: string;
  campaignGoal: string;
  approvedOffer: string | null;
  result: unknown;
  durationMs: number;
  createdAt: string;
  segmentsSent: number;
  contactsSummarised: number;
  /** Aggregate figures stored with the analysis (null for analyses saved before they were recorded). */
  purchaseDateKnown: number | null;
  segments: SegmentFact[] | null;
}

/** The most recent NRR 01 analysis saved for a client, or null. */
export async function getLatestAnalysis(clientId: string): Promise<SavedAnalysis | null> {
  if (!isUuid(clientId)) return null;
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_campaign_analyses")
    .select("id, target_customer, campaign_goal, approved_offer, input_summary, result, duration_ms, created_at")
    .eq("client_id", clientId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("Unable to load the saved analysis.");
  if (!data) return null;
  return {
    id: data.id, targetCustomer: data.target_customer, campaignGoal: data.campaign_goal, approvedOffer: data.approved_offer,
    result: data.result, durationMs: data.duration_ms ?? 0, createdAt: data.created_at,
    segmentsSent: Number(data.input_summary?.segments_sent ?? 0),
    contactsSummarised: Number(data.input_summary?.database_summary?.total_contacts ?? 0),
    purchaseDateKnown: typeof data.input_summary?.database_summary?.purchase_date_known_contacts === "number"
      ? data.input_summary.database_summary.purchase_date_known_contacts : null,
    segments: Array.isArray(data.input_summary?.customer_segments) ? segmentFactsFromPayload(data.input_summary.customer_segments) : null,
  };
}

export function factsFromStats(s: ContactStats | null): DatabaseFacts {
  if (!s) return { total: 0, verifiedEligible: 0, unverified: 0, ineligible: 0 };
  const verifiedEligible = s.marketing_eligible ?? 0;
  const ineligible = (s.ineligible ?? 0) + (s.suppressed_contacts ?? 0);
  return { total: s.total ?? 0, verifiedEligible, ineligible, unverified: Math.max(0, (s.total ?? 0) - verifiedEligible - ineligible) };
}

/** Aggregate eligibility figures (no contact details) for each listed client. */
export async function factsForClients(clientIds: string[]): Promise<Record<string, DatabaseFacts>> {
  const supabase = await db();
  const ids = [...new Set(clientIds.filter(isUuid))];
  const entries = await Promise.all(ids.map(async (id) => {
    const { data, error } = await supabase.rpc("nrr_contact_stats", { p_client_id: id });
    return [id, factsFromStats(error ? null : (data as ContactStats))] as const;
  }));
  return Object.fromEntries(entries);
}
