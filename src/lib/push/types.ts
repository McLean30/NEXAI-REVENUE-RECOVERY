/**
 * Notification types, preferences and the GENERIC lock-screen texts.
 * Pure module (safe for browser and server). Push payloads never contain
 * customer messages, names, email addresses or other personal information.
 */

export const NOTIFICATION_TYPES = ["new_reply", "interested_lead", "callback_request", "unsubscribe_complaint", "campaign_error"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export type EventType = NotificationType | "test";

export type NotificationPreferences = Record<NotificationType, boolean>;
export const DEFAULT_PREFERENCES: NotificationPreferences = {
  new_reply: true, interested_lead: true, callback_request: true, unsubscribe_complaint: true, campaign_error: true,
};

export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, { label: string; help: string }> = {
  new_reply: { label: "New customer replies", help: "Any reply to a campaign." },
  interested_lead: { label: "Interested leads", help: "Replies the AI classifies as interested." },
  callback_request: { label: "Callback requests", help: "Replies asking for a call back." },
  unsubscribe_complaint: { label: "Unsubscribe or complaint alerts", help: "Need prompt human attention." },
  campaign_error: { label: "Important campaign errors", help: "For example an uncertain Brevo draft outcome." },
};

export const APP_TITLE = "Nexai Revenue Recovery";
export const TEST_MESSAGE = "Test notification successful! Your Nexai app is ready to receive alerts.";

/** Generic, privacy-safe lock-screen texts. */
export const GENERIC_BODIES: Record<NotificationType, string> = {
  new_reply: "New customer reply — tap to review.",
  interested_lead: "New interested lead — tap to review.",
  callback_request: "Callback requested — tap to review.",
  unsubscribe_complaint: "Unsubscribe or complaint needs attention — tap to review.",
  campaign_error: "A campaign needs attention — tap to review.",
};

/** Most specific first: the first enabled type decides the alert text. */
const PRIORITY: NotificationType[] = ["unsubscribe_complaint", "callback_request", "interested_lead", "campaign_error", "new_reply"];

/** The alert type to send for an event matching `types`, or null if all are disabled. */
export function chooseAlertType(types: NotificationType[], prefs: NotificationPreferences): NotificationType | null {
  for (const t of PRIORITY) if (types.includes(t) && prefs[t]) return t;
  return null;
}

/** Conservative check for a call-back request in the reply text (used only to pick the alert type). */
const CALLBACK_RE = /\b(call|ring|phone)\s+(me|us)\b|\bcall\s*back\b|\bcallback\b|\bgive\s+(me|us)\s+a\s+(call|ring)\b/i;

/** Which notification types a newly analysed reply matches. Always includes new_reply. */
export function replyEventTypes(reply: { category: string; replyText: string }): NotificationType[] {
  const types: NotificationType[] = ["new_reply"];
  if (reply.category === "interested") types.push("interested_lead");
  if (reply.category === "unsubscribe" || reply.category === "complaint") types.push("unsubscribe_complaint");
  if (CALLBACK_RE.test(reply.replyText)) types.push("callback_request");
  return types;
}

/** Only in-app paths may be opened from a notification. */
export function safeAppPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string") return fallback;
  const v = value.trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /[\u0000-\u001f]/.test(v) || v.length > 300) return fallback;
  return v;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}
