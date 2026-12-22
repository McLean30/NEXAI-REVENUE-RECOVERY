import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getOwnerEmail } from "@/lib/config";
import type { NrrStaffRole } from "@/lib/types/database";
import { ACCESS_DENIED_PATH, SIGN_IN_PATH } from "./paths";
import { resolveStaffAccess, type StaffAccess, type StaffLookupClient, type StaffMember } from "./resolve-access";

export type { StaffAccess, StaffMember };

/**
 * Data Access Layer entry point. Verifies the session with the Supabase Auth
 * server (getUser, not just the cookie) and checks nrr_staff membership.
 * Deduplicated per request with React cache(); never cached across requests,
 * so revoking access takes effect on the next request.
 */
export const getStaffAccess = cache(async (): Promise<StaffAccess> => {
  // Always request-time: the session checks read the clock (session age, token expiry).
  await connection();
  const supabase = await createSupabaseServerClient();
  // Narrow structural type (keeps the check unit-testable with a fake client).
  return resolveStaffAccess(supabase as unknown as StaffLookupClient, { ownerEmail: getOwnerEmail(), enforceSessionLimits: true });
});

/** Use in every Server Component that loads Revenue Recovery data. */
export async function requireStaff(): Promise<StaffMember> {
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") redirect(`${SIGN_IN_PATH}?reason=required`);
  if (access.status === "not_staff") redirect(ACCESS_DENIED_PATH);
  return access.staff;
}

export function canEditClients(role: NrrStaffRole): boolean {
  return role !== "viewer";
}

/** Permanent client deletion: owner and admin only (the database checks this too). */
export function canDeleteClients(role: NrrStaffRole): boolean {
  return role === "owner" || role === "admin";
}
