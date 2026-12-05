/** Shared types and CSV formatting for a campaign's reviewed audience (browser and server). */

export interface AudienceRecord {
  exported_at: string;
  segment_id: string;
  segment_name: string;
  recipients: number;
  segment_total: number;
  eligible_now: number;
  left_out_overlap: number;
  skipped_campaigns: number;
}

export interface AudienceOverlap { campaignId: string; campaignName: string; hasBrevoDraft: boolean; total: number; eligible: number }

export type CampaignAudience =
  | { linked: false; campaignName: string }
  | {
      linked: true; campaignName: string; segmentId: string; segmentName: string; segmentArchived: boolean;
      total: number; eligible: number; unverified: number; ineligible: number; suppressed: number; excluded: number;
      overlaps: AudienceOverlap[]; lastExport: AudienceRecord | null;
    };

/** A spreadsheet must never run a cell as a formula. */
function cell(v: string | null): string {
  let t = (v ?? "").replace(/[\r\n]+/g, " ").trim();
  if (/^[=+\-@\t]/.test(t)) t = `'${t}`;
  return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

/** Brevo's contact import columns: EMAIL, FIRSTNAME, LASTNAME. */
export function audienceCsv(rows: { email: string; first_name: string | null; last_name: string | null }[]): string {
  return ["EMAIL,FIRSTNAME,LASTNAME", ...rows.map((r) => [cell(r.email), cell(r.first_name), cell(r.last_name)].join(","))].join("\r\n") + "\r\n";
}
