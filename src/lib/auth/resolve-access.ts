import type { NrrStaffRole } from "@/lib/types/database";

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
  auth: { getUser(): Promise<{ data: { user: { id: string; email?: string | null } | null }; error: unknown }> };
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
}

/**
 * A Supabase Auth account alone grants nothing: the user must have an ACTIVE
 * row in nrr_staff. (RLS lets a user read only their own membership row.)
 * In single-owner mode the account must also be the configured owner.
 */
export async function resolveStaffAccess(client: StaffLookupClient, options: AccessOptions = {}): Promise<StaffAccess> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return { status: "unauthenticated" };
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
