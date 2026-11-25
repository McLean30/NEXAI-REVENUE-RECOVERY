/**
 * Application domain types used by the UI.
 *
 * These are deliberately separate from the raw database row types in
 * `./database.ts`: the data layer maps database rows (snake_case, pence,
 * nullable columns) into these UI-friendly shapes.
 */

export const CLIENT_STATUSES = ["prospect", "onboarding", "active", "paused", "archived"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export const CLIENT_STATUS_LABELS: Record<ClientStatus, string> = {
  prospect: "Prospect",
  onboarding: "Onboarding",
  active: "Active",
  paused: "Paused",
  archived: "Archived",
};

export const INDUSTRIES = [
  "Plumbing & Heating",
  "Electrical",
  "Building & Home Improvement",
  "Garden & Landscaping",
  "Dental",
  "Health & Wellbeing",
  "Beauty & Aesthetics",
  "Hair & Barbering",
  "Automotive",
  "Fitness",
  "Hospitality",
  "Professional Services",
  "Retail",
  "Pet Care",
  "Cleaning Services",
  "Other",
] as const;
export type Industry = (typeof INDUSTRIES)[number];

/** A client business that Nexai runs revenue recovery campaigns for. */
export interface Client {
  id: string;
  businessName: string;
  industry: Industry;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  websiteUrl: string;
  businessDescription: string;
  /** Services the business offers, one per entry. */
  servicesOffered: string[];
  /** Approximate number of past customers the client holds. */
  approxDatabaseSize: number | null;
  /** Agreed commission on qualifying, verified sales (percentage, max 2dp). */
  commissionRate: number;
  status: ClientStatus;
  internalNotes: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** Status held before archiving, used when restoring. */
  statusBeforeArchive: ClientStatus | null;
}

/** Input accepted when creating or editing a client (validated by zod). */
export type ClientInput = Omit<
  Client,
  "id" | "createdAt" | "updatedAt" | "archivedAt" | "statusBeforeArchive"
>;

export const CAMPAIGN_STATUSES = [
  "draft",
  "awaiting_review",
  "approved",
  "scheduled",
  "active",
  "completed",
  "paused",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: "Draft",
  awaiting_review: "Awaiting Review",
  approved: "Approved",
  scheduled: "Scheduled",
  active: "Active",
  completed: "Completed",
  paused: "Paused",
};

export interface Campaign {
  id: string;
  clientId: string;
  name: string;
  status: CampaignStatus;
  /** Most relevant date for the status (created, scheduled, started or completed). */
  date: string;
  dateLabel: string;
  interestedEnquiries: number;
  segment: string;
}

/** Demo revenue/commission figures per client. Later derived from sales records. */
export interface ClientPerformance {
  clientId: string;
  revenueRecoveredPence: number;
  commissionPaidPence: number;
  interestedEnquiries: number;
  bookingsMade: number;
}

export type PriorityLevel = "high" | "medium" | "low";

export type PriorityKind = "replies" | "approval" | "follow_up" | "payment" | "review";

export interface Priority {
  id: string;
  kind: PriorityKind;
  title: string;
  detail: string;
  clientId: string | null;
  level: PriorityLevel;
  statusLabel: string;
}

export type ActivityType =
  | "client_created"
  | "client_updated"
  | "status_changed"
  | "client_archived"
  | "client_restored"
  | "note"
  | "call"
  | "campaign";

/** A client follow-up / audit-style activity entry. */
export interface ActivityEvent {
  id: string;
  clientId: string;
  type: ActivityType;
  summary: string;
  actor: string;
  occurredAt: string;
}
