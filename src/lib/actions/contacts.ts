"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { normaliseEmail, isValidEmail, parseUkDate } from "@/lib/contacts/normalise";
import { importBatchSchema } from "@/lib/contacts/validate";
import { ELIGIBILITY_STATUSES, PERMISSION_BASES, SUPPRESSION_REASONS } from "@/lib/contacts/eligibility";
import { compactFilters, segmentFiltersSchema } from "@/lib/contacts/segments";
import { MAX_FILE_BYTES, MAX_ROWS } from "@/lib/contacts/fields";

/*
 * Server Actions for customer databases (LIVE mode only).
 * Every action: verifies the session + active staff membership, refuses
 * read-only roles for writes, re-validates input, and runs as the user so
 * Row Level Security (and the database triggers) have the final say.
 * Nothing here logs, emails or forwards customer data anywhere.
 */

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };

const fail = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message });

type Access = { ok: true; isAdmin: boolean } | { ok: false; code: string; message: string };

async function authorise(write: boolean): Promise<Access> {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (write && !canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  return { ok: true, isAdmin: access.staff.role === "owner" || access.staff.role === "admin" };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  return createSupabaseServerClient();
}

/** Database messages raised by our own triggers are safe to show; others are not. */
function dbFail(error: { code?: string; message?: string } | null, fallback: string): { ok: false; code: string; message: string } {
  if (error?.code === "42501") return fail("forbidden", error.message && !error.message.includes("row-level security") ? error.message : "You don't have permission to do that.");
  if (error?.code === "P0001" && error.message) return fail("invalid", error.message);
  if (error?.code === "23505") return fail("invalid", "That already exists.");
  return fail("error", fallback);
}

const uuid = z.string().refine(isUuid, "Invalid id");

/* ------------------------------------------------------------------ import */

export async function matchContactsAction(clientId: unknown, emails: unknown): Promise<ActionResult<{ existing: string[]; suppressed: { email: string; reason: string }[] }>> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  const parsed = z.object({ clientId: uuid, emails: z.array(z.string().max(254)).max(MAX_ROWS) }).safeParse({ clientId, emails });
  if (!parsed.success) return fail("invalid", "Invalid request.");
  const list = [...new Set(parsed.data.emails.map(normaliseEmail).filter(isValidEmail))];
  if (list.length === 0) return { ok: true, data: { existing: [], suppressed: [] } };
  const { data, error } = await (await db()).rpc("nrr_match_contacts", { p_client_id: parsed.data.clientId, p_emails: list });
  if (error) return dbFail(error, "Couldn't check for existing contacts.");
  const rows = data as { email: string; contact_exists: boolean; suppression_reason: string | null }[];
  return {
    ok: true,
    data: {
      existing: rows.filter((r) => r.contact_exists).map((r) => r.email),
      suppressed: rows.filter((r) => r.suppression_reason).map((r) => ({ email: r.email, reason: r.suppression_reason! })),
    },
  };
}

const startImportSchema = z.object({
  clientId: uuid,
  fileName: z.string().trim().min(1).max(255),
  fileSize: z.number().int().min(1).max(MAX_FILE_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  columnMapping: z.record(z.string().max(200), z.string().max(40)).refine((m) => Object.keys(m).length <= 100),
  existingStrategy: z.enum(["skip", "fill_blanks"]),
  includeReviewRows: z.boolean(),
  counts: z.object({
    total: z.number().int().min(0).max(MAX_ROWS),
    valid: z.number().int().min(0),
    review: z.number().int().min(0),
    rejected: z.number().int().min(0),
    duplicate: z.number().int().min(0),
  }),
  // Row numbers, field keys and issue codes only.
  issues: z.array(z.object({ row: z.number().int(), field: z.string().max(40), code: z.string().max(40) }).strict()).max(2000),
});

export async function startImportAction(input: unknown): Promise<ActionResult<{ importId: string }>> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  const parsed = startImportSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Invalid import details.");
  const p = parsed.data;
  const supabase = await db();
  const id = crypto.randomUUID();
  const { error } = await supabase.from("nrr_contact_imports").insert({
    id,
    client_id: p.clientId,
    file_name: p.fileName,
    file_size_bytes: p.fileSize,
    file_sha256: p.sha256,
    existing_strategy: p.existingStrategy,
    include_review_rows: p.includeReviewRows,
    column_mapping: p.columnMapping,
    total_rows: p.counts.total,
    valid_rows: p.counts.valid,
    review_rows: p.counts.review,
    rejected_rows: p.counts.rejected,
    duplicate_in_file_rows: p.counts.duplicate,
    issues: p.issues,
  });
  if (error) return dbFail(error, "Couldn't start the import.");
  return { ok: true, data: { importId: id } };
}

export async function previousImportOfFileAction(clientId: unknown, sha256: unknown): Promise<ActionResult<{ importedAt: string | null }>> {
  const auth = await authorise(false);
  if (!auth.ok) return auth;
  if (typeof clientId !== "string" || !isUuid(clientId) || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    return fail("invalid", "Invalid request.");
  }
  const { data } = await (await db())
    .from("nrr_contact_imports")
    .select("completed_at")
    .eq("client_id", clientId)
    .eq("file_sha256", sha256)
    .eq("status", "completed")
    .order("completed_at", { ascending: false })
    .limit(1);
  return { ok: true, data: { importedAt: data?.[0]?.completed_at ?? null } };
}

export async function importBatchAction(importId: unknown, rows: unknown): Promise<ActionResult<{ created: number; updated: number; skipped_existing: number; suppressions_added: number }>> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (typeof importId !== "string" || !isUuid(importId)) return fail("invalid", "Invalid import.");
  const parsed = importBatchSchema.safeParse(rows);
  if (!parsed.success) return fail("invalid", "Some rows failed server-side validation. Nothing from this batch was saved.");
  const { data, error } = await (await db()).rpc("nrr_import_contacts_batch", { p_import_id: importId, p_rows: parsed.data });
  if (error) return dbFail(error, "This batch couldn't be saved.");
  return { ok: true, data };
}

export async function finishImportAction(importId: unknown, status: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  const parsed = z.object({ importId: uuid, status: z.enum(["completed", "cancelled", "failed"]) }).safeParse({ importId, status });
  if (!parsed.success) return fail("invalid", "Invalid request.");
  const { error } = await (await db())
    .from("nrr_contact_imports")
    .update({ status: parsed.data.status })
    .eq("id", parsed.data.importId)
    .eq("status", "in_progress");
  if (error) return dbFail(error, "Couldn't finish the import.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

/* ---------------------------------------------------------------- contacts */

const optText = (max: number) =>
  z.string().trim().max(max).transform((v) => v || null).nullable().optional().transform((v) => v ?? null);
const optDate = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (!v) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !parseUkDate(v).ok) {
      ctx.addIssue({ code: "custom", message: "Enter a valid past date" });
      return z.NEVER;
    }
    return v;
  });
const optBool = z.boolean().nullable();

const detailsSchema = z
  .object({
    first_name: optText(100),
    last_name: optText(100),
    customer_reference: optText(100),
    phone: optText(40),
    previous_service: optText(200),
    previous_category: optText(120),
    customer_type: optText(60),
    last_purchase_date: optDate,
    notes: optText(2000),
  })
  .strict();

export async function updateContactDetailsAction(contactId: unknown, input: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  const parsed = detailsSchema.safeParse(input);
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid contact.");
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Some details are invalid.");
  // Only these columns can be changed here: client and email are never sent.
  const { data, error } = await (await db()).from("nrr_contacts").update(parsed.data).eq("id", contactId).select("id");
  if (error) return dbFail(error, "Couldn't save the contact.");
  if (!data?.length) return fail("forbidden", "You don't have permission to edit this contact.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

const evidenceSchema = z
  .object({
    eligibility_status: z.enum(ELIGIBILITY_STATUSES),
    permission_basis: z.enum(PERMISSION_BASES),
    consent_date: optDate,
    consent_source: optText(300),
    evidence_reference: optText(300),
    marketing_preference: optText(300),
    opt_out_offered: optBool,
    opt_out_exercised: optBool,
    similar_products: optBool,
    eligibility_notes: optText(2000),
  })
  .strict();

export async function updateEligibilityAction(contactId: unknown, input: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid contact.");
  const parsed = evidenceSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Some evidence details are invalid.");
  if (parsed.data.eligibility_status === "verified_eligible" && !auth.isAdmin) {
    return fail("forbidden", "Only an owner or admin can verify marketing eligibility.");
  }
  const { data, error } = await (await db()).from("nrr_contacts").update(parsed.data).eq("id", contactId).select("id");
  if (error) return dbFail(error, "Couldn't save the eligibility review.");
  if (!data?.length) return fail("forbidden", "You don't have permission to edit this contact.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

export async function updateFollowupsAction(contactId: unknown, input: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid contact.");
  const parsed = z
    .object({
      followups_stopped: z.boolean(),
      followups_stopped_reason: optText(500),
      engagement_status: z.enum(["unknown", "engaged", "not_engaged"]),
    })
    .strict()
    .safeParse(input);
  if (!parsed.success) return fail("invalid", "Invalid follow-up details.");
  const { data, error } = await (await db()).from("nrr_contacts").update(parsed.data).eq("id", contactId).select("id");
  if (error) return dbFail(error, "Couldn't save follow-up settings.");
  if (!data?.length) return fail("forbidden", "You don't have permission to edit this contact.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

/** Record a KNOWN past marketing contact or reply reported by the client. Never invented. */
export async function recordContactHistoryAction(contactId: unknown, input: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid contact.");
  const parsed = z
    .object({
      kind: z.enum(["marketing_contact_recorded", "reply_recorded", "note"]),
      date: optDate,
      campaign_reference: optText(200),
      summary: z.string().trim().min(3).max(500),
    })
    .strict()
    .safeParse(input);
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Invalid history entry.");
  const p = parsed.data;
  if (p.kind !== "note" && !p.date) return fail("invalid", "Enter the date this happened.");
  const supabase = await db();
  const { data: contact } = await supabase
    .from("nrr_contacts")
    .select("id, client_id, last_marketing_contact_at, last_reply_at")
    .eq("id", contactId)
    .maybeSingle();
  if (!contact) return fail("not_found", "Contact not found.");
  const access = await getStaffAccess();
  const actorId = access.status === "staff" ? access.staff.userId : null;
  const { error } = await supabase.from("nrr_contact_events").insert({
    client_id: contact.client_id,
    contact_id: contact.id,
    event_type: p.kind,
    summary: p.date ? `${p.summary} (${p.date})` : p.summary,
    campaign_reference: p.campaign_reference,
    source: "manual",
    actor_id: actorId,
    actor_name: access.status === "staff" ? access.staff.fullName : null,
  });
  if (error) return dbFail(error, "Couldn't record this history entry.");
  // Keep the "last contact" fields current, only ever moving them forward.
  const patch: Record<string, string> = {};
  if (p.kind === "marketing_contact_recorded" && p.date && (!contact.last_marketing_contact_at || p.date > contact.last_marketing_contact_at)) {
    patch.last_marketing_contact_at = p.date;
    if (p.campaign_reference) patch.last_campaign_reference = p.campaign_reference;
  }
  if (p.kind === "reply_recorded" && p.date && (!contact.last_reply_at || p.date > contact.last_reply_at)) patch.last_reply_at = p.date;
  if (Object.keys(patch).length) await supabase.from("nrr_contacts").update(patch).eq("id", contact.id);
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

/* ------------------------------------------------------------- suppression */

export async function addSuppressionAction(contactId: unknown, input: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid contact.");
  const parsed = z.object({ reason: z.enum(SUPPRESSION_REASONS), notes: optText(1000) }).strict().safeParse(input);
  if (!parsed.success) return fail("invalid", "Choose a suppression reason.");
  const supabase = await db();
  const { data: contact } = await supabase.from("nrr_contacts").select("client_id, email").eq("id", contactId).maybeSingle();
  if (!contact) return fail("not_found", "Contact not found.");
  const { error } = await supabase.from("nrr_contact_suppressions").insert({
    client_id: contact.client_id,
    email: contact.email,
    reason: parsed.data.reason,
    notes: parsed.data.notes,
    source: "manual",
  });
  if (error) return dbFail(error, "Couldn't suppress this contact.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

export async function liftSuppressionAction(suppressionId: unknown, reason: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (!auth.isAdmin) return fail("forbidden", "Only an owner or admin can lift a suppression.");
  if (typeof suppressionId !== "string" || !isUuid(suppressionId)) return fail("invalid", "Invalid suppression.");
  const parsed = z.string().trim().min(10, "Explain why in at least 10 characters.").max(1000).safeParse(reason);
  if (!parsed.success) return fail("invalid", parsed.error.issues[0].message);
  const { data, error } = await (await db())
    .from("nrr_contact_suppressions")
    .update({ lift_reason: parsed.data })
    .eq("id", suppressionId)
    .is("lifted_at", null)
    .select("id");
  if (error) return dbFail(error, "Couldn't lift this suppression.");
  if (!data?.length) return fail("not_found", "This suppression no longer exists or was already lifted.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}

/* ---------------------------------------------------------------- segments */

export async function previewSegmentAction(clientId: unknown, filters: unknown): Promise<ActionResult<{ total: number; eligible: number }>> {
  const auth = await authorise(false);
  if (!auth.ok) return auth;
  const parsed = z.object({ clientId: uuid, filters: segmentFiltersSchema }).safeParse({ clientId, filters });
  if (!parsed.success) return fail("invalid", "Invalid filters.");
  const { data, error } = await (await db()).rpc("nrr_segment_preview", {
    p_client_id: parsed.data.clientId,
    p_filters: compactFilters(parsed.data.filters),
  });
  if (error) return dbFail(error, "Couldn't count this segment.");
  return { ok: true, data };
}

export async function saveSegmentAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      clientId: uuid,
      name: z.string().trim().min(2, "Name the segment (at least 2 characters).").max(80),
      description: optText(500),
      filters: segmentFiltersSchema,
    })
    .strict()
    .safeParse(input);
  if (!parsed.success) return fail("invalid", parsed.error.issues[0]?.message ?? "Invalid segment.");
  const id = crypto.randomUUID();
  const { error } = await (await db()).from("nrr_segments").insert({
    id,
    client_id: parsed.data.clientId,
    name: parsed.data.name,
    description: parsed.data.description,
    filters: compactFilters(parsed.data.filters),
  });
  if (error?.code === "23505") return fail("invalid", "A segment with that name already exists for this client.");
  if (error) return dbFail(error, "Couldn't save the segment.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: { id } };
}

export async function archiveSegmentAction(segmentId: unknown): Promise<ActionResult> {
  const auth = await authorise(true);
  if (!auth.ok) return auth;
  if (typeof segmentId !== "string" || !isUuid(segmentId)) return fail("invalid", "Invalid segment.");
  const { data, error } = await (await db())
    .from("nrr_segments")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", segmentId)
    .is("archived_at", null)
    .select("id");
  if (error) return dbFail(error, "Couldn't archive the segment.");
  if (!data?.length) return fail("forbidden", "You don't have permission to archive this segment.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: undefined };
}
