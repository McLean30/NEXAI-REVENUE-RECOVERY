"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canEditClients, getStaffAccess } from "@/lib/auth/staff";
import { IS_LIVE_MODE } from "@/lib/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/data/supabase-clients";
import { isMissingSchema } from "@/lib/data/segments";
import { containsContactDetails } from "@/lib/integrations/contact-details";
import { audienceCsv, type AudienceRecord, type CampaignAudience } from "@/lib/segmentation/audience";

/*
 * Phase 6 server actions for segment campaigns (LIVE mode only):
 *  - save an NRR 02 draft the owner has reviewed, linked to its segment;
 *  - read a campaign's audience (counts and overlaps only);
 *  - export the reviewed audience (verified eligible members only) as a CSV
 *    the owner can import into a dedicated Brevo list by hand.
 * Nothing here sends, schedules or attaches recipients to a Brevo campaign.
 */

export type CampaignActionResult<T = undefined> = { ok: true; data: T } | { ok: false; code: string; message: string };
const fail = (code: string, message: string) => ({ ok: false as const, code, message });

async function authorise(level: "read" | "write" | "owner") {
  if (!IS_LIVE_MODE) return fail("error", "Supabase is not configured.");
  const access = await getStaffAccess();
  if (access.status === "unauthenticated") return fail("unauthenticated", "Your session has expired. Please sign in again.");
  if (access.status === "not_staff") return fail("forbidden", "Your account doesn't have access to Revenue Recovery.");
  if (level !== "read" && !canEditClients(access.staff.role)) return fail("forbidden", "Your role is read-only.");
  if (level === "owner" && access.staff.role !== "owner" && access.staff.role !== "admin") return fail("forbidden", "Only the owner can export a campaign audience.");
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

async function loadAudience(supabase: Db, campaignId: string): Promise<CampaignAudience | "not_found" | { error: { code?: string } }> {
  const { data: camp, error } = await supabase.from("nrr_campaigns").select("id, name, client_id, segment_id, audience, nrr_segments(name, archived_at)").eq("id", campaignId).maybeSingle();
  if (error) return { error };
  if (!camp) return "not_found";
  if (!camp.segment_id) return { linked: false, campaignName: camp.name };
  const { data: a, error: aError } = await supabase.rpc("nrr_campaign_audience", { p_campaign_id: campaignId });
  if (aError) return { error: aError };
  const seg = camp.nrr_segments as { name: string; archived_at: string | null } | null;
  return {
    linked: true, campaignName: camp.name, segmentId: camp.segment_id, segmentName: seg?.name ?? "", segmentArchived: !!seg?.archived_at,
    total: a.total, eligible: a.eligible, unverified: a.unverified, ineligible: a.ineligible, suppressed: a.suppressed, excluded: a.excluded,
    overlaps: (a.overlaps ?? []).map((o: Record<string, unknown>) => ({
      campaignId: o.campaign_id as string, campaignName: o.campaign_name as string, hasBrevoDraft: o.has_brevo_draft === true,
      total: Number(o.overlap_total) || 0, eligible: Number(o.overlap_eligible) || 0,
    })),
    lastExport: (camp.audience as AudienceRecord | null) ?? null,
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
  return { ok: true, data: r };
}

/**
 * Owner only. The reviewed audience as CSV (EMAIL, FIRSTNAME, LASTNAME): ONLY
 * members who are verified eligible right now, never unverified, ineligible,
 * suppressed or excluded records, optionally without people already in the
 * audiences of the chosen overlapping campaigns. Records counts on the campaign.
 */
export async function exportCampaignAudienceAction(input: unknown): Promise<CampaignActionResult<{ csv: string; recipients: number; fileName: string }>> {
  const auth = await authorise("owner");
  if (!auth.ok) return auth;
  const parsed = z.object({ campaignId: uuid, skipCampaignIds: z.array(uuid).max(50), confirmed: z.literal(true) }).strict().safeParse(input);
  if (!parsed.success) return fail("invalid", "Confirm that you have reviewed the audience before exporting it.");
  const supabase = (await createSupabaseServerClient()) as Db;
  const audience = await loadAudience(supabase, parsed.data.campaignId);
  if (audience === "not_found") return fail("not_found", "That campaign wasn't found.");
  if ("error" in audience) return dbFail(audience.error, "Couldn't load the audience.");
  if (!audience.linked) return fail("invalid", "This campaign isn't linked to a segment, so it has no reviewed audience. The whole database is never used.");
  const { data: rows, error } = await supabase.rpc("nrr_campaign_audience_export", { p_campaign_id: parsed.data.campaignId, p_skip_campaign_ids: parsed.data.skipCampaignIds });
  if (error) return dbFail(error, "Couldn't prepare the audience.");
  const list = (rows ?? []) as { email: string; first_name: string | null; last_name: string | null }[];
  if (list.length === 0) return fail("empty", "No member of this segment is verified eligible right now, so there is nobody to export. Review eligibility first.");
  const record: AudienceRecord = {
    exported_at: new Date().toISOString(), segment_id: audience.segmentId, segment_name: audience.segmentName.slice(0, 80),
    recipients: list.length, segment_total: audience.total, eligible_now: audience.eligible,
    left_out_overlap: audience.eligible - list.length, skipped_campaigns: parsed.data.skipCampaignIds.length,
  };
  const { error: saveError } = await supabase.from("nrr_campaigns").update({ audience: record }).eq("id", parsed.data.campaignId);
  if (saveError) return dbFail(saveError, "The audience couldn't be recorded on the campaign, so it wasn't exported.");
  revalidatePath("/campaign-studio");
  const safeName = audience.campaignName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "campaign";
  return { ok: true, data: { csv: audienceCsv(list), recipients: list.length, fileName: `${safeName}-reviewed-audience.csv` } };
}
