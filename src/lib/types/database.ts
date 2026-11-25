/**
 * Database row types for the planned Supabase schema
 * (supabase/migrations/20261125000000_initial_schema.sql).
 *
 * Hand-written for Milestone 1 in the same shape as `supabase gen types
 * typescript`. Once a Supabase project exists (Milestone 2), regenerate this
 * file from the live schema instead of editing it by hand:
 *
 *   npx supabase gen types typescript --project-id <project-ref> > src/lib/types/database.ts
 */

type Timestamp = string; // ISO 8601
type DateOnly = string; // YYYY-MM-DD
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type StaffRole = "owner" | "admin" | "operator" | "viewer";
export type ClientAccessLevel = "manage" | "view";
export type ClientStatusDb = "prospect" | "onboarding" | "active" | "paused" | "archived";
export type CampaignStatusDb = "draft" | "awaiting_review" | "approved" | "scheduled" | "active" | "completed" | "paused";
export type ApprovalDecision = "approved" | "changes_requested" | "rejected";
export type ReplyCategory =
  | "interested" | "pricing_question" | "booking_request" | "general_question"
  | "not_interested" | "unsubscribe_request" | "complaint" | "out_of_office" | "unclear";
export type FollowUpStatus = "new" | "handed_to_client" | "customer_contacted" | "closed";
export type SaleStatus =
  | "interested" | "contacted" | "appointment_booked" | "quote_sent"
  | "sale_confirmed" | "paid" | "not_converted" | "cancelled";
export type CommissionStatus = "pending_verification" | "earned" | "invoiced" | "due" | "paid" | "adjusted";
export type MarketingBasis = "consent" | "soft_opt_in" | "not_eligible" | "unknown";
export type SuppressionReason = "unsubscribed" | "complaint" | "hard_bounce" | "client_request" | "manual";
export type IntegrationProvider = "make" | "brevo" | "openai" | "email_inbox" | "other";

export interface InternalUserRow {
  id: string;
  full_name: string;
  email: string;
  role: StaffRole;
  is_active: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ClientRow {
  id: string;
  business_name: string;
  industry: string;
  website_url: string | null;
  business_description: string | null;
  services_offered: string[];
  approx_database_size: number | null;
  commission_rate: number;
  status: ClientStatusDb;
  status_before_archive: ClientStatusDb | null;
  internal_notes: string | null;
  archived_at: Timestamp | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ClientStaffAccessRow {
  client_id: string;
  internal_user_id: string;
  access_level: ClientAccessLevel;
  granted_by: string | null;
  created_at: Timestamp;
}

export interface ClientContactRow {
  id: string;
  client_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  role_title: string | null;
  is_primary: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CustomerRecordRow {
  id: string;
  client_id: string;
  external_reference: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string;
  readonly email_normalised: string;
  last_purchase_date: DateOnly | null;
  last_contacted_at: Timestamp | null;
  marketing_basis: MarketingBasis;
  consent_evidence: string | null;
  consent_captured_at: Timestamp | null;
  segment_tags: string[];
  import_batch_id: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SuppressionEntryRow {
  id: string;
  client_id: string;
  email_normalised: string;
  reason: SuppressionReason;
  source: string | null;
  created_by: string | null;
  created_at: Timestamp;
}

export interface CampaignRow {
  id: string;
  client_id: string;
  name: string;
  status: CampaignStatusDb;
  strategy: string | null;
  segment_description: string | null;
  audience_size: number | null;
  scheduled_for: Timestamp | null;
  started_at: Timestamp | null;
  completed_at: Timestamp | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CampaignApprovalRow {
  id: string;
  campaign_id: string;
  client_id: string;
  decision: ApprovalDecision;
  decided_by: string;
  content_snapshot: Json;
  notes: string | null;
  decided_at: Timestamp;
}

export interface CampaignEventRow {
  id: string;
  campaign_id: string;
  client_id: string;
  event_type: string;
  payload: Json;
  occurred_at: Timestamp;
  created_by: string | null;
}

export interface InterestedLeadRow {
  id: string;
  client_id: string;
  campaign_id: string | null;
  customer_record_id: string | null;
  enquiry_reference: string;
  reply_category: ReplyCategory;
  reply_received_at: Timestamp;
  reply_summary: string | null;
  follow_up_status: FollowUpStatus;
  handed_to_client_at: Timestamp | null;
  customer_contacted: boolean;
  booking_made: boolean;
  converted_to_sale: boolean;
  notes: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface FollowUpActivityRow {
  id: string;
  client_id: string;
  lead_id: string | null;
  activity_type: "call" | "email" | "meeting" | "note" | "task";
  summary: string;
  due_at: Timestamp | null;
  completed_at: Timestamp | null;
  created_by: string | null;
  created_at: Timestamp;
}

export interface SalesRecordRow {
  id: string;
  client_id: string;
  campaign_id: string | null;
  lead_id: string | null;
  enquiry_reference: string;
  sale_status: SaleStatus;
  booking_date: DateOnly | null;
  sale_completed_date: DateOnly | null;
  confirmed_amount_pence: number | null;
  verified_by: string | null;
  verified_at: Timestamp | null;
  evidence_reference: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CommissionRecordRow {
  id: string;
  client_id: string;
  sales_record_id: string;
  commission_rate: number;
  sale_amount_pence: number;
  /** Generated by the database: round-half-up(sale × rate). */
  readonly commission_amount_pence: number;
  adjustment_pence: number;
  adjustment_reason: string | null;
  readonly net_commission_pence: number;
  status: CommissionStatus;
  due_date: DateOnly | null;
  invoice_reference: string | null;
  paid_at: Timestamp | null;
  notes: string | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface IntegrationReferenceRow {
  id: string;
  client_id: string;
  provider: IntegrationProvider;
  external_id: string;
  label: string | null;
  metadata: Json;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AuditEventRow {
  id: number;
  occurred_at: Timestamp;
  actor_id: string | null;
  client_id: string | null;
  table_name: string;
  record_id: string | null;
  action: "insert" | "update" | "delete";
  old_data: Json | null;
  new_data: Json | null;
}

/** Columns the database fills in (defaults / generated) are optional on insert. */
type Generated = "id" | "created_at" | "updated_at" | "email_normalised" | "commission_amount_pence" | "net_commission_pence" | "occurred_at" | "decided_at";
type InsertOf<Row> = Omit<Row, Extract<keyof Row, Generated>> & Partial<Pick<Row, Extract<keyof Row, Generated>>>;
type TableOf<Row> = { Row: Row; Insert: InsertOf<Row>; Update: Partial<InsertOf<Row>>; Relationships: [] };

export interface Database {
  public: {
    Tables: {
      internal_users: TableOf<InternalUserRow>;
      clients: TableOf<ClientRow>;
      client_staff_access: TableOf<ClientStaffAccessRow>;
      client_contacts: TableOf<ClientContactRow>;
      customer_records: TableOf<CustomerRecordRow>;
      suppression_entries: TableOf<SuppressionEntryRow>;
      campaigns: TableOf<CampaignRow>;
      campaign_approvals: TableOf<CampaignApprovalRow>;
      campaign_events: TableOf<CampaignEventRow>;
      interested_leads: TableOf<InterestedLeadRow>;
      follow_up_activities: TableOf<FollowUpActivityRow>;
      sales_records: TableOf<SalesRecordRow>;
      commission_records: TableOf<CommissionRecordRow>;
      integration_references: TableOf<IntegrationReferenceRow>;
      audit_events: TableOf<AuditEventRow>;
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: {
      staff_role: StaffRole;
      client_access_level: ClientAccessLevel;
      client_status: ClientStatusDb;
      campaign_status: CampaignStatusDb;
      approval_decision: ApprovalDecision;
      reply_category: ReplyCategory;
      follow_up_status: FollowUpStatus;
      sale_status: SaleStatus;
      commission_status: CommissionStatus;
      marketing_basis: MarketingBasis;
      suppression_reason: SuppressionReason;
      integration_provider: IntegrationProvider;
    };
  };
}
