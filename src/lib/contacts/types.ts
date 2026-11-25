import type { EffectiveEligibility, EligibilityStatus, PermissionBasis, SuppressionReason } from "./eligibility";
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
  email: string;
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
  email: string;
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
}

export interface SuppressionRecord {
  id: string;
  reason: SuppressionReason;
  notes: string | null;
  source: "import" | "manual";
  created_at: string;
  lifted_at: string | null;
  lift_reason: string | null;
}

export interface ContactEvent {
  id: number;
  event_type: string;
  summary: string;
  campaign_reference: string | null;
  source: string;
  actor_name: string | null;
  occurred_at: string;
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
