"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { normalisePhone, parseMoneyToPence, parseUkDate, smsNumberFor } from "@/lib/contacts/normalise";
import { normalisePostcode } from "@/lib/contacts/validate";
import { SUPPRESSION_REASONS } from "@/lib/contacts/eligibility";

/*
 * Channel details for one customer: mobile number, preferred channel,
 * SMS marketing eligibility (owner/admin only to verify, with evidence),
 * SMS opt-outs, location, service and value. Runs as the signed-in user so
 * Row Level Security and the database guards have the final say.
 * Nothing here sends an SMS or an email.
 */

type Result = { ok: true } | { ok: false; code: string; message: string };
const fail = (code: string, message: string): Result => ({ ok: false, code, message });

async function authorise(): Promise<{ ok: true; isAdmin: boolean } | { ok: false; code: string; message: string }> {
  if (!IS_LIVE_MODE) return { ok: false, code: "error", message: "Supabase is not configured." };
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return { ok: false, code: "unauthenticated", message: "Your session has expired. Please sign in again." };
  if (access.status === "not_staff") return { ok: false, code: "forbidden", message: "Your account doesn't have access to Revenue Recovery." };
  if (!canEditClients(access.staff.role)) return { ok: false, code: "forbidden", message: "Your role is read-only." };
  return { ok: true, isAdmin: access.staff.role === "owner" || access.staff.role === "admin" };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string): Result {
  if (error?.code === "42501") return fail("forbidden", error.message && !error.message.includes("row-level security") ? error.message : "You don't have permission to do that.");
  if (error?.code === "P0001" && error.message) return fail("invalid", error.message);
  if (error?.code === "23505") return fail("invalid", "That already exists.");
  if (error?.code === "23514") return fail("invalid", "One of the values isn't allowed.");
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function db(): Promise<any> {
  return createSupabaseServerClient();
}

const optText = (max: number) => z.string().trim().max(max).transform((v) => (v ? v : null)).nullable().optional();

const detailsSchema = z
  .object({
    mobile: z.string().trim().max(40).optional(),
    preferredChannel: z.enum(["", "email", "sms", "phone", "none"]).optional(),
    postcode: z.string().trim().max(12).optional(),
    nextServiceDue: z.string().trim().max(20).optional(),
    lastCompletedService: optText(200),
    historicalValue: z.string().trim().max(20).optional(),
  })
  .strict();

/** Save channel and service details. Blank clears a value; nothing is guessed. */
export async function updateChannelDetailsAction(contactId: unknown, input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid customer.");
  const parsed = detailsSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Check the details and try again.");
  const d = parsed.data;
  const patch: Record<string, unknown> = {};
  if (d.mobile !== undefined) {
    if (!d.mobile) patch.mobile_e164 = null;
    else {
      const p = normalisePhone(d.mobile);
      if (!p.ok || !p.value) return fail("invalid", "That mobile number isn't recognised.");
      if (p.kind === "uk_landline") return fail("invalid", "That's a landline, not a mobile. Add it as the telephone number instead.");
      patch.mobile_e164 = p.value;
    }
  }
  if (d.preferredChannel !== undefined) patch.preferred_channel = d.preferredChannel || null;
  if (d.postcode !== undefined) {
    const pc = d.postcode ? normalisePostcode(d.postcode) : null;
    if (d.postcode && !pc) return fail("invalid", "That postcode isn't recognised.");
    patch.postcode = pc;
  }
  if (d.nextServiceDue !== undefined) {
    if (!d.nextServiceDue) patch.next_service_due = null;
    else {
      const p = parseUkDate(d.nextServiceDue, new Date(Date.UTC(9999, 0, 1)));
      if (!p.ok) return fail("invalid", "The next service date isn't recognised.");
      patch.next_service_due = p.value;
    }
  }
  if (d.lastCompletedService !== undefined) patch.last_completed_service = d.lastCompletedService;
  if (d.historicalValue !== undefined) {
    if (!d.historicalValue) patch.historical_value_pence = null;
    else {
      const pence = parseMoneyToPence(d.historicalValue);
      if (pence === null) return fail("invalid", "Enter the customer value in pounds, e.g. 1250.00.");
      patch.historical_value_pence = pence;
    }
  }
  if (Object.keys(patch).length === 0) return { ok: true };
  const { data, error } = await (await db()).from("nrr_contacts").update(patch).eq("id", contactId).select("id");
  if (error) return dbFail(error, "Couldn't save these details.");
  if (!data?.length) return fail("not_found", "Customer not found.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true };
}

const smsStatusSchema = z
  .object({
    status: z.enum(["pending_review", "verified_eligible", "ineligible"]),
    consentDate: z.string().trim().max(20).optional(),
    consentSource: optText(300),
    evidenceReference: optText(300),
  })
  .strict();

/**
 * SMS marketing eligibility. Verifying needs an owner/admin and evidence
 * (the database enforces both). A mobile number alone is never enough.
 */
export async function setSmsEligibilityAction(contactId: unknown, input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid customer.");
  const parsed = smsStatusSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "Choose an SMS status.");
  const d = parsed.data;
  if (d.status === "verified_eligible" && !auth.isAdmin) return fail("forbidden", "Only an owner or admin can confirm SMS marketing eligibility.");
  let consentDate: string | null | undefined;
  if (d.consentDate !== undefined) {
    if (!d.consentDate) consentDate = null;
    else {
      const p = parseUkDate(d.consentDate);
      if (!p.ok) return fail("invalid", "The consent date isn't recognised (it can't be in the future).");
      consentDate = p.value;
    }
  }
  if (d.status === "verified_eligible" && !consentDate && !d.consentSource && !d.evidenceReference) {
    return fail("invalid", "Record the SMS consent date, source or evidence reference first.");
  }
  const supabase = await db();
  const { data: contact } = await supabase.from("nrr_contacts").select("id, client_id, mobile_e164, phone").eq("id", contactId).maybeSingle();
  if (!contact) return fail("not_found", "Customer not found.");
  if (d.status === "verified_eligible") {
    const num = smsNumberFor(contact);
    if (!num) return fail("invalid", "Add a mobile number first.");
    const { data: supp } = await supabase
      .from("nrr_contact_suppressions").select("id").eq("client_id", contact.client_id).eq("phone_e164", num).is("lifted_at", null).limit(1);
    if (supp?.length) return fail("invalid", "This mobile has opted out of SMS. The opt-out must be lifted by an owner or admin first.");
  }
  const patch: Record<string, unknown> = { sms_eligibility_status: d.status };
  if (consentDate !== undefined) patch.sms_consent_date = consentDate;
  if (d.consentSource !== undefined) patch.sms_consent_source = d.consentSource;
  if (d.evidenceReference !== undefined) patch.sms_evidence_reference = d.evidenceReference;
  const { error } = await supabase.from("nrr_contacts").update(patch).eq("id", contactId);
  if (error) return dbFail(error, "Couldn't change the SMS status.");
  revalidatePath("/customer-databases", "layout");
  return { ok: true };
}

/** Record an SMS opt-out (STOP) for this customer's SMS number. Email is unaffected. */
export async function suppressSmsAction(contactId: unknown, input: unknown): Promise<Result> {
  const auth = await authorise();
  if (!auth.ok) return auth;
  if (typeof contactId !== "string" || !isUuid(contactId)) return fail("invalid", "Invalid customer.");
  const parsed = z.object({ reason: z.enum(SUPPRESSION_REASONS), notes: optText(1000) }).strict().safeParse(input);
  if (!parsed.success) return fail("invalid", "Choose a reason.");
  const supabase = await db();
  const { data: contact } = await supabase.from("nrr_contacts").select("id, client_id, mobile_e164, phone").eq("id", contactId).maybeSingle();
  if (!contact) return fail("not_found", "Customer not found.");
  const num = smsNumberFor(contact);
  if (!num) return fail("invalid", "This customer has no mobile number to suppress.");
  const { error } = await supabase.from("nrr_contact_suppressions").insert({
    client_id: contact.client_id, channel: "sms", phone_e164: num, reason: parsed.data.reason, notes: parsed.data.notes ?? null, source: "manual",
  });
  if (error) return dbFail(error, "Couldn't record the SMS opt-out.");
  await supabase.from("nrr_contacts").update({ sms_eligibility_status: "ineligible" }).eq("id", contactId);
  revalidatePath("/customer-databases", "layout");
  return { ok: true };
}
