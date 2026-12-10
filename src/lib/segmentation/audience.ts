/** Shared types and formatting for a campaign's reviewed audience (browser and server). */

/** Counts recorded when the owner downloaded the reviewed CSV (no personal data). */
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

/** Recorded when NRR 05 prepared the campaign's own Brevo list (no personal data). */
export interface BrevoSyncRecord {
  sync_id: string;
  synced_at: string;
  segment_id: string;
  segment_name: string;
  /** The Brevo contact list that belongs to this campaign only. */
  list_id: number;
  list_name: string;
  folder_name: string;
  recipients: number;
  segment_total: number;
  eligible_now: number;
  left_out_overlap: number;
  skipped_campaigns: number;
  /** What Make.com reported back, when it did (Brevo imports run in the background). */
  contacts_received: number | null;
  /** Live delivery: SHA-256 of exactly who was synced (sorted addresses; no address is stored). Absent on older syncs. */
  recipients_sha256?: string;
  /** Campaigns whose overlapping members were left out of this sync (ids only), to recompute the same audience. */
  skip_campaign_ids?: string[];
}

/** `nrr_campaigns.audience`: the last CSV export and the last Brevo list sync. */
export interface CampaignAudienceState {
  csvExport: AudienceRecord | null;
  brevoSync: BrevoSyncRecord | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Reads the stored jsonb, tolerating an empty value. */
export function readAudienceState(json: unknown): CampaignAudienceState {
  if (!isObj(json)) return { csvExport: null, brevoSync: null };
  const csv = isObj(json.csv_export) && typeof json.csv_export.exported_at === "string" ? (json.csv_export as unknown as AudienceRecord) : null;
  const sync = isObj(json.brevo_sync) && Number.isInteger(json.brevo_sync.list_id) ? (json.brevo_sync as unknown as BrevoSyncRecord) : null;
  return { csvExport: csv, brevoSync: sync };
}

/** The jsonb to store (keeps the other half unchanged). */
export function writeAudienceState(state: CampaignAudienceState): Record<string, unknown> {
  return { ...(state.csvExport ? { csv_export: state.csvExport } : {}), ...(state.brevoSync ? { brevo_sync: state.brevoSync } : {}) };
}

export interface AudienceOverlap {
  campaignId: string; campaignName: string; hasBrevoDraft: boolean; hasSyncedAudience: boolean; total: number; eligible: number;
}

export type CampaignAudience =
  | { linked: false; campaignName: string }
  | {
      linked: true; campaignName: string; segmentId: string; segmentName: string; segmentArchived: boolean;
      total: number; eligible: number; unverified: number; ineligible: number; suppressed: number; excluded: number;
      /** Eligible members who are controlled test inboxes (test campaigns only). */
      testInboxes: number;
      overlaps: AudienceOverlap[]; lastExport: AudienceRecord | null; lastSync: BrevoSyncRecord | null;
      /** Whether the NRR 05 audience-sync webhook is configured on the server. */
      syncConfigured: boolean;
      /** The Brevo list this campaign uses (or will create). */
      listName: string; folderName: string;
    };

/** Default overlap choice: leave out people already in a campaign that has a Brevo list or draft. */
export function defaultSkippedOverlaps(overlaps: readonly AudienceOverlap[]): string[] {
  return overlaps.filter((o) => o.hasBrevoDraft || o.hasSyncedAudience).map((o) => o.campaignId);
}

/* ------------------------------------------------------------- Brevo naming */

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f|]+/g, " ").replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** One Brevo folder per client. */
export function brevoFolderName(businessName: string): string {
  return `NRR | ${cut(clean(businessName) || "Client", 60)}`;
}

/** One Brevo list per campaign; the short campaign id keeps names unique. Test-only audiences say so. */
export function brevoListName(p: { businessName: string; campaignName: string; segmentName: string; campaignId: string; testOnly?: boolean }): string {
  const id = p.campaignId.replace(/-/g, "").slice(0, 8);
  return `NRR${p.testOnly ? " TEST" : ""} | ${cut(clean(p.businessName) || "Client", 30)} | ${cut(clean(p.campaignName) || "Campaign", 40)} | ${cut(clean(p.segmentName) || "Segment", 30)} | ${id}`;
}

/* ---------------------------------------------------------------- recipients */

export interface AudienceRow { email: string; first_name: string | null; last_name: string | null; /** A controlled test inbox (test campaigns only). */ test_inbox?: boolean }

const EMAIL = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[^\s@<>(),;:"\[\]]+$/;

/**
 * Final recipient list: trimmed, one entry per email address (case-insensitive),
 * malformed addresses dropped. Never adds anyone.
 */
export function uniqueRecipients(rows: readonly AudienceRow[]): { recipients: AudienceRow[]; duplicates: number; invalid: number } {
  const seen = new Set<string>();
  const recipients: AudienceRow[] = [];
  let duplicates = 0;
  let invalid = 0;
  for (const r of rows) {
    const email = (r.email ?? "").trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) { invalid += 1; continue; }
    if (seen.has(email)) { duplicates += 1; continue; }
    seen.add(email);
    const name = (v: string | null) => { const t = (v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim(); return t ? t.slice(0, 100) : null; };
    recipients.push({ email, first_name: name(r.first_name), last_name: name(r.last_name), ...(r.test_inbox ? { test_inbox: true } : {}) });
  }
  return { recipients, duplicates, invalid };
}

/* ----------------------------------------------------------------------- CSV */

/** A spreadsheet must never run a cell as a formula. */
function cell(v: string | null): string {
  let t = (v ?? "").replace(/[\r\n]+/g, " ").trim();
  if (/^[=+\-@\t]/.test(t)) t = `'${t}`;
  return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

/** Brevo's contact import columns: EMAIL, FIRSTNAME, LASTNAME. */
/** Test inboxes may only be used in a test-only audience. */
export function audienceKind(rows: readonly AudienceRow[]): { kind: "empty" | "customers" | "test_only" | "mixed"; tests: number; customers: number } {
  const tests = rows.filter((r) => r.test_inbox).length;
  const customers = rows.length - tests;
  return { kind: rows.length === 0 ? "empty" : tests === 0 ? "customers" : customers === 0 ? "test_only" : "mixed", tests, customers };
}

export function audienceCsv(rows: AudienceRow[]): string {
  return ["EMAIL,FIRSTNAME,LASTNAME", ...rows.map((r) => [cell(r.email), cell(r.first_name), cell(r.last_name)].join(","))].join("\r\n") + "\r\n";
}
