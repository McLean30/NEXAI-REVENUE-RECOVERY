/**
 * Lead triage for the unified (email + SMS) inbox. Mirrors the database
 * columns added by 20261219140000_nrr_unified_inbox.sql. Optional on records
 * so the inbox keeps working against a database without that update.
 */

import type { ReplyCategory } from "./categories";

export const CLASSIFICATIONS = [
  "interested", "quotation_requested", "callback_requested", "appointment_requested", "customer_question", "objection",
  "interested_later", "existing_customer_support", "not_interested", "opt_out", "complaint", "potential_safety_emergency",
  "unclear", "manual_review_required",
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  interested: "Interested",
  quotation_requested: "Quotation requested",
  callback_requested: "Callback requested",
  appointment_requested: "Appointment requested",
  customer_question: "Customer question",
  objection: "Objection",
  interested_later: "Interested later",
  existing_customer_support: "Existing customer support",
  not_interested: "Not interested",
  opt_out: "Opt-out",
  complaint: "Complaint",
  potential_safety_emergency: "Potential safety emergency",
  unclear: "Unclear",
  manual_review_required: "Manual review required",
};

/** Same mapping as nrr_private.category_for (legacy category kept for older screens). */
export function categoryFor(c: Classification): ReplyCategory {
  switch (c) {
    case "interested": case "quotation_requested": case "callback_requested": case "appointment_requested": case "interested_later": return "interested";
    case "customer_question": case "existing_customer_support": return "question";
    case "not_interested": case "objection": return "not_interested";
    case "opt_out": return "unsubscribe";
    case "complaint": return "complaint";
    default: return "other";
  }
}

export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };

export const QUALIFICATION = ["unqualified", "qualifying", "qualified", "disqualified"] as const;
export type Qualification = (typeof QUALIFICATION)[number];
export const QUALIFICATION_LABELS: Record<Qualification, string> = { unqualified: "Not yet qualified", qualifying: "Qualifying", qualified: "Qualified", disqualified: "Disqualified" };

export const STAGES = ["new", "in_conversation", "quote_requested", "appointment_requested", "awaiting_client", "handed_over", "won", "lost", "closed"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABELS: Record<Stage, string> = {
  new: "New", in_conversation: "In conversation", quote_requested: "Quote requested", appointment_requested: "Appointment requested",
  awaiting_client: "Awaiting client", handed_over: "Handed over", won: "Won", lost: "Lost", closed: "Closed",
};

export const HANDOVER = ["not_ready", "ready", "handed_over", "accepted_by_client", "declined_by_client"] as const;
export type Handover = (typeof HANDOVER)[number];
export const HANDOVER_LABELS: Record<Handover, string> = {
  not_ready: "Not ready", ready: "Ready to hand over", handed_over: "Handed over", accepted_by_client: "Accepted by client", declined_by_client: "Declined by client",
};

export type Channel = "email" | "sms";
export const CHANNEL_LABELS: Record<Channel, string> = { email: "Email", sms: "SMS" };

export interface LeadTriage {
  channel: Channel;
  classification: Classification | null;
  priority: Priority;
  qualification: Qualification;
  stage: Stage;
  readAt: string | null;
  assignedTo: string | null;
  followUpRequired: boolean;
  followUpDue: string | null;
  handover: Handover;
  safetyEmergency: boolean;
  automationAllowed: boolean;
}

const pick = <T extends string>(list: readonly T[], v: unknown, d: T): T => ((list as readonly string[]).includes(String(v)) ? (v as T) : d);

/** Triage fields from a database row, or null when the row predates the inbox update. */
export function triageFromRow(row: Record<string, unknown>): LeadTriage | null {
  if (!Object.hasOwn(row, "channel")) return null;
  return {
    channel: row.channel === "sms" ? "sms" : "email",
    classification: (CLASSIFICATIONS as readonly string[]).includes(String(row.classification)) ? (row.classification as Classification) : null,
    priority: pick(PRIORITIES, row.priority, "normal"),
    qualification: pick(QUALIFICATION, row.qualification_status, "unqualified"),
    stage: pick(STAGES, row.conversation_stage, "new"),
    readAt: typeof row.read_at === "string" ? row.read_at : null,
    assignedTo: typeof row.assigned_to === "string" ? row.assigned_to : null,
    followUpRequired: row.follow_up_required === true,
    followUpDue: typeof row.follow_up_due === "string" ? row.follow_up_due : null,
    handover: pick(HANDOVER, row.handover_status, "not_ready"),
    safetyEmergency: row.safety_emergency === true,
    automationAllowed: row.automation_allowed === true,
  };
}

export type InboxView = "" | "unread" | "urgent" | "email" | "sms" | "mine" | "follow_up" | "handover";
export const INBOX_VIEWS: { value: InboxView; label: string }[] = [
  { value: "", label: "All replies" },
  { value: "unread", label: "Unread" },
  { value: "urgent", label: "Urgent" },
  { value: "follow_up", label: "Follow-up due" },
  { value: "handover", label: "Ready to hand over" },
  { value: "mine", label: "Assigned to me" },
  { value: "email", label: "Email only" },
  { value: "sms", label: "SMS only" },
];

export function matchesView(t: LeadTriage | null | undefined, view: InboxView, me: string | null, today = new Date().toISOString().slice(0, 10)): boolean {
  if (!view) return true;
  if (!t) return view === "email"; // older records are email
  switch (view) {
    case "unread": return t.readAt === null;
    case "urgent": return t.priority === "urgent" || t.safetyEmergency;
    case "email": return t.channel === "email";
    case "sms": return t.channel === "sms";
    case "mine": return me !== null && t.assignedTo === me;
    case "follow_up": return t.followUpRequired && (t.followUpDue === null || t.followUpDue <= today);
    case "handover": return t.handover === "ready";
  }
}

const PRIORITY_ORDER: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** Safety emergencies first, then unread, then priority, then newest. */
export function triageSort<T extends { createdAt: string; triage?: LeadTriage | null }>(a: T, b: T): number {
  const ta = a.triage, tb = b.triage;
  const s = Number(Boolean(tb?.safetyEmergency)) - Number(Boolean(ta?.safetyEmergency));
  if (s) return s;
  const u = Number(tb ? tb.readAt === null : false) - Number(ta ? ta.readAt === null : false);
  if (u) return u;
  const p = PRIORITY_ORDER[ta?.priority ?? "normal"] - PRIORITY_ORDER[tb?.priority ?? "normal"];
  if (p) return p;
  return b.createdAt.localeCompare(a.createdAt);
}
