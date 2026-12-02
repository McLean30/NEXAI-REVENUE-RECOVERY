"use client";

/**
 * Where Replies & Leads keeps its records.
 *  - demo: this browser's localStorage (fictional, per device).
 *  - live: the nrr_replies table. NRR 04 results are saved by the server before
 *    they're returned; status, note and archive go through Server Actions.
 * Neither ever contacts a customer, updates Brevo or changes eligibility.
 */

import type { LeadStatus } from "@/lib/replies/categories";
import { addReply, deleteReply, listReplies, setReplyNote, setReplyStatus, subscribeReplies, type DemoReplyRecord } from "./demo-reply-store";
import { archiveReplyAction, setReplyNoteAction, setReplyStatusAction } from "@/lib/actions/workflow";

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
};

export function createLiveReplyBackend(initial: DemoReplyRecord[]): ReplyBackend {
  const order = (l: DemoReplyRecord[]) => [...l].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let replies = order(initial);
  const listeners = new Set<() => void>();
  const set = (next: DemoReplyRecord[]) => {
    replies = order(next);
    listeners.forEach((l) => l());
  };
  const replace = (r: DemoReplyRecord) => set(replies.map((x) => (x.id === r.id ? r : x)));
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
    async setStatus(id, status) {
      const res = await setReplyStatusAction(id, status);
      if (!res.ok) throw new Error(res.message);
      replace(res.data);
    },
    async setNote(id, note) {
      const res = await setReplyNoteAction(id, note);
      if (!res.ok) throw new Error(res.message);
      replace(res.data);
    },
    async remove(id) {
      const res = await archiveReplyAction(id);
      if (!res.ok) throw new Error(res.message);
      set(replies.filter((r) => r.id !== id));
    },
  };
}
