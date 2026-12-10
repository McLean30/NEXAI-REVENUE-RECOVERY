"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isMissingSchema } from "@/lib/data/segments";
import { containsContactDetails } from "@/lib/integrations/contact-details";
import {
  audienceCsv, audienceKind, brevoFolderName, brevoListName, readAudienceState, uniqueRecipients, writeAudienceState,
  type AudienceRecord, type AudienceRow, type BrevoSyncRecord, type CampaignAudience, type CampaignAudienceState,
} from "@/lib/segmentation/audience";
import { buildNrr05Body, callNrr05, getNrr05WebhookUrl, MAX_SYNC_RECIPIENTS } from "@/lib/integrations/nrr05-audience-sync";
import { audienceFingerprint } from "@/lib/campaigns/delivery";

/*
 * Phase 6 server actions for segment campaigns (LIVE mode only):
 *  - save an NRR 02 draft the owner has reviewed, linked to its segment;
 *  - read a campaign's audience (counts and overlaps only);
 *  - sync the reviewed audience (verified eligible members only) to the
 *    campaign's own Brevo contact list through NRR 05 (owner, after review);
 *  - or export the same audience as a CSV (optional manual fallback).
 * Nothing here sends, schedules or changes a Brevo campaign.
 */

export type CampaignActionResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

async function authorise(level: "read" | "write" | "owner") {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (level !== "read" && !canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  if (level === "owner" && access.staff.role !== "owner" && access.staff.role !== "admin") return fail("forbidden", "Only the owner can export or sync a campaign audience.");
  return { ok: true as const };
}

function dbFail(error: { code?: string; message?: string } | null, fallback: string) {
  if (isMissingSchema(error)) return fail("not_ready", "This needs the Phase 6 database update, which hasn't been applied yet.");
  if (error?.code === "42501") return fail("forbidden", "You don't have permission to do that.");
  if (error?.code === "P0001" && error.message) return fail("invalid", error.message);
  return fail("error", fallback);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const uuid = z.string().refine(isUuid, "Invalid id");
const line = (max: number) => z.string().trim().max(max);

const saveSchema = z.object({
  clientId: uuid,
  analysisId: uuid,
  segmentId: uuid,
  brandTone: line(1000).min(1),
  strategy: line(3000).min(1),
  campaign: z.object({
    campaign_name: line(200).min(1),
    subject_lines: z.array(line(200).min(1)).min(1).max(10),
    email_body: z.string().trim().min(1).max(10000),
    follow_up_email: z.string().trim().max(10000).nullable(),
    call_to_action: line(500),
    warnings: z.array(line(1000)).max(20),
  }).strict(),
}).strict();

/** Save one reviewed NRR 02 draft, permanently linked to its segment. */
export async function saveSegmentCampaignAction(input: unknown): Promise<CampaignActionResult<{ id: string }>> {
  const auth = await authorise("write");
  if (!auth.ok) return auth;
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", "The draft is incomplete or too long to save.");
  const { clientId, analysisId, segmentId, brandTone, strategy, campaign: c } = parsed.data;
  if ([brandTone, strategy].some(containsContactDetails)) return fail("invalid", "Remove email addresses and telephone numbers from the brand tone and strategy.");
  const supabase = (await createSupabaseServerClient()) as Db;
  const [{ data: analysis }, { data: seg, error: segError }] = await Promise.all([
    supabase.from("nrr_campaign_analyses").select("id, campaign_goal").eq("id", analysisId).eq("client_id", clientId).maybeSingle(),
    supabase.from("nrr_segments").select("id, name, kind, archived_at").eq("id", segmentId).eq("client_id", clientId).maybeSingle(),
  ]);
  if (segError) return dbFail(segError, "Couldn't check the segment.");
  if (!analysis) return fail("not_found", "That analysis wasn't found for this client.");
  if (!seg || seg.kind !== "membership" || seg.archived_at) return fail("not_found", "That segment wasn't found for this client, or it has been archived.");
  const { data, error } = await supabase.from("nrr_campaigns").insert({
    client_id: clientId, analysis_id: analysisId, segment_id: seg.id, name: c.campaign_name, target_segment: seg.name.slice(0, 300),
    campaign_goal: String(analysis.campaign_goal ?? "").slice(0, 500), brand_tone: brandTone, campaign_strategy: strategy,
    subject_lines: c.subject_lines, subject: c.subject_lines[0], email_body: c.email_body, follow_up_email: c.follow_up_email ?? "",
    call_to_action: c.call_to_action, warnings: c.warnings,
  }).select("id").single();
  if (error || !data) return dbFail(error, "Couldn't save the draft. Nothing was sent.");
  revalidatePath("/campaign-studio");
  revalidatePath("/customer-databases", "layout");
  return { ok: true, data: { id: data.id } };
}

interface LoadedAudience { view: Extract<CampaignAudience, { linked: true }>; state: CampaignAudienceState; clientId: string; status: string }

async function loadAudience(supabase: Db, campaignId: string): Promise<CampaignAudience | LoadedAudience | "not_found" | { error: { code?: string } }> {
  const { data: camp, error } = await supabase.from("nrr_campaigns")
    .select("id, name, client_id, status, segment_id, audience, nrr_segments(name, archived_at)").eq("id", campaignId).maybeSingle();
  if (error) return { error };
  if (!camp) return "not_found";
  if (!camp.segment_id) return { linked: false, campaignName: camp.name };
  const [{ data: a, error: aError }, { data: client }] = await Promise.all([
    supabase.rpc("nrr_campaign_audience", { p_campaign_id: campaignId }),
    supabase.from("nrr_clients").select("business_name").eq("id", camp.client_id).maybeSingle(),
  ]);
  if (aError) return { error: aError };
  const seg = camp.nrr_segments as { name: string; archived_at: string | null } | null;
  const state = readAudienceState(camp.audience);
  const businessName = String(client?.business_name ?? "");
  const segmentName = seg?.name ?? "";
  return {
    clientId: camp.client_id, status: String(camp.status ?? ""), state,
    view: {
      linked: true, campaignName: camp.name, segmentId: camp.segment_id, segmentName, segmentArchived: !!seg?.archived_at,
      total: a.total, eligible: a.eligible, unverified: a.unverified, ineligible: a.ineligible, suppressed: a.suppressed, excluded: a.excluded,
      testInboxes: Number(a.test_inboxes) || 0,
      overlaps: (a.overlaps ?? []).map((o: Record<string, unknown>) => ({
        campaignId: o.campaign_id as string, campaignName: o.campaign_name as string, hasBrevoDraft: o.has_brevo_draft === true,
        hasSyncedAudience: o.has_synced_audience === true, total: Number(o.overlap_total) || 0, eligible: Number(o.overlap_eligible) || 0,
      })),
      lastExport: state.csvExport, lastSync: state.brevoSync,
      syncConfigured: getNrr05WebhookUrl() !== null,
      listName: state.brevoSync?.list_name ?? brevoListName({ businessName, campaignName: camp.name, segmentName, campaignId,
        testOnly: a.eligible > 0 && Number(a.test_inboxes) === Number(a.eligible) }),
      folderName: state.brevoSync?.folder_name ?? brevoFolderName(businessName),
    },
  };
}

/** Counts only (no personal data): who this campaign would reach and who is left out. */
export async function getCampaignAudienceAction(campaignId: unknown): Promise<CampaignActionResult<CampaignAudience>> {
  const auth = await authorise("read");
  if (!auth.ok) return auth;
  if (typeof campaignId !== "string" || !isUuid(campaignId)) return fail("invalid", "Invalid campaign.");
  const r = await loadAudience((await createSupabaseServerClient()) as Db, campaignId);
  if (r === "not_found") return fail("not_found", "That campaign wasn't found.");
  if ("error" in r) return dbFail(r.error, "Couldn't load the audience.");
  return { ok: true, data: "view" in r ? r.view : r };
}

const reviewSchema = z.object({ campaignId: uuid, skipCampaignIds: z.array(uuid).max(50), confirmed: z.literal(true) }).strict();

/**
 * The reviewed recipients: ONLY members who are verified eligible right now
 * (never unverified, ineligible, suppressed or excluded records), one per email
 * address, optionally without people in the chosen overlapping campaigns.
 */
async function reviewedRecipients(input: unknown, verb: string): Promise<
  | { ok: true; supabase: Db; loaded: LoadedAudience; recipients: AudienceRow[]; skipped: number; skipIds: string[]; campaignId: string }
  | { ok: false; code: string; message: string }
> {
  const auth = await authorise("owner");
  if (!auth.ok) return auth;
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) return fail("invalid", `Confirm that you have reviewed the audience before you ${verb} it.`);
  const supabase = (await createSupabaseServerClient()) as Db;
  const loaded = await loadAudience(supabase, parsed.data.campaignId);
  if (loaded === "not_found") return fail("not_found", "That campaign wasn't found.");
  if ("error" in loaded) return dbFail(loaded.error, "Couldn't load the audience.");
  if (!("view" in loaded)) return fail("invalid", "This campaign isn't linked to a segment, so it has no reviewed audience. The whole database is never used.");
  if (loaded.status !== "draft") return fail("invalid", "Only a draft campaign's audience can be prepared.");
  const { data: rows, error } = await supabase.rpc("nrr_campaign_audience_export", { p_campaign_id: parsed.data.campaignId, p_skip_campaign_ids: parsed.data.skipCampaignIds });
  if (error) return dbFail(error, "Couldn't prepare the audience.");
  const { recipients } = uniqueRecipients((rows ?? []) as AudienceRow[]);
  if (recipients.length === 0) return fail("empty", `No member of this segment is eligible for marketing right now, so there is nobody to ${verb}. Check Marketing eligibility first.`);
  const kind = audienceKind(recipients);
  if (kind.kind === "mixed") {
    return fail("mixed_audience", `This audience mixes ${kind.tests} controlled test inbox${kind.tests === 1 ? "" : "es"} with ${kind.customers} real customer${kind.customers === 1 ? "" : "s"}. Test inboxes are for test campaigns only: change one group's marketing status first. Nothing was ${verb === "sync" ? "synced" : "exported"}.`);
  }
  return { ok: true, supabase, loaded, recipients, skipped: parsed.data.skipCampaignIds.length, skipIds: [...parsed.data.skipCampaignIds], campaignId: parsed.data.campaignId };
}

/**
 * Owner only, optional fallback. The reviewed audience as CSV (EMAIL,
 * FIRSTNAME, LASTNAME) for a manual Brevo list import. Records counts only.
 */
export async function exportCampaignAudienceAction(input: unknown): Promise<CampaignActionResult<{ csv: string; recipients: number; fileName: string }>> {
  const r = await reviewedRecipients(input, "export");
  if (!r.ok) return r;
  const { view, state } = r.loaded;
  const record: AudienceRecord = {
    exported_at: new Date().toISOString(), segment_id: view.segmentId, segment_name: view.segmentName.slice(0, 80),
    recipients: r.recipients.length, segment_total: view.total, eligible_now: view.eligible,
    left_out_overlap: Math.max(0, view.eligible - r.recipients.length), skipped_campaigns: r.skipped,
  };
  const { error: saveError } = await r.supabase.from("nrr_campaigns").update({ audience: writeAudienceState({ ...state, csvExport: record }) }).eq("id", r.campaignId);
  if (saveError) return dbFail(saveError, "The audience couldn't be recorded on the campaign, so it wasn't exported.");
  revalidatePath("/campaign-studio");
  const safeName = view.campaignName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "campaign";
  return { ok: true, data: { csv: audienceCsv(r.recipients), recipients: r.recipients.length, fileName: `${safeName}-reviewed-audience.csv` } };
}

const SYNC_ERRORS: Record<string, string> = {
  not_configured: "Automatic Brevo audience sync isn't connected yet. Nothing was sent. Use the CSV export instead.",
  rejected: "Make.com rejected the audience sync. Nothing was recorded; check the NRR 05 scenario.",
  rate_limited: "Make.com is busy. Try again in a minute.",
  unavailable: "Make.com couldn't be reached. Try again shortly.",
  timeout: "Make.com didn't answer in time, so nothing was recorded. Check Brevo, then try again: a retry reuses this campaign's list rather than creating another.",
  incomplete_response: "Make.com didn't confirm which Brevo list it used, so nothing was recorded. Check Brevo before trying again.",
  invalid_response: "Make.com sent an unexpected answer, so nothing was recorded. Check Brevo before trying again.",
};

/**
 * Owner only, after review. Sends this campaign's reviewed recipients to NRR 05,
 * which fills the campaign's OWN Brevo list (created on the first sync, replaced
 * on later ones). Records the list id on the campaign. Never sends or schedules.
 */
export async function syncCampaignAudienceAction(input: unknown): Promise<CampaignActionResult<{ recipients: number; listId: number; listName: string }>> {
  const r = await reviewedRecipients(input, "sync");
  if (!r.ok) return r;
  if (!getNrr05WebhookUrl()) return fail("not_configured", SYNC_ERRORS.not_configured);
  if (r.recipients.length > MAX_SYNC_RECIPIENTS) return fail("too_large", `This audience has more than ${MAX_SYNC_RECIPIENTS.toLocaleString("en-GB")} recipients. Split the segment first.`);
  const { view, state, clientId } = r.loaded;
  const previous = state.brevoSync;
  const syncId = crypto.randomUUID();
  const body = buildNrr05Body({
    syncId, brevoListId: previous?.list_id ?? null, listName: view.listName, folderName: view.folderName,
    clientId, campaignId: r.campaignId, segmentId: view.segmentId, recipients: r.recipients,
  });
  const result = await callNrr05(body);
  if (!result.ok) return fail(result.code, SYNC_ERRORS[result.code] ?? SYNC_ERRORS.invalid_response);
  const record: BrevoSyncRecord = {
    sync_id: syncId, synced_at: new Date().toISOString(), segment_id: view.segmentId, segment_name: view.segmentName.slice(0, 80),
    list_id: result.data.brevoListId, list_name: (result.data.listName ?? view.listName).slice(0, 200), folder_name: view.folderName,
    recipients: r.recipients.length, segment_total: view.total, eligible_now: view.eligible,
    left_out_overlap: Math.max(0, view.eligible - r.recipients.length), skipped_campaigns: r.skipped,
    contacts_received: result.data.contactsReceived,
    recipients_sha256: audienceFingerprint(r.recipients),
    skip_campaign_ids: r.skipIds.slice(0, 50),
  };
  // Record only if nobody else recorded a different list for this campaign meanwhile.
  let update = r.supabase.from("nrr_campaigns").update({ audience: writeAudienceState({ ...state, brevoSync: record }) }).eq("id", r.campaignId);
  update = previous ? update.eq("audience->brevo_sync->>list_id", String(previous.list_id)) : update.is("audience->brevo_sync", null);
  const { data: saved, error: saveError } = await update.select("id");
  const listRef = `Brevo list ${record.list_id} (“${record.list_name}”)`;
  if (saveError?.code === "23505") return fail("list_in_use", `${listRef} already belongs to another campaign, so it wasn't recorded here. Check Brevo: each campaign needs its own list.`);
  if (saveError) return dbFail(saveError, `${listRef} was prepared in Brevo but couldn't be recorded here. Don't sync again until it has been checked.`);
  if (!saved?.length) return fail("conflict", `Another sync changed this campaign's audience at the same time. ${listRef} was prepared; check Brevo for a duplicate list before syncing again.`);
  revalidatePath("/campaign-studio");
  return { ok: true, data: { recipients: record.recipients, listId: record.list_id, listName: record.list_name } };
}
