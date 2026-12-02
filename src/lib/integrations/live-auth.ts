import "server-only";
/**
 * LIVE-mode authorisation for the NRR API routes.
 *
 * Same-origin request + a real Supabase session (verified with the Auth
 * server) + an active nrr_staff membership. Viewers are read-only, so every
 * NRR action (which writes analyses, campaigns or replies) needs operator,
 * admin or owner. The returned database client runs AS THE USER, so Row Level
 * Security decides which clients and records are reachable. No service-role
 * key exists in this application.
 */

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getOwnerEmail } from "@/lib/config";
import { resolveStaffAccess, type StaffLookupClient } from "@/lib/auth/resolve-access";
import type { NrrStaffRole } from "@/lib/types/database";
import { sameOrigin } from "./endpoint-guards";

/** RLS-scoped Supabase client (untyped, like the 2B data layer). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = any;

export interface LiveContext { userId: string; role: NrrStaffRole; db: Db }
export type LiveAuth = { ok: true; ctx: LiveContext } | { ok: false; reason: "unauthenticated" | "forbidden" | "read_only" };

export async function authoriseLiveRequest(req: Request): Promise<LiveAuth> {
  if (!sameOrigin(req)) return { ok: false, reason: "forbidden" };
  const db = await createSupabaseServerClient();
  const access = await resolveStaffAccess(db as unknown as StaffLookupClient, { ownerEmail: getOwnerEmail(), enforceSessionLimits: true });
  if (access.status === "unauthenticated") return { ok: false, reason: "unauthenticated" };
  if (access.status === "not_staff") return { ok: false, reason: "forbidden" };
  if (access.staff.role === "viewer") return { ok: false, reason: "read_only" };
  return { ok: true, ctx: { userId: access.staff.userId, role: access.staff.role, db } };
}
