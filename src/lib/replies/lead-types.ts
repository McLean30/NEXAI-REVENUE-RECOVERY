/**
 * Lead workspace types (browser-safe): the customer a reply is linked to, and
 * the actions a PERSON recorded. Nothing here contacts anyone or changes
 * marketing permission.
 */

export const LEAD_ACTIVITY_KINDS = [
  "phone_call", "personal_email", "meeting", "appointment_booked", "follow_up_note", "client_update", "other",
] as const;
export type LeadActivityKind = (typeof LEAD_ACTIVITY_KINDS)[number];

export const LEAD_ACTIVITY_LABELS: Record<LeadActivityKind, string> = {
  phone_call: "Telephone call",
  personal_email: "Personal email (sent by you)",
  meeting: "Meeting or visit",
  appointment_booked: "Appointment booked",
  follow_up_note: "Follow-up note",
  client_update: "Update from the client",
  other: "Other",
};

export interface LeadActivity {
  id: string;
  replyId: string;
  kind: LeadActivityKind;
  /** When it happened (entered by a person). */
  occurredAt: string;
  /** Appointment time, appointment_booked only. */
  scheduledFor: string | null;
  summary: string;
  voidedAt: string | null;
  voidReason: string | null;
  /** When it was recorded. */
  createdAt: string;
}

/** Effective marketing state, from the database (never inferred from an AI reply). */
export type LeadMarketingState = "suppressed" | "unsubscribed" | "eligible" | "not_eligible" | "unknown";

/** A customer record as shown on a lead. Contact details come only from the client's database. */
export interface LeadContact {
  id: string;
  clientId: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  customerReference: string | null;
  customerType: string | null;
  previousService: string | null;
  previousCategory: string | null;
  lastPurchaseDate: string | null;
  marketing: LeadMarketingState;
  suppressionReason: string | null;
  followupsStopped: boolean;
}

export interface LeadActivityInput {
  kind: LeadActivityKind;
  occurredAt: string;
  scheduledFor: string | null;
  summary: string;
}

/** Shared validation for a manual action (the database re-checks all of it). */
export function validateLeadActivity(input: LeadActivityInput, now = Date.now()): string | null {
  if (!(LEAD_ACTIVITY_KINDS as readonly string[]).includes(input.kind)) return "Choose what happened.";
  const summary = input.summary.trim();
  if (summary.length < 3) return "Describe what happened in a few words.";
  if (summary.length > 1000) return "Keep the description under 1,000 characters.";
  const at = Date.parse(input.occurredAt);
  if (!Number.isFinite(at)) return "Enter when it happened.";
  if (at > now + 10 * 60_000) return "An action can't be recorded in the future.";
  if (input.scheduledFor) {
    if (input.kind !== "appointment_booked") return "Only an appointment has an appointment time.";
    if (!Number.isFinite(Date.parse(input.scheduledFor))) return "Enter a valid appointment time.";
  }
  return null;
}

export function contactName(c: Pick<LeadContact, "name" | "customerReference" | "email" | "phone">): string {
  return c.name || (c.customerReference ? `Customer ${c.customerReference}` : c.email || c.phone || "Unnamed customer");
}

export const MARKETING_STATE_LABELS: Record<LeadMarketingState, string> = {
  suppressed: "Suppressed",
  unsubscribed: "Unsubscribed (suppressed)",
  eligible: "Verified eligible for marketing",
  not_eligible: "Not eligible for marketing",
  unknown: "Marketing permission not recorded",
};
