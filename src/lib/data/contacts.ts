import "server-only";
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { buildCustomerAnalysisPayload, type AnalysisAggregates, type CustomerAnalysisPayload } from "@/lib/contacts/analysis";
import { compactFilters, segmentFiltersSchema, type SegmentFilters } from "@/lib/contacts/segments";
import type {
  ClientOption, ContactEvent, ContactListRow, ContactRecord, ContactStats, EligibilityBatchRecord, ImportRecord, SegmentRecord, SuppressionRecord,
} from "@/lib/contacts/types";
import { isUuid } from "./supabase-clients";
import { smsNumberFor } from "@/lib/contacts/normalise";

/*
 * Server-side reads for customer databases. Every function re-checks staff
 * access and queries as the signed-in user, so Row Level Security decides
 * what is returned. The browser never queries these tables directly.
 *
 * The Supabase client is used untyped here because these queries go through
 * RPC functions defined in the 2B migration.
 */

async function db() {
  await requireStaff();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await createSupabaseServerClient()) as any;
}

export const PAGE_SIZE = 25;

export async function listClientOptions(): Promise<ClientOption[]> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_clients").select("id, business_name, status").order("business_name");
  if (error) throw new Error("Unable to load clients.");
  return (data as { id: string; business_name: string; status: string }[]).map((c) => ({
    id: c.id,
    businessName: c.business_name,
    archived: c.status === "archived",
  }));
}

export async function getContactStats(clientId: string): Promise<ContactStats | null> {
  if (!isUuid(clientId)) return null;
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_contact_stats", { p_client_id: clientId });
  if (error) throw new Error("Unable to load customer database figures.");
  return data as ContactStats;
}

export async function listContacts(
  clientId: string,
  opts: { filters: SegmentFilters; search: string; page: number },
): Promise<{ rows: ContactListRow[]; total: number }> {
  if (!isUuid(clientId)) return { rows: [], total: 0 };
  const supabase = await db();
  const from = (opts.page - 1) * PAGE_SIZE;
  const { data, error, count } = await supabase
    .rpc("nrr_list_contacts", { p_client_id: clientId, p_filters: opts.filters, p_search: opts.search || null }, { count: "exact" })
    .range(from, from + PAGE_SIZE - 1);
  if (error) throw new Error("Unable to load contacts.");
  const rows = data as ContactListRow[];
  // Phone-only contacts have no email to show; fetch just their numbers (at most one page).
  const phoneOnly = rows.filter((r) => !r.email).map((r) => r.id);
  if (phoneOnly.length) {
    const { data: phones } = await supabase.from("nrr_contacts").select("id, phone").in("id", phoneOnly);
    const byId = new Map(((phones ?? []) as { id: string; phone: string | null }[]).map((p) => [p.id, p.phone]));
    for (const r of rows) if (!r.email) r.phone = byId.get(r.id) ?? null;
  }
  return { rows, total: count ?? 0 };
}

export interface QuotationRecord {
  id: string;
  reference: string;
  description: string | null;
  /** GBP pence; null = unknown. */
  amount_pence: number | null;
  status: "outstanding" | "accepted" | "lost" | "expired" | "withdrawn";
  issued_on: string | null;
  expires_on: string | null;
}

export interface ContactDetail {
  contact: ContactRecord;
  clientName: string;
  suppressions: SuppressionRecord[];
  activeSuppression: SuppressionRecord | null;
  /** SMS opt-outs for this customer's SMS number (same client only). */
  smsSuppressions: SuppressionRecord[];
  quotations: QuotationRecord[];
  events: ContactEvent[];
  importFileName: string | null;
  batches: Record<string, EligibilityBatchRecord>;
}

export async function getContactDetail(contactId: string): Promise<ContactDetail | null> {
  if (!isUuid(contactId)) return null;
  const supabase = await db();
  const { data: contact, error } = await supabase.from("nrr_contacts").select("*").eq("id", contactId).maybeSingle();
  if (error) throw new Error("Unable to load this contact.");
  if (!contact) return null;
  const c = contact as ContactRecord;
  const [client, supp, events, imp] = await Promise.all([
    supabase.from("nrr_clients").select("business_name").eq("id", c.client_id).maybeSingle(),
    // Email suppressions are keyed by email; SMS suppressions by the SMS number.
    c.email
      ? supabase
          .from("nrr_contact_suppressions")
          .select("id, reason, notes, source, created_at, lifted_at, lift_reason")
          .eq("client_id", c.client_id)
          .eq("email", c.email)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] }),
    supabase
      .from("nrr_contact_events")
      .select("id, event_type, summary, campaign_reference, details, source, actor_name, occurred_at")
      .eq("contact_id", c.id)
      .order("occurred_at", { ascending: false })
      .limit(50),
    c.first_import_id
      ? supabase.from("nrr_contact_imports").select("file_name").eq("id", c.first_import_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const suppressions = (supp.data ?? []) as SuppressionRecord[];
  const smsNumber = smsNumberFor(c);
  let smsSuppressions: SuppressionRecord[] = [];
  if (smsNumber) {
    const { data: s } = await supabase
      .from("nrr_contact_suppressions")
      .select("id, reason, notes, source, created_at, lifted_at, lift_reason, channel, phone_e164")
      .eq("client_id", c.client_id)
      .eq("phone_e164", smsNumber)
      .order("created_at", { ascending: false });
    smsSuppressions = (s ?? []) as SuppressionRecord[];
  }
  const { data: q } = await supabase
    .from("nrr_quotations")
    .select("id, reference, description, amount_pence, status, issued_on, expires_on")
    .eq("client_id", c.client_id)
    .eq("contact_id", c.id)
    .order("created_at", { ascending: false })
    .limit(20);
  const quotations = (q ?? []) as QuotationRecord[];
  const evts = (events.data ?? []) as ContactEvent[];
  const batchIds = [...new Set(evts.map((e) => e.details?.batch_id).filter((v): v is string => typeof v === "string" && isUuid(v)))];
  const batches: Record<string, EligibilityBatchRecord> = {};
  if (batchIds.length) {
    const { data: b } = await supabase.from("nrr_eligibility_batches").select("*").in("id", batchIds);
    for (const r of (b ?? []) as EligibilityBatchRecord[]) batches[r.id] = r;
  }
  return {
    contact: c,
    clientName: client.data?.business_name ?? "Unknown client",
    suppressions,
    activeSuppression: suppressions.find((s) => !s.lifted_at && (s.channel ?? "email") !== "sms") ?? null,
    smsSuppressions,
    quotations,
    events: evts,
    importFileName: imp.data?.file_name ?? null,
    batches,
  };
}

export async function listImports(clientId: string, limit = 20): Promise<ImportRecord[]> {
  if (!isUuid(clientId)) return [];
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_contact_imports")
    .select("*")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Unable to load import history.");
  return data as ImportRecord[];
}

export async function getImport(importId: string): Promise<(ImportRecord & { clientName: string }) | null> {
  if (!isUuid(importId)) return null;
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_contact_imports").select("*").eq("id", importId).maybeSingle();
  if (error) throw new Error("Unable to load this import.");
  if (!data) return null;
  const { data: client } = await supabase.from("nrr_clients").select("business_name").eq("id", data.client_id).maybeSingle();
  return { ...(data as ImportRecord), clientName: client?.business_name ?? "Unknown client" };
}

export async function listEligibilityBatches(clientId: string, limit = 20): Promise<EligibilityBatchRecord[]> {
  if (!isUuid(clientId)) return [];
  const supabase = await db();
  const { data, error } = await supabase
    .from("nrr_eligibility_batches")
    .select("*")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error("Unable to load bulk review history.");
  return data as EligibilityBatchRecord[];
}

export async function listSegments(clientId: string): Promise<SegmentRecord[]> {
  if (!isUuid(clientId)) return [];
  const supabase = await db();
  const base = () => supabase.from("nrr_segments").select("id, name, description, filters, created_at").eq("client_id", clientId).is("archived_at", null);
  // Phase 6 membership segments are listed separately; before that update there is no kind column.
  let { data, error } = await base().eq("kind", "filter").order("created_at", { ascending: true });
  if (error?.code === "42703" || error?.code === "PGRST204") ({ data, error } = await base().order("created_at", { ascending: true }));
  if (error) throw new Error("Unable to load segments.");
  return Promise.all(
    (data as Omit<SegmentRecord, "total" | "eligible">[]).map(async (s) => {
      const parsed = segmentFiltersSchema.safeParse(s.filters);
      const filters = parsed.success ? compactFilters(parsed.data) : {};
      const { data: counts } = await supabase.rpc("nrr_segment_preview", { p_client_id: clientId, p_filters: filters });
      return { ...s, filters, total: counts?.total ?? 0, eligible: counts?.eligible ?? 0 };
    }),
  );
}

/** Aggregated, personal-data-free payload prepared for NRR 01 (not sent anywhere). */
export async function getAnalysisPayload(clientId: string): Promise<CustomerAnalysisPayload | null> {
  if (!isUuid(clientId)) return null;
  const supabase = await db();
  const [{ data: client }, { data: agg, error }] = await Promise.all([
    supabase.from("nrr_clients").select("business_name, industry, business_description, services_offered").eq("id", clientId).maybeSingle(),
    supabase.rpc("nrr_contact_analysis", { p_client_id: clientId }),
  ]);
  if (error || !client) return null;
  return buildCustomerAnalysisPayload(
    {
      businessName: client.business_name,
      industry: client.industry,
      businessDescription: client.business_description ?? "",
      servicesOffered: client.services_offered ?? [],
    },
    agg as AnalysisAggregates,
  );
}
