"use client";

/**
 * Where Replies & Leads keeps its records.
 *  - demo: this browser's localStorage (fictional, per device).
 *  - live: the nrr_replies table. NRR 04 results are saved by the server before
 *    they're returned; status, note, links, actions and archive go through Server Actions.
 * Neither ever contacts a customer, updates Brevo or changes eligibility.
 */

import type { LeadStatus } from "@/lib/replies/categories";
import type { LeadActivityInput, LeadContact } from "@/lib/replies/lead-types";
import { searchDemoLeadContactsAction } from "@/lib/actions/demo-leads";
import {
  addReply, addReplyActivity, deleteReply, listReplies, setReplyLinks, setReplyNote, setReplyStatus, subscribeReplies, voidReplyActivity,
  type DemoReplyRecord,
} from "./demo-reply-store";
import {
  archiveReplyAction, getReplyAction, linkReplyAction, recordLeadActivityAction, searchLeadContactsAction, setReplyNoteAction, setReplyStatusAction,
  voidLeadActivityAction,
} from "@/lib/actions/workflow";

export interface ReplyLinks {
  contactId?: string | null;
  campaignId?: string | null;
  /** Demo only: the chosen fictional customer, kept with the demo record in this browser. */
  contact?: LeadContact | null;
}

export interface ReplyBackend {
  mode: "demo" | "live";
  subscribe(listener: () => void): () => void;
  getSnapshot(): DemoReplyRecord[];
  getServerSnapshot(): DemoReplyRecord[];
  /** Demo: saves in this browser. Live: the server already saved it; this updates the list. */
  add(record: DemoReplyRecord): void;
  setStatus(id: string, status: LeadStatus): Promise<void>;
  setNote(id: string, note: string): Promise<void>;
  /** Demo: deletes from this browser. Live: archives (nothing is deleted). */
  remove(id: string): Promise<void>;
  /** Link or unlink a customer and/or campaign. Changes nothing on the customer record. */
  link(id: string, links: ReplyLinks): Promise<void>;
  addActivity(id: string, input: LeadActivityInput): Promise<void>;
  voidActivity(id: string, activityId: string, reason: string): Promise<void>;
  /** Customers of a client matching a search, for a person to choose from. */
  searchContacts(clientId: string, query: string): Promise<LeadContact[]>;
  /** The linked customer's record, if any. */
  contactFor(record: DemoReplyRecord): LeadContact | null;
  /** Reload one record from where it is stored (after a change made elsewhere, e.g. a suppression). */
  refresh(id: string): Promise<void>;
  /**
   * Live only: bring in a newer server render of the list (page refresh, or a
   * return visit to a page Next.js kept alive). The server decides which replies
   * exist; a copy changed here since is kept when newer, and one archived here
   * stays hidden. Returns whether anything changed.
   */
  sync?(serverReplies: DemoReplyRecord[], opts?: { notify?: boolean }): boolean;
}

const NONE: DemoReplyRecord[] = [];

export const demoReplyBackend: ReplyBackend = {
  mode: "demo",
  subscribe: subscribeReplies,
  getSnapshot: listReplies,
  getServerSnapshot: () => NONE,
  add: addReply,
  async setStatus(id, status) {
    setReplyStatus(id, status);
  },
  async setNote(id, note) {
    setReplyNote(id, note);
  },
  async remove(id) {
    deleteReply(id);
  },
  async link(id, links) {
    setReplyLinks(id, links);
  },
  async addActivity(id, input) {
    const now = new Date().toISOString();
    addReplyActivity(id, {
      id: `demo-action-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Date.now().toString(36)}`,
      replyId: id, kind: input.kind, occurredAt: new Date(input.occurredAt).toISOString(),
      scheduledFor: input.scheduledFor ? new Date(input.scheduledFor).toISOString() : null, summary: input.summary.trim(),
      voidedAt: null, voidReason: null, createdAt: now,
    });
  },
  async voidActivity(id, activityId, reason) {
    voidReplyActivity(id, activityId, reason);
  },
  async searchContacts(clientId, query) {
    const res = await searchDemoLeadContactsAction(clientId, query);
    if (!res.ok) throw new Error(res.message);
    return res.data;
  },
  contactFor: (record) => (record.contactId ? record.contact ?? null : null),
  async refresh() {
    // Demo records are read from this browser on every render.
  },
};

export function createLiveReplyBackend(initial: DemoReplyRecord[]): ReplyBackend {
  const order = (l: DemoReplyRecord[]) => [...l].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  let replies = order(initial);
  const archived = new Set<string>();
  const listeners = new Set<() => void>();
  const set = (next: DemoReplyRecord[]) => {
    replies = order(next);
    listeners.forEach((l) => l());
  };
  const replace = (r: DemoReplyRecord) => set(replies.map((x) => (x.id === r.id ? r : x)));
  const apply = async (p: Promise<{ ok: true; data: DemoReplyRecord } | { ok: false; message: string }>) => {
    const res = await p;
    if (!res.ok) throw new Error(res.message);
    replace(res.data);
  };
  return {
    mode: "live",
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => replies,
    getServerSnapshot: () => replies,
    add(record) {
      set([record, ...replies.filter((r) => r.id !== record.id)]);
    },
    setStatus: (id, status) => apply(setReplyStatusAction(id, status)),
    setNote: (id, note) => apply(setReplyNoteAction(id, note)),
    async remove(id) {
      const res = await archiveReplyAction(id);
      if (!res.ok) throw new Error(res.message);
      archived.add(id);
      set(replies.filter((r) => r.id !== id));
    },
    link: (id, { contactId, campaignId }) => apply(linkReplyAction(id, {
      ...(contactId !== undefined ? { contactId } : {}),
      ...(campaignId !== undefined ? { campaignId } : {}),
    })),
    addActivity: (id, input) => apply(recordLeadActivityAction(id, input)),
    voidActivity: (_id, activityId, reason) => apply(voidLeadActivityAction(activityId, reason)),
    async searchContacts(clientId, query) {
      const res = await searchLeadContactsAction(clientId, query);
      if (!res.ok) throw new Error(res.message);
      return res.data;
    },
    contactFor: (record) => record.contact ?? null,
    refresh: (id) => apply(getReplyAction(id)),
    sync(serverReplies, opts) {
      const local = new Map(replies.map((r) => [r.id, r]));
      const next = order(serverReplies
        .filter((r) => !archived.has(r.id))
        .map((r) => { const mine = local.get(r.id); return mine && mine.updatedAt > r.updatedAt ? mine : r; }));
      if (next.length === replies.length && next.every((r, i) => r === replies[i])) return false;
      replies = next;
      if (opts?.notify !== false) listeners.forEach((l) => l());
      return true;
    },
  };
}
