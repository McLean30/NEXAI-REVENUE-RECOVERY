/**
 * Browser-only store for DEMO campaign drafts (and the last NRR 01 analysis).
 *
 * - localStorage on this browser only: drafts survive a refresh, but are NOT
 *   shared between devices, browsers or people, and never reach Supabase.
 * - Content is fictional AI output for a fictional business; no customer data.
 * - Every draft is a "demo_draft": there is no approved/sent state at all.
 */

import type { Nrr01Analysis } from "@/lib/integrations/nrr01-response";

export const CAMPAIGNS_KEY = "nexai-rr:demo-campaigns:v1";
export const ANALYSIS_KEY = "nexai-rr:demo-nrr01-analysis:v1";
export const MAX_DRAFTS = 20;

/** Campaign draft shape used by Campaign Studio (demo: browser storage; live: mapped from nrr_campaigns). */
export interface DemoCampaignDraft {
  id: string;
  /** "demo_draft" in browser storage; "draft" for live database campaigns. Never approved/sent. */
  status: "demo_draft" | "draft";
  clientId: string;
  clientName: string;
  campaignGoal: string;
  campaignName: string;
  targetSegment: string;
  /** "nrr02" when the AI named the segment, "nrr01" when taken from the analysis. */
  targetSegmentSource: "nrr02" | "nrr01";
  subjectLines: string[];
  subject: string;
  emailBody: string;
  followUpEmail: string;
  callToAction: string;
  warnings: string[];
  approvedOffer: string | null;
  ctaUrl: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * When a person last saved changed content. null = tracked and never edited;
   * undefined = not tracked (older demo drafts, or the live column isn't there yet).
   */
  editedAt?: string | null;
  source: { nrr02CompletedAt: string; nrr02DurationMs: number; responseFields: string[] };
  /** Latest NRR 03 TEST-MODE preparation result for this exact content (cleared when the content changes). */
  preparation?: PreparationRecord | null;
  /** Milestone 7: the unsent Brevo draft created from this demo draft (kept even if the content later changes). */
  brevoDraft?: BrevoDraftRecord | null;
  /** Milestone 7: an attempt whose outcome is uncertain (a draft may exist in Brevo). Blocks retries until acknowledged. */
  brevoDraftAttempt?: BrevoDraftAttempt | null;
  /** Phase 6 (live): the segment this campaign permanently targets (null = an older, unlinked campaign). */
  segmentId?: string | null;
  segmentName?: string | null;
  segmentArchived?: boolean;
  /** Phase 6: the strategy used for this campaign's segment. */
  campaignStrategy?: string;
  /** Phase 6: counts from the last reviewed audience export (no personal data). */
  audienceExport?: import("@/lib/segmentation/audience").AudienceRecord | null;
  /** Phase 6: the campaign's own Brevo list, when NRR 05 has prepared it. */
  audienceSync?: import("@/lib/segmentation/audience").BrevoSyncRecord | null;
  /** Live: the campaign's real send state ("sending", "sent", "failed", "uncertain"; null = not sent) and when it was sent. */
  sendStatus?: string | null;
  sentAt?: string | null;
  /** Reply tracking: the campaign's random reply reference (shown as NRR-<ref>). */
  replyRef?: string | null;
}

export interface BrevoDraftRecord {
  campaignId: string;
  campaignName: string;
  status: "draft";
  sender: string;
  createdAt: string;
  contentFingerprint: string;
  testMode: true;
  recipientsAttached: false;
  sent: false;
  scheduled: false;
}

export interface BrevoDraftAttempt {
  state: "uncertain" | "critical";
  at: string;
  message: string;
  possibleCampaignId: string | null;
}

export interface PreparationRecord {
  outcome: "blocked" | "simulated";
  at: string;
  durationMs: number;
  httpStatus: number;
  reasons: string[];
  fields: { label: string; value: string }[];
  markedSimulated: boolean;
  responseFields: string[];
}

export interface SavedAnalysis {
  analysis: Nrr01Analysis;
  token: string;
  meta: { test_mode: true; segments_sent: number; contacts_summarised: number; verified_eligible_contacts: number; duration_ms: number; completed_at: string };
  approvedOffer: string | null;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: { raw: string | null; drafts: DemoCampaignDraft[] } = { raw: null, drafts: [] };

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

const isStr = (v: unknown) => typeof v === "string";
function isDraft(v: unknown): v is DemoCampaignDraft {
  if (typeof v !== "object" || v === null) return false;
  const d = v as Record<string, unknown>;
  return d.status === "demo_draft" && ["id", "clientId", "campaignName", "subject", "emailBody", "createdAt", "updatedAt"].every((k) => isStr(d[k]))
    && Array.isArray(d.subjectLines) && Array.isArray(d.warnings);
}

export function listDrafts(): DemoCampaignDraft[] {
  const raw = storage()?.getItem(CAMPAIGNS_KEY) ?? null;
  if (raw === cache.raw) return cache.drafts;
  let drafts: DemoCampaignDraft[] = [];
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    drafts = Array.isArray(parsed) ? parsed.filter(isDraft) : [];
  } catch {
    drafts = [];
  }
  drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  cache = { raw, drafts };
  return drafts;
}

function write(drafts: DemoCampaignDraft[]) {
  try {
    storage()?.setItem(CAMPAIGNS_KEY, JSON.stringify(drafts.slice(0, MAX_DRAFTS)));
  } catch {
    throw new Error("This browser couldn't save the demo draft (storage may be full or blocked).");
  }
  listeners.forEach((l) => l());
}

export const getDraft = (id: string) => listDrafts().find((d) => d.id === id) ?? null;

export function saveDraft(draft: DemoCampaignDraft): DemoCampaignDraft {
  const next = { ...draft, status: "demo_draft" as const, updatedAt: new Date().toISOString() };
  write([next, ...listDrafts().filter((d) => d.id !== draft.id)]);
  return next;
}

export function deleteDraft(id: string) {
  write(listDrafts().filter((d) => d.id !== id));
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === CAMPAIGNS_KEY || e.key === ANALYSIS_KEY) l();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function newDraftId(): string {
  return `demo-campaign-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Date.now().toString(36)}`;
}

// --- Last NRR 01 analysis (so "Return to analysis" can show it again) ---------

export function saveAnalysis(a: SavedAnalysis) {
  try {
    storage()?.setItem(ANALYSIS_KEY, JSON.stringify(a));
  } catch {
    /* non-essential */
  }
  listeners.forEach((l) => l());
}

let analysisCache: { raw: string | null; value: SavedAnalysis | null } = { raw: null, value: null };

/** Stable snapshot (same object until the stored value changes), for useSyncExternalStore. */
export function loadAnalysis(): SavedAnalysis | null {
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(ANALYSIS_KEY) ?? null;
  } catch {
    raw = null;
  }
  if (raw === analysisCache.raw) return analysisCache.value;
  let value: SavedAnalysis | null = null;
  try {
    const v = raw ? (JSON.parse(raw) as SavedAnalysis) : null;
    value = v && typeof v.token === "string" && v.meta && v.analysis && Array.isArray(v.analysis.subject_lines) ? v : null;
  } catch {
    value = null;
  }
  analysisCache = { raw, value };
  return value;
}
