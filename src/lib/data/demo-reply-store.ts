/**
 * Browser-only store for DEMO reply analyses and manual lead statuses.
 *
 * - localStorage on this browser only: records survive a refresh but are NOT
 *   shared between devices, browsers or people, and never reach Supabase.
 * - Fictional replies only. Statuses are recorded by a person and trigger
 *   nothing: no emails, contact updates, Brevo changes or automations.
 */

import type { Nrr04Analysis } from "@/lib/integrations/nrr04-response";
import type { LeadActivity, LeadContact } from "@/lib/replies/lead-types";
import { LEAD_STATUS_KEYS, REPLY_CATEGORY_KEYS, type LeadStatus } from "@/lib/replies/categories";

export const REPLIES_KEY = "nexai-rr:demo-replies:v1";
export const MAX_REPLIES = 100;

export interface DemoReplyRecord {
  id: string;
  clientId: string;
  clientName: string;
  campaignName: string;
  targetSegment: string | null;
  replyText: string;
  analysis: Nrr04Analysis;
  /** Always starts at awaiting_review, whatever the AI category. */
  status: LeadStatus;
  note: string;
  /** When the private note was last saved (null if never). */
  noteSavedAt?: string | null;
  history: { status: LeadStatus; at: string }[];
  createdAt: string;
  updatedAt: string;
  meta: { durationMs: number; completedAt: string };
  // --- Phase 4 (optional: older records and the live database before its update don't have them) ---
  /** The customer this reply was linked to by a person (or matched by the inbox). null/absent = not linked. */
  contactId?: string | null;
  /** The campaign record this reply answers. null/absent = not linked (campaignName is only the typed name). */
  campaignId?: string | null;
  /** "manual": pasted in by a person; "inbox": captured automatically. */
  source?: "manual" | "inbox";
  /** When the customer sent the reply, if known. */
  receivedAt?: string | null;
  contactLinkedAt?: string | null;
  /** Inbox replies: the captured message this lead came from, and its email subject. */
  inboundMessageId?: string | null;
  subject?: string | null;
  campaignLinkedAt?: string | null;
  /** Actions a person recorded. null = not available (live database without the Phase 4 update). */
  activities?: LeadActivity[] | null;
  /** Live: the linked customer's record, loaded from the database. Demo: looked up from the fictional dataset. */
  contact?: LeadContact | null;
  /** Unified inbox triage (channel, classification, priority...). Absent before the inbox update. */
  triage?: import("@/lib/replies/triage").LeadTriage | null;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: { raw: string | null; list: DemoReplyRecord[] } = { raw: null, list: [] };

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function isRecord(v: unknown): v is DemoReplyRecord {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  const a = r.analysis as Record<string, unknown> | undefined;
  return ["id", "clientId", "campaignName", "replyText", "createdAt", "updatedAt"].every((k) => typeof r[k] === "string")
    && (LEAD_STATUS_KEYS as readonly unknown[]).includes(r.status) && Array.isArray(r.history)
    && !!a && (REPLY_CATEGORY_KEYS as readonly unknown[]).includes(a.category) && a.requires_human === true && a.stop_followups === true;
}

export function listReplies(): DemoReplyRecord[] {
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(REPLIES_KEY) ?? null;
  } catch {
    raw = null;
  }
  if (raw === cache.raw) return cache.list;
  let list: DemoReplyRecord[] = [];
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    list = Array.isArray(parsed) ? parsed.filter(isRecord) : [];
  } catch {
    list = [];
  }
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  cache = { raw, list };
  return list;
}

function write(list: DemoReplyRecord[]) {
  try {
    storage()?.setItem(REPLIES_KEY, JSON.stringify(list.slice(0, MAX_REPLIES)));
  } catch {
    throw new Error("This browser couldn't save the demo reply (storage may be full or blocked).");
  }
  listeners.forEach((l) => l());
}

export function addReply(r: DemoReplyRecord) {
  write([r, ...listReplies().filter((x) => x.id !== r.id)]);
}

/** Link (or unlink) a customer and/or campaign. Records when; changes nothing about the customer. */
export function setReplyLinks(id: string, links: { contactId?: string | null; campaignId?: string | null; contact?: LeadContact | null }) {
  const now = new Date().toISOString();
  write(listReplies().map((r) => {
    if (r.id !== id) return r;
    const next = { ...r, updatedAt: now };
    if (links.contactId !== undefined && links.contactId !== (r.contactId ?? null)) {
      next.contactId = links.contactId;
      next.contactLinkedAt = links.contactId ? now : null;
      // A snapshot of the fictional customer, so the demo page can show it without the server-side database.
      next.contact = links.contactId ? (links.contact?.id === links.contactId ? links.contact : null) : null;
    }
    if (links.campaignId !== undefined && links.campaignId !== (r.campaignId ?? null)) {
      next.campaignId = links.campaignId;
      next.campaignLinkedAt = links.campaignId ? now : null;
    }
    return next;
  }));
}

/** Append a manual action (demo). Actions are never edited, only voided with a reason. */
export function addReplyActivity(id: string, activity: LeadActivity) {
  write(listReplies().map((r) => (r.id === id ? { ...r, activities: [...(r.activities ?? []), activity].slice(-200) } : r)));
}

export function voidReplyActivity(id: string, activityId: string, reason: string) {
  const now = new Date().toISOString();
  write(listReplies().map((r) => (r.id !== id ? r : {
    ...r,
    activities: (r.activities ?? []).map((a) => (a.id === activityId && !a.voidedAt ? { ...a, voidedAt: now, voidReason: reason.trim().slice(0, 500) } : a)),
  })));
}

/** Manual status change: records history only. Triggers nothing else. */
export function setReplyStatus(id: string, status: LeadStatus) {
  const now = new Date().toISOString();
  write(listReplies().map((r) => (r.id === id && r.status !== status ? { ...r, status, updatedAt: now, history: [...r.history, { status, at: now }].slice(-50) } : r)));
}

export function setReplyNote(id: string, note: string) {
  const now = new Date().toISOString();
  write(listReplies().map((r) => (r.id === id ? { ...r, note: note.slice(0, 2000), noteSavedAt: now, updatedAt: now } : r)));
}

export function deleteReply(id: string) {
  write(listReplies().filter((r) => r.id !== id));
}

export function subscribeReplies(l: Listener): () => void {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === REPLIES_KEY) l();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function newReplyId(): string {
  return `demo-reply-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Date.now().toString(36)}`;
}
