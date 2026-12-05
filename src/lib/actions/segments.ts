"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isMissingSchema, loadSegmentationContacts } from "@/lib/data/segments";
import { membersFor, OPPORTUNITIES, parseRule, type SegmentRule } from "@/lib/segmentation/engine";

/*
 * Server Actions for Phase 6 segments (LIVE mode only). Every action checks
 * the session and staff role, re-validates input, recomputes membership on
 * the server from the stored records (never from the browser) and writes as
 * the user, so Row Level Security and the database triggers have the final
 * say. Membership never changes anyone's eligibility.
 */

export type SegmentActionResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

async function authorise(): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (!canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  return { ok: true };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string) {
  if (isMissingSchema(error)) return fail("not_ready", "Segments need the Phase 6 database update, which hasn't been applied yet.");
  if (error?.code === "42501") return fail("forbidden", "You don't have permission to do that.");
  if (error?.code === "P0001" && error.message) return fail("invalid", error.message);
  if (error?.code === "23505") return fail("invalid", "A segment with that name already exists for this client.");
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Recompute a rule's members from the client's current records and store them. */
async function recalculate(supabase: Db, segmentId: string, clientId: string, rule: SegmentRule) {
  const contacts = await loadSegmentationContacts(supabase, clientId);
  if (contacts === "not_ready") return { error: { code: "42883" } as { code: string }, data: null };
  const members = membersFor(contacts, rule).map((m) => ({ contact_id: m.contactId, values: m.values }));
  return supabase.rpc("nrr_segment_apply_membership", { p_segment_id: segmentId, p_members: members });
}

const uuid = z.string().refine(isUuid, "Invalid id");
const name = z.string().trim().min(2, "Name the segment (at least 2 characters).").max(80);
const description = z.string().trim().max(500).nullable().optional().transform((v) => (v ? v : null));
const opportunity = z.enum(Object.keys(OPPORTUNITIES) as [keyof typeof OPPORTUNITIES]).nullable().optional();

export interface MembershipChange { members: number; added: number; removed: number; excluded: number }

export async function createSegmentAction(input: unknown): Promise<SegmentActionResult<{ id: string; change: MembershipChange }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ clientId: uuid, name, description, opportunity, rule: z.unknown() }).strict().safeParse(input);
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Invalid segment.");
  const rule = parseRule(parsed.data.rule);
  if (!rule) return fail("invalid", "The grouping rule isn't valid.");
  const supabase = await createSupabaseServerClient();
  const id = crypto.randomUUID();
  const { error } = await (supabase as Db).from("nrr_segments").insert({
    id, client_id: parsed.data.clientId, name: parsed.data.name, description: parsed.data.description,
    kind: "membership", rule, opportunity: parsed.data.opportunity ?? null,
  });
  if (error) return dbFail(error, "Couldn't save the segment.");
  const r = await recalculate(supabase, id, parsed.data.clientId, rule);
  if (r.error) {
    // Don't leave an empty segment behind.
    await (supabase as Db).from("nrr_segments").update({ archived_at: new Date().toISOString() }).eq("id", id);
    return dbFail(r.error, "Couldn't calculate the segment's members. Nothing was saved.");
  }
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: { id, change: r.data as MembershipChange } };
}

export async function recalculateSegmentAction(segmentId: unknown): Promise<SegmentActionResult<MembershipChange>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof segmentId !== "string" || !isUuid(segmentId)) return fail("invalid", "Invalid segment.");
  const supabase = await createSupabaseServerClient();
  const { data: seg, error } = await (supabase as Db).from("nrr_segments").select("id, client_id, kind, rule, archived_at").eq("id", segmentId).maybeSingle();
  if (error) return dbFail(error, "Couldn't load the segment.");
  const rule = parseRule(seg?.rule);
  if (!seg || seg.kind !== "membership" || seg.archived_at || !rule) return fail("not_found", "That segment wasn't found or can't be recalculated.");
  const r = await recalculate(supabase, seg.id, seg.client_id, rule);
  if (r.error) return dbFail(r.error, "Couldn't recalculate the segment.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: r.data as MembershipChange };
}

export async function updateSegmentAction(input: unknown): Promise<SegmentActionResult<{ change: MembershipChange | null }>> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({ segmentId: uuid, name, description, rule: z.unknown().optional() }).strict().safeParse(input);
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Invalid segment.");
  const rule = parsed.data.rule === undefined ? null : parseRule(parsed.data.rule);
  if (parsed.data.rule !== undefined && !rule) return fail("invalid", "The grouping rule isn't valid.");
  const supabase = await createSupabaseServerClient();
  const { data: seg, error: loadError } = await (supabase as Db).from("nrr_segments").select("id, client_id, kind, archived_at").eq("id", parsed.data.segmentId).maybeSingle();
  if (loadError) return dbFail(loadError, "Couldn't load the segment.");
  if (!seg || seg.kind !== "membership" || seg.archived_at) return fail("not_found", "That segment wasn't found.");
  const { data, error } = await (supabase as Db).from("nrr_segments")
    .update({ name: parsed.data.name, description: parsed.data.description, ...(rule ? { rule } : {}) })
    .eq("id", seg.id).select("id");
  if (error) return dbFail(error, "Couldn't save the segment.");
  if (!data?.length) return fail("forbidden", "You don't have permission to change this segment.");
  let change: MembershipChange | null = null;
  if (rule) {
    const r = await recalculate(supabase, seg.id, seg.client_id, rule);
    if (r.error) return dbFail(r.error, "The rule was saved, but the members couldn't be recalculated. Use Recalculate to try again.");
    change = r.data as MembershipChange;
  }
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: { change } };
}

export async function setMemberExclusionAction(input: unknown): Promise<SegmentActionResult> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  const parsed = z.object({
    segmentId: uuid, contactId: uuid, exclude: z.boolean(),
    reason: z.string().trim().max(300).optional(),
  }).strict().safeParse(input);
  if (!parsed.success) return fail("invalid", "Invalid request.");
  const { exclude, reason } = parsed.data;
  if (exclude && (!reason || reason.length < 3)) return fail("invalid", "Give a short reason for excluding this record (at least 3 characters).");
  const supabase = await createSupabaseServerClient();
  const { data, error } = await (supabase as Db).from("nrr_segment_members")
    .update(exclude ? { excluded_at: new Date().toISOString(), exclusion_reason: reason } : { excluded_at: null, exclusion_reason: null })
    .eq("segment_id", parsed.data.segmentId).eq("contact_id", parsed.data.contactId).select("contact_id");
  if (error) return dbFail(error, "Couldn't update this record.");
  if (!data?.length) return fail("not_found", "That record isn't in this segment, or you can't change it.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}
