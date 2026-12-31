import "server-only";
/**
 * Loaders shared by the Replies & Leads page and its Server Actions. They run
 * with the signed-in user's Supabase client, so Row Level Security decides
 * what is returned. Each Phase 4 loader returns null (not an error) when the
 * database hasn't had the Phase 4 update yet, so the page keeps working.
 * Contact details are read only to show them to the owner; they are never
 * logged or sent to an AI service.
 */

import type { DemoReplyRecord } from "./demo-reply-store";
import type { LeadActivity, LeadContact } from "@/lib/replies/lead-types";
import { inboundFromRow, leadActivityFromRow, leadContactFromRow, type InboundItem, type InboundRow, type LeadActivityRow, type LeadContactRow } from "./lead-mappers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const CONTACT_COLUMNS =
  "id, client_id, email, phone, first_name, last_name, customer_reference, customer_type, previous_service, previous_category, last_purchase_date, eligibility_status, followups_stopped, opt_out_exercised";

const chunks = <T,>(list: T[], size = 100): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** Lead actions per reply, or null if the table doesn't exist yet. */
export async function loadActivities(db: Db, replyIds?: string[]): Promise<Map<string, LeadActivity[]> | null> {
  let q = db.from("nrr_lead_activities").select("id, reply_id, kind, occurred_at, scheduled_for, summary, voided_at, void_reason, created_at")
    .order("occurred_at", { ascending: true }).limit(5000);
  if (replyIds && replyIds.length === 1) q = q.eq("reply_id", replyIds[0]);
  const { data, error } = await q;
  if (error) return null;
  const out = new Map<string, LeadActivity[]>();
  for (const row of (data ?? []) as LeadActivityRow[]) {
    const a = leadActivityFromRow(row);
    if (a) out.set(a.replyId, [...(out.get(a.replyId) ?? []), a]);
  }
  return out;
}

/** The customer records with their effective marketing state (suppression always wins). */
export async function loadLeadContacts(db: Db, contactIds: string[]): Promise<Map<string, LeadContact>> {
  const ids = [...new Set(contactIds.filter(Boolean))];
  const out = new Map<string, LeadContact>();
  if (!ids.length) return out;
  const rows: LeadContactRow[] = [];
  for (const part of chunks(ids)) {
    const { data, error } = await db.from("nrr_contacts").select(CONTACT_COLUMNS).in("id", part);
    if (!error) rows.push(...((data ?? []) as LeadContactRow[]));
  }
  const suppressed = new Map<string, string>();
  const emails = [...new Set(rows.map((r) => r.email).filter((e): e is string => !!e))];
  for (const part of chunks(emails)) {
    const { data } = await db.from("nrr_contact_suppressions").select("client_id, email, reason").is("lifted_at", null).in("email", part);
    for (const s of (data ?? []) as { client_id: string; email: string; reason: string }[]) suppressed.set(`${s.client_id}|${s.email}`, s.reason);
  }
  for (const r of rows) out.set(r.id, leadContactFromRow(r, r.email ? suppressed.get(`${r.client_id}|${r.email}`) ?? null : null));
  return out;
}

/** Captured replies waiting for a person, or null if inbound capture isn't installed. */
export async function loadInbound(db: Db): Promise<InboundItem[] | null> {
  const cols = "id, client_id, received_at, captured_at, subject, excerpt, redactions, contact_id, campaign_id, contact_match, campaign_match, status, purge_after";
  const query = (c: string) => db.from("nrr_inbound_messages").select(c).in("status", ["pending_review", "unmatched"]).order("received_at", { ascending: false }).limit(100);
  let { data, error } = await query(`${cols}, routing_warning, capture_warning`);
  // Before the production-corrections update the capture_warning column doesn't exist; before reply tracking, routing_warning.
  if (error && ["42703", "PGRST204"].includes(error.code)) ({ data, error } = await query(`${cols}, routing_warning`));
  if (error && ["42703", "PGRST204"].includes(error.code)) ({ data, error } = await query(cols));
  if (error) return null;
  return ((data ?? []) as InboundRow[]).map(inboundFromRow);
}

/**
 * Inbox leads: the email subject and received time from the captured message
 * they came from (read-only). Replies without one, or a database without
 * inbound capture, are returned unchanged.
 */
export async function withInboundDetails(db: Db, replies: DemoReplyRecord[]): Promise<DemoReplyRecord[]> {
  const ids = [...new Set(replies.map((r) => r.inboundMessageId).filter((id): id is string => !!id))];
  if (!ids.length) return replies;
  const found = new Map<string, { subject: string | null; received_at: string }>();
  for (const part of chunks(ids)) {
    const { data, error } = await db.from("nrr_inbound_messages").select("id, subject, received_at").in("id", part);
    if (error) return replies;
    for (const m of (data ?? []) as { id: string; subject: string | null; received_at: string }[]) found.set(m.id, m);
  }
  return replies.map((r) => {
    const m = r.inboundMessageId ? found.get(r.inboundMessageId) : undefined;
    return m ? { ...r, subject: m.subject, receivedAt: r.receivedAt ?? m.received_at } : r;
  });
}

/** Attach lead actions and linked customers to replies. */
export async function withLeadDetails(db: Db, replies: DemoReplyRecord[], opts: { single?: boolean } = {}): Promise<{ replies: DemoReplyRecord[]; activitiesAvailable: boolean }> {
  const [activities, contacts] = await Promise.all([
    loadActivities(db, opts.single ? replies.map((r) => r.id) : undefined),
    loadLeadContacts(db, replies.map((r) => r.contactId ?? "").filter(Boolean)),
  ]);
  return {
    activitiesAvailable: activities !== null,
    replies: replies.map((r) => ({
      ...r,
      activities: activities ? activities.get(r.id) ?? [] : null,
      contact: r.contactId ? contacts.get(r.contactId) ?? null : null,
    })),
  };
}
