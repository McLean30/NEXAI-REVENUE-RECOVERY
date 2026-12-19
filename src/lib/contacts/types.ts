import type { EffectiveEligibility, EligibilityStatus, LawfulBasis, PermissionBasis, SubscriberType, SuppressionReason } from "./eligibility";
import type { SegmentFilters } from "./segments";

export interface ClientOption {
  id: string;
  businessName: string;
  archived: boolean;
}

export interface ContactStats {
  total: number;
  awaiting_review: number;
  marketing_eligible: number;
  ineligible: number;
  suppressed_contacts: number;
  suppressions_total: number;
  segments: number;
  last_import_at: string | null;
  by_status: Partial<Record<EffectiveEligibility, number>>;
}

export interface ContactListRow {
  id: string;
  /** Null for phone-only contacts (Phase 2). */
  email: string | null;
  /** Filled in for phone-only contacts so the list can show something to recognise them by. */
  phone?: string | null;
  first_name: string | null;
  last_name: string | null;
  customer_reference: string | null;
  previous_service: string | null;
  previous_category: string | null;
  last_purchase_date: string | null;
  effective_eligibility: EffectiveEligibility;
  marketing_eligible: boolean;
  last_marketing_contact_at: string | null;
  followups_stopped: boolean;
}

export interface ContactRecord {
  id: string;
  client_id: string;
  /** Null for phone-only contacts (Phase 2). */
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  customer_reference: string | null;
  phone: string | null;
  previous_service: string | null;
  previous_category: string | null;
  customer_type: string | null;
  last_purchase_date: string | null;
  notes: string | null;
  additional_fields: Record<string, string>;
  eligibility_status: EligibilityStatus;
  permission_basis: PermissionBasis;
  consent_date: string | null;
  consent_source: string | null;
  evidence_reference: string | null;
  marketing_preference: string | null;
  opt_out_offered: boolean | null;
  opt_out_exercised: boolean | null;
  similar_products: boolean | null;
  eligibility_notes: string | null;
  /** Why an owner/admin marked the contact eligible (simple workflow); null otherwise. */
  eligibility_reason?: import("./marketing-status").EligibleReason | null;
  subscriber_type?: SubscriberType;
  lawful_basis?: LawfulBasis;
  evidence_date?: string | null;
  permission_scope?: string | null;
  eligibility_batch_id?: string | null;
  first_import_row?: number | null;
  eligibility_reviewed_at: string | null;
  provider_policy_verified_at: string | null;
  last_marketing_contact_at: string | null;
  last_campaign_reference: string | null;
  last_reply_at: string | null;
  engagement_status: "unknown" | "engaged" | "not_engaged";
  followups_stopped: boolean;
  followups_stopped_at: string | null;
  followups_stopped_reason: string | null;
  first_import_id: string | null;
  created_at: string;
  updated_at: string;
  // Multichannel (optional so records loaded before the migration still type-check).
  /** SMS-capable mobile (E.164). Having one never means SMS marketing is allowed. */
  mobile_e164?: string | null;
  sms_eligibility_status?: SmsEligibilityStatus;
  sms_consent_date?: string | null;
  sms_consent_source?: string | null;
  sms_evidence_reference?: string | null;
  sms_eligibility_reviewed_at?: string | null;
  preferred_channel?: "email" | "sms" | "phone" | "none" | null;
  last_email_contact_at?: string | null;
  last_sms_contact_at?: string | null;
  last_email_response_at?: string | null;
  last_sms_response_at?: string | null;
  postcode?: string | null;
  locality?: string | null;
  last_completed_service?: string | null;
  last_service_date?: string | null;
  next_service_due?: string | null;
  /** GBP pence; null = unknown (never shown as £0). */
  historical_value_pence?: number | null;
  outstanding_quote_refs?: string[];
}

export type SmsEligibilityStatus = "unknown" | "pending_review" | "consent_recorded" | "verified_eligible" | "ineligible";

export interface SuppressionRecord {
  id: string;
  reason: SuppressionReason;
  notes: string | null;
  source: "import" | "manual";
  created_at: string;
  lifted_at: string | null;
  lift_reason: string | null;
  channel?: "email" | "sms" | "all";
  phone_e164?: string | null;
}

export interface ContactEvent {
  id: number;
  event_type: string;
  summary: string;
  campaign_reference: string | null;
  source: string;
  actor_name: string | null;
  occurred_at: string;
  details?: Record<string, unknown>;
}

export interface EligibilityBatchRecord {
  id: string;
  action: string;
  route: string | null;
  subscriber_type: string | null;
  lawful_basis: string | null;
  evidence_source: string | null;
  evidence_reference: string | null;
  evidence_date: string | null;
  permission_scope: string | null;
  notes: string | null;
  limitations: string | null;
  suppression_reason: string | null;
  confirmations: Record<string, boolean>;
  selection: { mode?: string; filters?: Record<string, unknown>; search?: string | null; excluded_by_owner?: number };
  selected_count: number;
  applied_count: number;
  unchanged_count: number;
  excluded: Record<string, number>;
  actor_name: string | null;
  created_at: string;
}

export interface ImportRecord {
  id: string;
  client_id: string;
  file_name: string;
  file_size_bytes: number;
  status: "in_progress" | "completed" | "cancelled" | "failed";
  existing_strategy: "skip" | "fill_blanks";
  total_rows: number;
  valid_rows: number;
  review_rows: number;
  rejected_rows: number;
  duplicate_in_file_rows: number;
  created_count: number;
  updated_count: number;
  existing_skipped_count: number;
  suppressions_added: number;
  issues: { row: number; field: string; code: string }[];
  column_mapping: Record<string, string>;
  created_at: string;
  completed_at: string | null;
  source_format?: "csv" | "xlsx";
  source_sheet?: string | null;
  date_format?: "dmy" | "mdy" | null;
  mapping_details?: Record<string, { target: string; confidence: string }>;
  health?: Record<string, number>;
  skip_suspected_duplicates?: boolean;
}

export interface SegmentRecord {
  id: string;
  name: string;
  description: string | null;
  filters: SegmentFilters;
  created_at: string;
  total: number;
  eligible: number;
}
