"use client";

/**
 * Where Campaign Studio keeps its drafts.
 *  - demo: this browser's localStorage (fictional, per device).
 *  - live: the nrr_campaigns table via Server Actions; the NRR 03 endpoints
 *    receive only the campaign id and read the saved campaign themselves.
 * The UI is the same; only storage and request bodies differ.
 */

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DRAFT_CONFIRMATION_TOKEN, type DatabaseFacts, type SegmentFacts } from "@/lib/campaigns/preparation";
import {
  deleteDraft, listDrafts, saveDraft, subscribe, type BrevoDraftAttempt, type DemoCampaignDraft,
} from "./demo-campaign-store";
import { archiveCampaignAction, recordBrevoAttemptAction, updateCampaignContentAction } from "@/lib/actions/workflow";

export interface CampaignContent {
  campaignName: string;
  subject: string;
  emailBody: string;
  followUpEmail: string;
  callToAction: string;
}

export interface CampaignBackend {
  mode: "demo" | "live";
  subscribe(listener: () => void): () => void;
  getSnapshot(): DemoCampaignDraft[];
  getServerSnapshot(): DemoCampaignDraft[];
  /** Save edited content (clears an outdated preparation result). */
  saveContent(draft: DemoCampaignDraft, content: CampaignContent): Promise<void>;
  /** Demo: delete from this browser. Live: archive (nothing is deleted). */
  discard(draft: DemoCampaignDraft): Promise<void>;
  /** Record a result the server returned (demo: saved here; live: already saved on the server). */
  recordResult(draft: DemoCampaignDraft, patch: Partial<DemoCampaignDraft>): void;
  /** The browser lost contact: a Brevo draft may exist. */
  recordUncertain(draft: DemoCampaignDraft, attempt: BrevoDraftAttempt): Promise<void>;
  prepareBody(draft: DemoCampaignDraft): Record<string, unknown>;
  createDraftBody(draft: DemoCampaignDraft, acknowledgeExisting: boolean): Record<string, unknown>;
  facts(draft: DemoCampaignDraft): { segments: SegmentFacts[]; database: DatabaseFacts };
}

const NO_DRAFTS: DemoCampaignDraft[] = [];
const draftFields = (d: DemoCampaignDraft) => ({
  campaign_name: d.campaignName,
  subject_line: d.subject,
  email_body: d.emailBody,
  follow_up_email: d.followUpEmail || null,
  call_to_action: d.callToAction,
  target_segment: d.targetSegment,
});

export function createDemoCampaignBackend(segments: SegmentFacts[], database: DatabaseFacts): CampaignBackend {
  return {
    mode: "demo",
    subscribe,
    getSnapshot: listDrafts,
    getServerSnapshot: () => NO_DRAFTS,
    async saveContent(draft, content) {
      const changed = (Object.keys(content) as (keyof CampaignContent)[]).some((k) => content[k] !== draft[k]);
      saveDraft({
        ...draft, ...content, campaignName: content.campaignName.trim().slice(0, 200), preparation: null,
        editedAt: changed ? new Date().toISOString() : (draft.editedAt ?? null),
      });
    },
    async discard(draft) {
      deleteDraft(draft.id);
    },
    recordResult(draft, patch) {
      try {
        saveDraft({ ...draft, ...patch });
      } catch {
        /* storage failure: the on-screen state still shows the outcome */
      }
    },
    async recordUncertain(draft, attempt) {
      saveDraft({ ...draft, brevoDraftAttempt: attempt });
    },
    prepareBody: (d) => ({ client_id: d.clientId, draft: draftFields(d) }),
    createDraftBody: (d) => ({ client_id: d.clientId, confirmation: DRAFT_CONFIRMATION_TOKEN, draft: draftFields(d) }),
    facts: () => ({ segments, database }),
  };
}

export interface LiveCampaignBackend extends CampaignBackend {
  /**
   * Bring in the latest server data (a new render of the page). The server
   * decides which campaigns exist; a copy changed here since is kept when it is
   * newer, and a campaign discarded here stays hidden. Returns whether anything
   * changed. Idempotent for the same input.
   */
  sync(serverDrafts: DemoCampaignDraft[], factsByClient: Record<string, DatabaseFacts>, opts?: { notify?: boolean }): boolean;
}

const byNewest = (a: DemoCampaignDraft, b: DemoCampaignDraft) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

/** Live backend: an in-memory copy of the server data, kept in step with each saved change and each new server render. */
export function createLiveCampaignBackend(initial: DemoCampaignDraft[], initialFacts: Record<string, DatabaseFacts>): LiveCampaignBackend {
  let drafts = [...initial].sort(byNewest);
  let factsByClient = initialFacts;
  const discarded = new Set<string>();
  const listeners = new Set<() => void>();
  const set = (next: DemoCampaignDraft[]) => {
    drafts = [...next].sort(byNewest);
    listeners.forEach((l) => l());
  };
  const replace = (d: DemoCampaignDraft) => set(drafts.map((x) => (x.id === d.id ? d : x)));
  const emptyFacts: DatabaseFacts = { total: 0, verifiedEligible: 0, unverified: 0, ineligible: 0 };
  return {
    mode: "live",
    sync(serverDrafts, facts, opts) {
      factsByClient = facts;
      const local = new Map(drafts.map((d) => [d.id, d]));
      const next = serverDrafts
        .filter((d) => !discarded.has(d.id))
        .map((d) => { const mine = local.get(d.id); return mine && mine.updatedAt > d.updatedAt ? mine : d; })
        .sort(byNewest);
      const same = next.length === drafts.length && next.every((d, i) => d === drafts[i]);
      if (same) return false;
      drafts = next;
      if (opts?.notify !== false) listeners.forEach((l) => l());
      return true;
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => drafts,
    getServerSnapshot: () => drafts,
    async saveContent(draft, content) {
      const res = await updateCampaignContentAction(draft.id, content);
      if (!res.ok) throw new Error(res.message);
      replace(res.data);
    },
    async discard(draft) {
      const res = await archiveCampaignAction(draft.id);
      if (!res.ok) throw new Error(res.message);
      discarded.add(draft.id);
      set(drafts.filter((d) => d.id !== draft.id));
    },
    recordResult(draft, patch) {
      replace({ ...draft, ...patch, updatedAt: new Date().toISOString() });
    },
    async recordUncertain(draft, attempt) {
      await recordBrevoAttemptAction(draft.id, attempt.message);
      replace({ ...draft, brevoDraftAttempt: attempt });
    },
    prepareBody: (d) => ({ campaign_id: d.id }),
    createDraftBody: (d, ack) => ({ campaign_id: d.id, confirmation: DRAFT_CONFIRMATION_TOKEN, acknowledge_existing: ack }),
    facts: (d) => ({ segments: [], database: factsByClient[d.clientId] ?? emptyFacts }),
  };
}

const BackendContext = createContext<CampaignBackend | null>(null);

export function CampaignBackendProvider({ backend, children }: { backend: CampaignBackend; children: ReactNode }) {
  return <BackendContext value={backend}>{children}</BackendContext>;
}

/** The provided backend, or the demo backend (browser storage) when none is provided. */
export function useCampaignBackend(fallbackSegments: SegmentFacts[], fallbackDatabase: DatabaseFacts): CampaignBackend {
  const provided = useContext(BackendContext);
  const demo = useMemo(() => createDemoCampaignBackend(fallbackSegments, fallbackDatabase), [fallbackSegments, fallbackDatabase]);
  return provided ?? demo;
}

/** For child components (preparation, Brevo draft) inside Campaign Studio. */
export function useCampaignBackendContext(): CampaignBackend | null {
  return useContext(BackendContext);
}
