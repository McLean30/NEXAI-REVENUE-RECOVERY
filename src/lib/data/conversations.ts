import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";

/*
 * Server-side reads for conversations, replies, knowledge, handover and
 * follow-ups (Stage 4 Build 3). Every query runs as the signed-in user; Row
 * Level Security limits rows to the clients they may see, and the review queue
 * to owners/admins. "not_ready" means the Build 3 migrations aren't applied in
 * this database (Preview shares Production's database), so pages degrade
 * instead of failing.
 */

export type NotReady = "not_ready";
const missing = (e: { code?: string } | null) => e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "42883" || e?.code === "PGRST202" || e?.code === "42703" || e?.code === "PGRST200";

async function db(): Promise<any> {
  await requireStaff();
  return createSupabaseServerClient();
}
function fail(error: { code?: string } | null, what: string): never {
  throw new Error(`Unable to load ${what}${error?.code === "42501" ? ": not permitted" : ""}.`);
}

// ---------------------------------------------------------------- list
export interface ConversationListItem {
  id: string; clientId: string; clientName: string; contactId: string; customerName: string;
  subject: string | null; lastMessageAt: string | null; lastInboundAt: string | null; unread: boolean; priority: string; ownerId: string | null;
  qualificationStatus: string; handoverStatus: string; status: string; needsReview: boolean; reviewReason: string | null;
  nextAction: string | null; nextActionDue: string | null; channels: ("email" | "sms")[]; preview: string | null; previewDirection: "inbound" | "outbound" | null;
  classification: string | null; campaignName: string | null;
}
export interface ConversationFilters { clientId?: string | null; q?: string; channel?: "email" | "sms" | ""; unread?: boolean; priority?: string; owner?: string; review?: boolean; status?: string }

const customerName = (k: any) => [k?.first_name, k?.last_name].filter(Boolean).join(" ") || k?.email || k?.mobile_e164 || "Customer";

export async function listConversations(f: ConversationFilters = {}): Promise<ConversationListItem[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_conversations")
    .select("id, client_id, contact_id, subject, last_message_at, last_inbound_at, unread, priority, owner_id, qualification_status, handover_status, status, needs_review, review_reason, next_action, next_action_due, latest_reply_id, nrr_clients(business_name), nrr_contacts(first_name, last_name, email, mobile_e164)")
    .order("last_message_at", { ascending: false, nullsFirst: false }).limit(150);
  if (f.clientId && isUuid(f.clientId)) q = q.eq("client_id", f.clientId);
  if (f.unread) q = q.eq("unread", true);
  if (f.review) q = q.eq("needs_review", true);
  if (f.priority) q = q.eq("priority", f.priority);
  if (f.owner === "me") q = q.eq("owner_id", (await requireStaff()).userId);
  else if (f.owner === "none") q = q.is("owner_id", null);
  q = f.status ? q.eq("status", f.status) : q.neq("status", "closed");
  if (f.q && f.q.trim()) {
    const term = f.q.trim().replace(/[%,()]/g, " ").slice(0, 60);
    const { data: ks } = await supabase.from("nrr_contacts").select("id").or(`first_name.ilike.%${term}%,last_name.ilike.%${term}%,email.ilike.%${term}%,mobile_e164.ilike.%${term}%`).limit(200);
    const ids = (ks ?? []).map((k: any) => k.id);
    if (!ids.length) return [];
    q = q.in("contact_id", ids);
  }
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "conversations");
  const rows = (data ?? []) as any[];
  if (!rows.length) return [];
  const convIds = rows.map((r) => r.id);
  const [{ data: msgs }, { data: replies }] = await Promise.all([
    supabase.from("nrr_conversation_messages").select("conversation_id, direction, channel, body_text, occurred_at, campaign_id").in("conversation_id", convIds).order("occurred_at", { ascending: false }).limit(1000),
    supabase.from("nrr_replies").select("id, classification, campaign_name").in("id", rows.map((r) => r.latest_reply_id).filter(Boolean)),
  ]);
  const byConv = new Map<string, any[]>();
  for (const m of (msgs ?? []) as any[]) byConv.set(m.conversation_id, [...(byConv.get(m.conversation_id) ?? []), m]);
  const rep = new Map(((replies ?? []) as any[]).map((r) => [r.id, r]));
  let items: ConversationListItem[] = rows.map((r) => {
    const ms = byConv.get(r.id) ?? [];
    return {
      id: r.id, clientId: r.client_id, clientName: r.nrr_clients?.business_name ?? "Client", contactId: r.contact_id, customerName: customerName(r.nrr_contacts),
      subject: r.subject, lastMessageAt: r.last_message_at, lastInboundAt: r.last_inbound_at, unread: r.unread, priority: r.priority, ownerId: r.owner_id,
      qualificationStatus: r.qualification_status, handoverStatus: r.handover_status, status: r.status, needsReview: r.needs_review, reviewReason: r.review_reason,
      nextAction: r.next_action, nextActionDue: r.next_action_due,
      channels: [...new Set(ms.map((m) => m.channel))] as ("email" | "sms")[],
      preview: ms[0]?.body_text?.slice(0, 140) ?? null, previewDirection: ms[0]?.direction ?? null,
      classification: rep.get(r.latest_reply_id)?.classification ?? null, campaignName: rep.get(r.latest_reply_id)?.campaign_name ?? null,
    };
  });
  if (f.channel) items = items.filter((i) => i.channels.includes(f.channel as "email" | "sms"));
  return items;
}

// ---------------------------------------------------------------- thread
export interface ThreadMessage {
  id: string; direction: "inbound" | "outbound"; channel: "email" | "sms"; kind: string; subject: string | null; body: string; quoted: string | null;
  status: string; occurredAt: string; campaignId: string | null; smsCampaignId: string | null; replyId: string | null; emailMessageId: string | null; inReplyTo: string | null;
  /** Microsoft 365 (Graph) id of the message, when NRR 06 provided one. */
  providerMessageId?: string | null;
}
export interface ReplyDraft { id: string; channel: "email" | "sms"; version: number; subject: string | null; body: string; toAddress: string; senderIdentity: string; status: string; approvedVersion: number | null; approvedAt: string | null; source: string; inReplyTo: string | null; updatedAt: string }
export interface Fact { id: string; key: string; value: string; valueDate: string | null; source: "customer_statement" | "operator_verified"; messageId: string | null; recordedAt: string }
export interface Handover {
  id: string; status: string; summary: string; details: Record<string, string>; destinationEmail: string; callbackRequested: boolean; caveats: string | null;
  confirmedAt: string | null; dispatchAttempts: number; clientUpdateDueAt: string | null; jobId: string | null; quotationId: string | null; capacityClaimId: string | null;
  assignedToName: string | null; events: { event: string; at: string }[];
}
export interface Knowledge { id: string; lineageId: string; version: number; kind: string; serviceKey: string | null; title: string; body: string; priceMinPence: number | null; priceMaxPence: number | null; status: string; publishedAt: string | null; updatedAt: string }
export interface Thread {
  id: string; clientId: string; clientName: string; contactId: string; customer: { name: string; firstName: string | null; email: string | null; mobile: string | null; postcode: string | null };
  subject: string | null; unread: boolean; priority: string; ownerId: string | null; qualificationStatus: string; handoverStatus: string; status: string;
  needsReview: boolean; reviewReason: string | null; nextAction: string | null; nextActionDue: string | null; templateId: string | null;
  originCampaign: { id: string; name: string } | null; originSmsCampaign: { id: string; name: string } | null;
  lead: { id: string; classification: string | null; campaignName: string; channel: string; priority: string; stage: string } | null;
  messages: ThreadMessage[]; notes: { id: string; body: string; authorId: string | null; createdAt: string }[];
  reminders: { id: string; dueAt: string; note: string; doneAt: string | null }[];
  draft: ReplyDraft | null; recentReplies: ReplyDraft[]; facts: Fact[];
  templates: { id: string; name: string; trade: string; fields: { key: string; label: string; required: boolean }[] }[];
  handover: Handover | null; readiness: { ready: boolean; missing: string[]; blockers: string[] } | null;
  permission: { email: { ok: boolean; reasons: string[] }; sms: { ok: boolean; reasons: string[] } };
  knowledge: Knowledge[]; lastAssist: { source: string; output: any; createdAt: string; basedOnMessageId: string | null } | null;
  classificationHistory: { from: string | null; to: string; reason: string; at: string }[];
  links: { jobs: { id: string; description: string; stage: string }[]; quotations: { id: string; reference: string; status: string }[]; opportunities: { id: string; type: string; stage: string }[] };
  optedOut: { email: boolean; sms: boolean };
  staff: { userId: string; name: string }[];
}

const mapDraft = (d: any): ReplyDraft => ({ id: d.id, channel: d.channel, version: d.version, subject: d.subject, body: d.body, toAddress: d.to_address, senderIdentity: d.sender_identity,
  status: d.status, approvedVersion: d.approved_version, approvedAt: d.approved_at, source: d.source, inReplyTo: d.in_reply_to, updatedAt: d.updated_at });

export async function getThread(id: string): Promise<Thread | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data: c, error } = await supabase.from("nrr_conversations")
    .select("*, nrr_clients(business_name), nrr_contacts(first_name, last_name, email, mobile_e164, postcode)").eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "conversation");
  if (!c) return null;
  const [msgs, notes, rems, drafts, facts, tpls, hand, know, assist, lead, perm, ready, hist, staff] = await Promise.all([
    supabase.from("nrr_conversation_messages").select("*").eq("conversation_id", id).order("occurred_at").order("created_at"),
    supabase.from("nrr_conversation_notes").select("id, body, author_id, created_at").eq("conversation_id", id).order("created_at"),
    supabase.from("nrr_conversation_reminders").select("id, due_at, note, done_at").eq("conversation_id", id).order("due_at"),
    supabase.from("nrr_reply_drafts").select("*").eq("conversation_id", id).order("created_at", { ascending: false }).limit(10),
    supabase.from("nrr_conversation_facts").select("*").eq("conversation_id", id).is("superseded_at", null).order("recorded_at"),
    supabase.from("nrr_qualification_templates").select("id, name, trade, fields, client_id").eq("active", true).order("name"),
    supabase.from("nrr_handovers").select("*").eq("conversation_id", id).order("created_at", { ascending: false }).limit(1),
    supabase.from("nrr_client_knowledge").select("*").eq("client_id", c.client_id).eq("status", "published").order("kind"),
    supabase.from("nrr_atlas_assists").select("source, output, created_at, based_on_message_id").eq("conversation_id", id).order("created_at", { ascending: false }).limit(1),
    c.latest_reply_id ? supabase.from("nrr_replies").select("id, classification, campaign_name, channel, priority, conversation_stage").eq("id", c.latest_reply_id).maybeSingle() : Promise.resolve({ data: null }),
    Promise.all([supabase.rpc("nrr_reply_permission", { p_conversation_id: id, p_channel: "email" }), supabase.rpc("nrr_reply_permission", { p_conversation_id: id, p_channel: "sms" })]),
    supabase.rpc("nrr_handover_readiness", { p_conversation_id: id }),
    supabase.from("nrr_classification_reviews").select("from_class, to_class, reason, created_at, reply_id").eq("client_id", c.client_id).order("created_at"),
    supabase.from("nrr_staff").select("user_id, full_name, role, is_active").eq("is_active", true),
  ]);
  const replyIds = ((msgs.data ?? []) as any[]).map((m) => m.reply_id).filter(Boolean);
  const [jobs, quotes, opps, campaign, smsCampaign, supp] = await Promise.all([
    replyIds.length ? supabase.from("nrr_jobs").select("id, description, stage").in("reply_id", replyIds) : Promise.resolve({ data: [] }),
    supabase.from("nrr_quotations").select("id, reference, status").eq("client_id", c.client_id).eq("contact_id", c.contact_id).limit(10),
    supabase.from("nrr_opportunities").select("id, type, stage").eq("client_id", c.client_id).eq("contact_id", c.contact_id).limit(10),
    c.origin_campaign_id ? supabase.from("nrr_campaigns").select("id, name").eq("id", c.origin_campaign_id).maybeSingle() : Promise.resolve({ data: null }),
    c.origin_sms_campaign_id ? supabase.from("nrr_sms_campaigns").select("id, name").eq("id", c.origin_sms_campaign_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("nrr_contact_suppressions").select("channel, email, phone_e164").eq("client_id", c.client_id).is("lifted_at", null)
      .or([c.nrr_contacts?.email ? `email.eq.${String(c.nrr_contacts.email).toLowerCase()}` : null, c.nrr_contacts?.mobile_e164 ? `phone_e164.eq.${c.nrr_contacts.mobile_e164}` : null].filter(Boolean).join(",") || "id.is.null"),
  ]);
  const allDrafts = ((drafts.data ?? []) as any[]).map(mapDraft);
  const k = c.nrr_contacts ?? {};
  const permOf = (r: any) => ({ ok: !!r?.data?.ok, reasons: (r?.data?.reasons ?? (r?.error ? ["Couldn't check"] : [])) as string[] });
  const leadReplyIds = new Set(replyIds);
  return {
    id: c.id, clientId: c.client_id, clientName: c.nrr_clients?.business_name ?? "Client", contactId: c.contact_id,
    customer: { name: customerName(k), firstName: k.first_name ?? null, email: k.email ?? null, mobile: k.mobile_e164 ?? null, postcode: k.postcode ?? null },
    subject: c.subject, unread: c.unread, priority: c.priority, ownerId: c.owner_id, qualificationStatus: c.qualification_status, handoverStatus: c.handover_status, status: c.status,
    needsReview: c.needs_review, reviewReason: c.review_reason, nextAction: c.next_action, nextActionDue: c.next_action_due, templateId: c.qualification_template_id ?? null,
    originCampaign: campaign.data ? { id: campaign.data.id, name: campaign.data.name } : null,
    originSmsCampaign: smsCampaign.data ? { id: smsCampaign.data.id, name: smsCampaign.data.name } : null,
    lead: lead.data ? { id: lead.data.id, classification: lead.data.classification, campaignName: lead.data.campaign_name, channel: lead.data.channel, priority: lead.data.priority, stage: lead.data.conversation_stage } : null,
    messages: ((msgs.data ?? []) as any[]).map((m) => ({ id: m.id, direction: m.direction, channel: m.channel, kind: m.kind, subject: m.subject, body: m.body_text, quoted: m.quoted_text,
      status: m.status, occurredAt: m.occurred_at, campaignId: m.campaign_id, smsCampaignId: m.sms_campaign_id, replyId: m.reply_id, emailMessageId: m.email_message_id, inReplyTo: m.in_reply_to, providerMessageId: m.provider_message_id ?? null })),
    notes: ((notes.data ?? []) as any[]).map((n) => ({ id: n.id, body: n.body, authorId: n.author_id, createdAt: n.created_at })),
    reminders: ((rems.data ?? []) as any[]).map((r) => ({ id: r.id, dueAt: r.due_at, note: r.note, doneAt: r.done_at })),
    draft: allDrafts.find((d) => ["draft", "awaiting_approval", "approved"].includes(d.status)) ?? null,
    recentReplies: allDrafts.filter((d) => !["draft", "awaiting_approval", "approved", "discarded"].includes(d.status)),
    facts: ((facts.data ?? []) as any[]).map((f) => ({ id: f.id, key: f.field_key, value: f.value_text, valueDate: f.value_date, source: f.source, messageId: f.message_id, recordedAt: f.recorded_at })),
    templates: ((tpls.data ?? []) as any[]).filter((t) => !t.client_id || t.client_id === c.client_id).map((t) => ({ id: t.id, name: t.name, trade: t.trade, fields: t.fields })),
    handover: hand.data?.[0] ? mapHandover(hand.data[0]) : null,
    readiness: ready.data ?? null,
    permission: { email: permOf(perm[0]), sms: permOf(perm[1]) },
    knowledge: ((know.data ?? []) as any[]).map(mapKnowledge),
    lastAssist: assist.data?.[0] ? { source: assist.data[0].source, output: assist.data[0].output, createdAt: assist.data[0].created_at, basedOnMessageId: assist.data[0].based_on_message_id } : null,
    classificationHistory: ((hist.data ?? []) as any[]).filter((h) => leadReplyIds.has(h.reply_id)).map((h) => ({ from: h.from_class, to: h.to_class, reason: h.reason, at: h.created_at })),
    links: {
      jobs: ((jobs.data ?? []) as any[]).map((j) => ({ id: j.id, description: j.description, stage: j.stage })),
      quotations: ((quotes.data ?? []) as any[]).map((q) => ({ id: q.id, reference: q.reference, status: q.status })),
      opportunities: ((opps.data ?? []) as any[]).map((o) => ({ id: o.id, type: o.type, stage: o.stage })),
    },
    optedOut: {
      email: ((supp.data ?? []) as any[]).some((s) => (s.channel ?? "email") !== "sms" && s.email && s.email === String(k.email ?? "").toLowerCase()),
      sms: ((supp.data ?? []) as any[]).some((s) => s.channel !== "email" && s.phone_e164 && s.phone_e164 === k.mobile_e164),
    },
    staff: ((staff.data ?? []) as any[]).map((s) => ({ userId: s.user_id, name: s.full_name ?? "Staff" })),
  };
}

export const mapHandover = (h: any): Handover => ({ id: h.id, status: h.status, summary: h.summary, details: h.details ?? {}, destinationEmail: h.destination_email, callbackRequested: h.callback_requested,
  caveats: h.caveats, confirmedAt: h.confirmed_at, dispatchAttempts: h.dispatch_attempts, clientUpdateDueAt: h.client_update_due_at, jobId: h.job_id, quotationId: h.quotation_id,
  capacityClaimId: h.capacity_claim_id, assignedToName: h.assigned_to_name, events: h.events ?? [] });
export const mapKnowledge = (k: any): Knowledge => ({ id: k.id, lineageId: k.lineage_id, version: k.version, kind: k.kind, serviceKey: k.service_key, title: k.title, body: k.body,
  priceMinPence: k.price_min_pence === null ? null : Number(k.price_min_pence), priceMaxPence: k.price_max_pence === null ? null : Number(k.price_max_pence), status: k.status, publishedAt: k.published_at, updatedAt: k.updated_at });

// ---------------------------------------------------------------- review queue (owner/admin)
export interface ReviewItem { id: string; reason: string; channel: string; sourceKind: string; sourceId: string; candidates: { id: string; name: string }[]; detail: string | null; status: string; createdAt: string; resolvedAt: string | null; resolutionNote: string | null; preview: string | null; onHold: boolean }

export async function listReviewItems(includeResolved = false): Promise<ReviewItem[] | NotReady> {
  const supabase = await db();
  let q = supabase.from("nrr_review_items").select("*").order("created_at", { ascending: false }).limit(100);
  if (!includeResolved) q = q.eq("status", "open");
  const { data, error } = await q;
  if (missing(error)) return "not_ready";
  if (error) fail(error, "review queue");
  const items = (data ?? []) as any[];
  const clientIds = [...new Set(items.flatMap((i) => i.candidate_client_ids ?? []))];
  const smsIds = items.filter((i) => i.source_kind === "inbound_sms").map((i) => i.source_id);
  const [{ data: clients }, { data: sms }, { data: holds }] = await Promise.all([
    clientIds.length ? supabase.from("nrr_clients").select("id, business_name").in("id", clientIds) : Promise.resolve({ data: [] }),
    smsIds.length ? supabase.from("nrr_inbound_sms").select("id, body, sender_e164").in("id", smsIds) : Promise.resolve({ data: [] }),
    supabase.from("nrr_phone_holds").select("review_item_id").is("released_at", null),
  ]);
  const cn = new Map(((clients ?? []) as any[]).map((c) => [c.id, c.business_name]));
  const body = new Map(((sms ?? []) as any[]).map((s) => [s.id, s.body]));
  const held = new Set(((holds ?? []) as any[]).map((h) => h.review_item_id));
  return items.map((i) => ({ id: i.id, reason: i.reason, channel: i.channel, sourceKind: i.source_kind, sourceId: i.source_id,
    candidates: (i.candidate_client_ids ?? []).map((id: string) => ({ id, name: cn.get(id) ?? "Client" })), detail: i.detail, status: i.status, createdAt: i.created_at,
    resolvedAt: i.resolved_at, resolutionNote: i.resolution_note, preview: body.get(i.source_id)?.slice(0, 300) ?? null, onHold: held.has(i.id) }));
}

// ---------------------------------------------------------------- knowledge
export async function listKnowledge(clientId: string): Promise<Knowledge[] | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_client_knowledge").select("*").eq("client_id", clientId).order("kind").order("title").order("version", { ascending: false });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "knowledge");
  return ((data ?? []) as any[]).map(mapKnowledge);
}

// ---------------------------------------------------------------- needs attention
export interface NeedsAttention { unread: number; urgent_review: number; callbacks_due: number; replies_awaiting_approval: number; send_problems: number; handover_overdue: number; followups_due: number; followups_held: number; review_queue: number }
export async function getNeedsAttention(clientId?: string | null): Promise<NeedsAttention | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.rpc("nrr_needs_attention", { p_client_id: clientId ?? null });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "attention counts");
  return data as NeedsAttention;
}

// ---------------------------------------------------------------- follow-ups
/** The sequence against the client's contact policy (from the database, explained before approval). */
export interface FollowupPolicy { ok: boolean; problems: string[]; timing: string; step_days: number[]; messages_30_days: number; max_30_days: number | null; messages_90_days: number; max_90_days: number | null;
  email_cooldown_days: number; sms_cooldown_days: number; cross_channel_cooldown_days: number }
export interface SequenceRow { id: string; clientId: string; name: string; originKind: string; originName: string; status: string; version: number; approvedVersion: number | null; approvedAt: string | null; approvedAudience: number | null; mode: string; updatedAt: string; counts: Record<string, number> }
export interface SequenceStep { stepNo: number; channel: "email" | "sms"; delayDays: number; subject: string | null; body: string; senderIdentity: string }
export interface SequenceDetail extends SequenceRow {
  originCampaignId: string | null; originSmsCampaignId: string | null;
  /** timing "from_original": each step's days count from the original send (new sequences); otherwise from the previous step. */
  settings: { expiry_days: number; quiet_start_hour: number; quiet_end_hour: number; max_attempts: number; min_gap_hours: number; timing?: "from_original" | "after_previous";
    strategy?: "email" | "combined" | "sms" };
  /** The original campaign's personalisation basis and send time (follow-ups keep the same basis). */
  originBasis: string | null; originSentAt: string | null;
  crossChannelAck: boolean; steps: SequenceStep[];
  enrolments: { id: string; contactId: string; customerName: string; status: string; nextStep: number; nextDueAt: string | null; stopReason: string | null; heldReason: string | null }[];
  /** status is the provider's answer (accepted = taken by Brevo or the SMS gateway); deliveryStatus is the handset report for texts, when one arrives. */
  attempts: { id: string; enrolmentId: string; stepNo: number; channel: string; status: string; claimedAt: string; customerName: string; deliveryStatus: string | null; deliveryStatusAt: string | null }[];
  audience: { origin: { ok: boolean; reason?: string; sent_at?: string }; eligible: number; excluded: number; held?: number; reasons: Record<string, number>; rows: { contact_id: string; eligible: boolean; reason: string | null }[];
    policy?: FollowupPolicy; channels?: FollowupChannels } | null;
  fingerprint: string | null;
  clientName: string;
  /** Each step exactly as a few eligible customers would receive it, from their verified facts (or why it would be held). */
  previews: FollowupPreview[];
}
/** Among the eligible customers: how many can get email steps and SMS steps, and why the others can't (each channel needs its own permission). */
export interface FollowupChannels { email_ok: number; sms_ok: number; email_reasons: Record<string, number>; sms_reasons: Record<string, number> }
export interface FollowupPreview { customerName: string; steps: { stepNo: number; channel: "email" | "sms"; ok: boolean; subject: string | null; text: string | null; reason: string | null }[] }

export async function listSequences(clientId: string): Promise<SequenceRow[] | NotReady> {
  const supabase = await db();
  const { data, error } = await supabase.from("nrr_followup_sequences").select("*, nrr_campaigns(name), nrr_sms_campaigns(name)").eq("client_id", clientId).order("updated_at", { ascending: false });
  if (missing(error)) return "not_ready";
  if (error) fail(error, "follow-up sequences");
  const ids = ((data ?? []) as any[]).map((s) => s.id);
  const { data: en } = ids.length ? await supabase.from("nrr_followup_enrolments").select("sequence_id, status").in("sequence_id", ids) : { data: [] };
  return ((data ?? []) as any[]).map((s) => mapSequence(s, ((en ?? []) as any[]).filter((e) => e.sequence_id === s.id)));
}

function mapSequence(s: any, en: any[]): SequenceRow {
  const counts: Record<string, number> = {};
  for (const e of en) counts[e.status] = (counts[e.status] ?? 0) + 1;
  return { id: s.id, clientId: s.client_id, name: s.name, originKind: s.origin_kind, originName: s.nrr_campaigns?.name ?? s.nrr_sms_campaigns?.name ?? "Original send",
    status: s.status, version: s.version, approvedVersion: s.approved_version, approvedAt: s.approved_at, approvedAudience: s.approved_audience, mode: s.mode, updatedAt: s.updated_at, counts };
}

export async function getSequence(id: string): Promise<SequenceDetail | null | NotReady> {
  if (!isUuid(id)) return null;
  const supabase = await db();
  const { data: s, error } = await supabase.from("nrr_followup_sequences").select("*, nrr_campaigns(name, personalisation_basis, sent_at), nrr_sms_campaigns(name, personalisation_basis), nrr_clients(business_name)").eq("id", id).maybeSingle();
  if (missing(error)) return "not_ready";
  if (error) fail(error, "follow-up sequence");
  if (!s) return null;
  const [steps, en, at, aud, fp] = await Promise.all([
    supabase.from("nrr_followup_steps").select("*").eq("sequence_id", id).order("step_no"),
    supabase.from("nrr_followup_enrolments").select("*, nrr_contacts(first_name, last_name, email, mobile_e164)").eq("sequence_id", id).order("next_due_at"),
    supabase.from("nrr_followup_attempts").select("*").eq("sequence_id", id).order("claimed_at", { ascending: false }).limit(1000),
    supabase.rpc("nrr_followup_audience", { p_sequence_id: id }),
    supabase.rpc("nrr_followup_fingerprint", { p_sequence_id: id }),
  ]);
  const enrol = ((en.data ?? []) as any[]);
  const names = new Map(enrol.map((e) => [e.id, customerName(e.nrr_contacts)]));
  const stepRows = ((steps.data ?? []) as any[]).map((x) => ({ stepNo: x.step_no as number, channel: x.channel as "email" | "sms", delayDays: x.delay_days as number, subject: x.subject as string | null, body: x.body as string, senderIdentity: x.sender_identity as string }));
  const basis = s.nrr_campaigns?.personalisation_basis ?? s.nrr_sms_campaigns?.personalisation_basis ?? "first_name";
  const sample = [...new Set([...enrol.filter((e) => ["pending", "due", "held"].includes(e.status)).map((e) => e.contact_id as string),
    ...(((aud.data as { rows?: { contact_id: string; eligible: boolean }[] } | null)?.rows ?? []).filter((r) => r.eligible).map((r) => r.contact_id))])].slice(0, 3);
  const previews = sample.length && stepRows.length ? await followupPreviews(supabase, s.client_id, sample, basis, stepRows) : [];
  return {
    ...mapSequence(s, enrol),
    originCampaignId: s.origin_campaign_id, originSmsCampaignId: s.origin_sms_campaign_id, settings: s.settings, crossChannelAck: s.cross_channel_ack,
    originBasis: s.nrr_campaigns?.personalisation_basis ?? s.nrr_sms_campaigns?.personalisation_basis ?? null,
    originSentAt: (aud.data as { origin?: { sent_at?: string } } | null)?.origin?.sent_at ?? s.nrr_campaigns?.sent_at ?? null,
    steps: stepRows,
    enrolments: enrol.map((e) => ({ id: e.id, contactId: e.contact_id, customerName: customerName(e.nrr_contacts), status: e.status, nextStep: e.next_step, nextDueAt: e.next_due_at, stopReason: e.stop_reason, heldReason: e.held_reason })),
    attempts: ((at.data ?? []) as any[]).map((a) => ({ id: a.id, enrolmentId: a.enrolment_id, stepNo: a.step_no, channel: a.channel, status: a.status, claimedAt: a.claimed_at, customerName: names.get(a.enrolment_id) ?? "Customer",
      deliveryStatus: a.delivery_status ?? null, deliveryStatusAt: a.delivery_status_at ?? null })),
    audience: aud.data ?? null,
    fingerprint: fp.data ?? null,
    clientName: s.nrr_clients?.business_name ?? "",
    previews,
  };
}

/** Render every step for a few customers from their verified facts, the same way the dispatcher does (nothing invented; a missing fact shows why it would be held). */
async function followupPreviews(supabase: Awaited<ReturnType<typeof db>>, clientId: string, contactIds: string[], basis: string, steps: SequenceStep[]): Promise<FollowupPreview[]> {
  const { parseContext, renderPersonalised } = await import("@/lib/personalisation/render");
  const { data } = await supabase.rpc("nrr_personalisation_contexts", { p_client_id: clientId, p_contact_ids: contactIds, p_basis: basis });
  const now = new Date();
  const out: FollowupPreview[] = [];
  for (const raw of (data ?? []) as unknown[]) {
    const ctx = parseContext(raw);
    if (!ctx) continue;
    const opt = { expectedClientId: clientId, expectedCustomerId: ctx.customer_id, kind: "follow_up" as const, now };
    out.push({ customerName: ctx.first_name ?? "Customer", steps: steps.map((st) => {
      const body = renderPersonalised(st.body, ctx, opt);
      const subject = st.channel === "email" && st.subject ? renderPersonalised(st.subject, ctx, { ...opt, partOfMessage: true }) : null;
      const bad = !body.ok ? body : subject && !subject.ok ? subject : null;
      return { stepNo: st.stepNo, channel: st.channel, ok: !bad, subject: subject?.ok ? subject.text : null, text: body.ok ? body.text : null, reason: bad && !bad.ok ? bad.reason : null };
    }) });
  }
  return out;
}

/** SMS campaign states in which texts have gone out (some or all): the original's confirmed recipients are checked in the database. */
const SMS_SENT_STATES = new Set(["sending", "completed", "failed", "paused", "uncertain"]);

export async function listFollowupOrigins(clientId: string): Promise<{ id: string; kind: "email_campaign" | "sms_campaign"; name: string; sent: boolean; basis: string | null }[]> {
  const supabase = await db();
  const [{ data: em }, { data: sm }] = await Promise.all([
    supabase.from("nrr_campaigns").select("id, name, send_status, personalisation_basis").eq("client_id", clientId).order("created_at", { ascending: false }).limit(50),
    supabase.from("nrr_sms_campaigns").select("id, name, state, personalisation_basis").eq("client_id", clientId).order("created_at", { ascending: false }).limit(50),
  ]);
  return [
    ...((em ?? []) as any[]).map((c) => ({ id: c.id, kind: "email_campaign" as const, name: c.name, sent: c.send_status === "sent", basis: c.personalisation_basis ?? null })),
    // A text campaign that has started sending can be followed up; the database then confirms which texts were really sent.
    ...((sm ?? []) as any[]).map((c) => ({ id: c.id, kind: "sms_campaign" as const, name: c.name, sent: SMS_SENT_STATES.has(c.state), basis: c.personalisation_basis ?? null })),
  ];
}

// ---------------------------------------------------------------- alerts
export interface AlertPreferences { sms_reply: boolean; high_intent: boolean; callback: boolean; urgent_review: boolean; handover_issue: boolean; send_failed: boolean; device_problem: boolean; campaign_failed: boolean; daily_summary: boolean; quiet_start_hour: number | null; quiet_end_hour: number | null }
export async function getAlertSettings(): Promise<{ prefs: AlertPreferences; recent: { id: string; kind: string; title: string; body: string; url: string; status: string; createdAt: string }[] } | NotReady> {
  const staff = await requireStaff();
  const supabase = await db();
  const [{ data: p, error }, { data: o }] = await Promise.all([
    supabase.from("nrr_alert_preferences").select("*").eq("user_id", staff.userId).maybeSingle(),
    supabase.from("nrr_alert_outbox").select("id, kind, title, body, url, status, created_at").order("created_at", { ascending: false }).limit(15),
  ]);
  if (missing(error)) return "not_ready";
  const d: AlertPreferences = { sms_reply: true, high_intent: true, callback: true, urgent_review: true, handover_issue: true, send_failed: true, device_problem: true, campaign_failed: true, daily_summary: false, quiet_start_hour: null, quiet_end_hour: null };
  return { prefs: p ? { ...d, sms_reply: p.sms_reply, high_intent: p.high_intent, callback: p.callback, urgent_review: p.urgent_review, handover_issue: p.handover_issue, send_failed: p.send_failed,
      device_problem: p.device_problem ?? true, campaign_failed: p.campaign_failed ?? true, daily_summary: p.daily_summary ?? false, quiet_start_hour: p.quiet_start_hour ?? null, quiet_end_hour: p.quiet_end_hour ?? null } : d,
    recent: ((o ?? []) as any[]).map((x) => ({ id: x.id, kind: x.kind, title: x.title, body: x.body, url: x.url, status: x.status, createdAt: x.created_at })) };
}

// ---------------------------------------------------------------- live state (no secrets, ever)
export interface ChannelLive { available: boolean; reasons: string[] }
export interface LiveState { email: ChannelLive; sms: ChannelLive; presend: { ok: boolean; code?: string; reason?: string; checked_at?: string; last_seen?: string } | null; atlasMake: boolean; handover: boolean; usage: Record<string, unknown> | null }

export async function getLiveState(): Promise<LiveState> {
  const { liveConfig, emailReadiness, smsReadiness } = await import("@/lib/live/config");
  const cfg = liveConfig();
  const supabase = await db();
  const [{ data: sw }, { data: pauses }, presend, usage] = await Promise.all([
    supabase.rpc("nrr_live_switches"),
    supabase.from("nrr_integration_controls").select("key, paused"),
    cfg.sms.deviceRef ? supabase.rpc("nrr_sms_presend_state", { p_device_ref: cfg.sms.deviceRef }) : Promise.resolve({ data: null }),
    supabase.rpc("nrr_provider_usage", { p_provider: "textbee" }),
  ]);
  const paused = new Set(((pauses ?? []) as { key: string; paused: boolean }[]).filter((p) => p.paused).map((p) => p.key));
  const dbReasons = (ch: "email" | "sms") => {
    const r: string[] = [];
    if (!sw) r.push("The live-integration migration isn't applied in this database.");
    else {
      if (!sw.replies?.enabled || !sw.replies?.[ch]) r.push(`Live ${ch === "email" ? "email" : "SMS"} replies are switched off in the database.`);
      if (!sw.integration_secret_set) r.push("The integration secret isn't set in the database.");
    }
    if (paused.has("all") || paused.has(ch === "email" ? "email_replies" : "sms_replies")) r.push("Paused by the emergency stop.");
    return r;
  };
  const email = [...emailReadiness(cfg), ...dbReasons("email")];
  const sms = [...smsReadiness(cfg), ...dbReasons("sms")];
  return {
    email: { available: email.length === 0, reasons: email },
    sms: { available: sms.length === 0, reasons: sms },
    presend: presend.data ?? null,
    atlasMake: cfg.atlasAssist && !paused.has("atlas_make") && !paused.has("all"),
    handover: cfg.handover && !paused.has("handover_delivery") && !paused.has("all"),
    usage: usage.data ?? null,
  };
}

export async function listHandoverDeliveries(handoverId: string): Promise<{ id: string; status: string; destination: string; createdAt: string; error: string | null }[]> {
  const supabase = await db();
  const { data } = await supabase.from("nrr_handover_deliveries").select("id, status, destination, created_at, error").eq("handover_id", handoverId).order("created_at", { ascending: false });
  return ((data ?? []) as any[]).map((d) => ({ id: d.id, status: d.status, destination: d.destination, createdAt: d.created_at, error: d.error }));
}

export async function listReplyDispatches(conversationDraftIds: string[]): Promise<{ id: string; draftId: string; provider: string; status: string; blockReason: string | null; errorCode: string | null; error: string | null; createdAt: string }[]> {
  if (!conversationDraftIds.length) return [];
  const supabase = await db();
  const { data } = await supabase.from("nrr_reply_dispatches").select("id, draft_id, provider, status, block_reason, error_code, error, created_at").in("draft_id", conversationDraftIds).order("created_at", { ascending: false }).limit(20);
  return ((data ?? []) as any[]).map((d) => ({ id: d.id, draftId: d.draft_id, provider: d.provider, status: d.status, blockReason: d.block_reason, errorCode: d.error_code, error: d.error, createdAt: d.created_at }));
}
