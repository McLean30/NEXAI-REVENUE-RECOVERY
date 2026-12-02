import type { NrrStaffRole } from "@/lib/types/database";
import { isSessionOverLimits } from "./session-policy";

export interface StaffMember {
  userId: string;
  fullName: string;
  email: string;
  role: NrrStaffRole;
}

export type StaffAccess =
  | { status: "unauthenticated" }
  | { status: "not_staff"; email: string | null }
  | { status: "staff"; staff: StaffMember };

/** The subset of the Supabase client this check needs (keeps it testable). */
export interface StaffLookupClient {
  auth: {
    getUser(): Promise<{ data: { user: { id: string; email?: string | null } | null }; error: unknown }>;
    signOut?(options: { scope: "local" }): Promise<unknown>;
  };
  rpc?(fn: "nrr_session_check"): PromiseLike<{ data: { age_seconds: number; idle_seconds: number }[] | null; error: unknown }>;
  from(table: "nrr_staff"): {
    select(columns: string): {
      eq(column: "user_id", value: string): {
        maybeSingle(): PromiseLike<{
          data: { user_id: string; full_name: string; email: string; role: NrrStaffRole; is_active: boolean } | null;
          error: unknown;
        }>;
      };
    };
  };
}

export interface AccessOptions {
  /**
   * Single-owner mode: only this account (an active nrr_staff OWNER) gets in.
   * null = not configured, so nobody gets in (fail closed). Omit to allow any active staff.
   */
  ownerEmail?: string | null;
  /**
   * Enforce the session limits (live mode) using public.nrr_session_check, which
   * also records this request as activity. Over a limit: the session is revoked.
   */
  enforceSessionLimits?: boolean;
}

/**
 * A Supabase Auth account alone grants nothing: the user must have an ACTIVE
 * row in nrr_staff. (RLS lets a user read only their own membership row.)
 * In single-owner mode the account must also be the configured owner.
 */
export async function resolveStaffAccess(client: StaffLookupClient, options: AccessOptions = {}): Promise<StaffAccess> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return { status: "unauthenticated" };
  if (options.enforceSessionLimits) {
    if (!client.rpc) throw new Error("Unable to verify the session. Please try again.");
    const { data: rows, error: checkError } = await client.rpc("nrr_session_check");
    if (checkError) throw new Error("Unable to verify the session. Please try again.");
    const row = rows?.[0];
    if (!row) return { status: "unauthenticated" }; // session no longer exists
    if (isSessionOverLimits(row)) {
      await client.auth.signOut?.({ scope: "local" }).catch(() => undefined); // revoke in Supabase
      return { status: "unauthenticated" };
    }
  }
  if (options.ownerEmail !== undefined) {
    const email = data.user.email?.trim().toLowerCase() ?? "";
    if (!options.ownerEmail || email !== options.ownerEmail) return { status: "not_staff", email: data.user.email ?? null };
  }

  const { data: row, error: lookupError } = await client
    .from("nrr_staff")
    .select("user_id, full_name, email, role, is_active")
    .eq("user_id", data.user.id)
    .maybeSingle();
  if (lookupError) throw new Error("Unable to verify Revenue Recovery access. Please try again.");
  if (!row || !row.is_active) return { status: "not_staff", email: data.user.email ?? null };
  if (options.ownerEmail !== undefined && row.role !== "owner") return { status: "not_staff", email: data.user.email ?? null };

  return { status: "staff", staff: { userId: row.user_id, fullName: row.full_name, email: row.email, role: row.role } };
}
