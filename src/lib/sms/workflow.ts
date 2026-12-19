/**
 * SMS campaign workflow.
 *
 *   draft → audience → review → approval → preparing → queued → sending → completed
 *                                                         ↘ failed / paused / uncertain
 *
 * - Any change to the message, audience or settings after approval returns
 *   the campaign to Review and invalidates the approval (fingerprint check).
 * - "Uncertain" (a submission whose outcome isn't known) is never resent
 *   automatically: a person must reconcile it.
 * - Nothing resumes a paused campaign automatically.
 */

import { createHash } from "node:crypto";

export const SMS_STATES = [
  "draft", "audience", "review", "approval", "preparing", "queued", "sending", "completed", "failed", "paused", "uncertain", "cancelled",
] as const;
export type SmsState = (typeof SMS_STATES)[number];

export const SMS_STATE_LABELS: Record<SmsState, string> = {
  draft: "Draft",
  audience: "Audience",
  review: "Review",
  approval: "Awaiting approval",
  preparing: "Preparing",
  queued: "Queued",
  sending: "Sending",
  completed: "Completed",
  failed: "Failed",
  paused: "Paused",
  uncertain: "Uncertain — needs reconciliation",
  cancelled: "Cancelled",
};

const NEXT: Record<SmsState, SmsState[]> = {
  draft: ["audience", "cancelled"],
  audience: ["draft", "review", "cancelled"],
  review: ["draft", "audience", "approval", "cancelled"],
  approval: ["review", "preparing", "cancelled"],
  preparing: ["queued", "failed", "paused", "review", "cancelled"],
  queued: ["sending", "paused", "cancelled", "uncertain", "failed"],
  sending: ["completed", "failed", "paused", "uncertain"],
  paused: ["review", "cancelled"],
  uncertain: ["paused", "completed", "failed"],
  failed: ["review", "cancelled"],
  completed: [],
  cancelled: [],
};

export function canTransition(from: SmsState, to: SmsState): boolean {
  return NEXT[from].includes(to);
}

/** States in which the content can still be edited. Editing later sends the campaign back to Review. */
export const EDITABLE: ReadonlySet<SmsState> = new Set(["draft", "audience", "review", "approval", "paused", "failed"]);

export interface ApprovalSubject {
  body: string;
  segmentId: string | null;
  recipientIds: string[];
  scheduledFor: string | null;
  batchSize: number;
  testMode: boolean;
}

/** Fingerprint of everything an approval covers. Any change produces a different value. */
export function approvalFingerprint(s: ApprovalSubject): string {
  const canonical = JSON.stringify({
    body: s.body.normalize("NFC"),
    segment: s.segmentId,
    recipients: [...s.recipientIds].sort(),
    scheduled: s.scheduledFor,
    batch: s.batchSize,
    test: s.testMode,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function approvalStillValid(approvedFingerprint: string | null, current: ApprovalSubject): boolean {
  return Boolean(approvedFingerprint) && approvedFingerprint === approvalFingerprint(current);
}

/** Split recipients into batches of at most `size`. */
export function toBatches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
