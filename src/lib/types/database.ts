/**
 * Row types for the Revenue Recovery tables in the shared Supabase project
 * (supabase/migrations/20261125143030_nrr_core.sql).
 *
 * Hand-written in the shape produced by `supabase gen types typescript`.
 * Only nrr_ objects are described: other Nexai applications' tables are
 * deliberately not typed here so this app cannot accidentally query them.
 */

type Timestamp = string;
type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type NrrStaffRole = "owner" | "admin" | "operator" | "viewer";
export type NrrAccessLevel = "manage" | "view";
export type NrrClientStatus = "prospect" | "onboarding" | "active" | "paused" | "archived";

export type NrrStaffRow = {
  user_id: string;
  full_name: string;
  email: string;
  role: NrrStaffRole;
  is_active: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export type NrrClientRow = {
  id: string;
  business_name: string;
  industry: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  website_url: string;
  business_description: string;
  services_offered: string[];
  approx_database_size: number | null;
  /** numeric(5,2): PostgREST may return it as a number or a string. */
  commission_rate: number | string;
  status: NrrClientStatus;
  status_before_archive: NrrClientStatus | null;
  internal_notes: string;
  archived_at: Timestamp | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
};

export type NrrClientAccessRow = {
  client_id: string;
  user_id: string;
  access_level: NrrAccessLevel;
  granted_by: string | null;
  created_at: Timestamp;
};

export type NrrAuditEventRow = {
  id: number;
  occurred_at: Timestamp;
  actor_id: string | null;
  actor_name: string | null;
  client_id: string | null;
  entity: "client" | "client_access" | "staff";
  entity_id: string | null;
  action: string;
  summary: string;
  changes: Json;
};

/** Columns the database fills in (defaults, triggers) are optional on insert. */
type DbFilled = "id" | "created_at" | "updated_at" | "created_by" | "archived_at" | "status_before_archive" | "occurred_at";
type InsertOf<Row> = Omit<Row, Extract<keyof Row, DbFilled>> & Partial<Pick<Row, Extract<keyof Row, DbFilled>>>;

export interface Database {
  public: {
    Tables: {
      nrr_staff: { Row: NrrStaffRow; Insert: InsertOf<NrrStaffRow>; Update: Partial<NrrStaffRow>; Relationships: [] };
      nrr_clients: {
        Row: NrrClientRow;
        Insert: Partial<InsertOf<NrrClientRow>> &
          Pick<NrrClientRow, "business_name" | "industry" | "contact_name" | "contact_email" | "commission_rate">;
        Update: Partial<NrrClientRow>;
        Relationships: [];
      };
      nrr_client_access: { Row: NrrClientAccessRow; Insert: InsertOf<NrrClientAccessRow>; Update: Partial<NrrClientAccessRow>; Relationships: [] };
      nrr_audit_events: { Row: NrrAuditEventRow; Insert: never; Update: never; Relationships: [] };
    };
    Views: { [_ in never]: never };
    Functions: { [_ in never]: never };
    Enums: {
      nrr_staff_role: NrrStaffRole;
      nrr_access_level: NrrAccessLevel;
      nrr_client_status: NrrClientStatus;
    };
    CompositeTypes: { [_ in never]: never };
  };
}
