/** Client campaign reply mailboxes: shared types and helpers (browser and server). */

export type MailboxStatus = "active" | "paused" | "retired";

export interface ReplyMailbox {
  id: string;
  label: string;
  replyAddress: string;
  status: MailboxStatus;
  lastMessageAt: string | null;
  createdAt: string;
  /** Owner/admin only: the address the client's mailbox forwards a copy to. Null for other roles or when not configured. */
  forwardingAddress: string | null;
}

/** "replies@capture.example" + token -> "replies+<token>@capture.example". */
export function forwardingAddressFor(captureAddress: string | undefined, token: string): string | null {
  const c = (captureAddress ?? "").trim().toLowerCase();
  const at = c.indexOf("@");
  if (at < 1 || c.includes("+") || !/^[0-9a-f]{32}$/.test(token)) return null;
  return `${c.slice(0, at)}+${token}@${c.slice(at + 1)}`;
}

/** The reference shown in campaign emails so replies route to the right campaign. */
export const replyReference = (ref: string | null | undefined) => (ref && /^[0-9a-f]{12}$/.test(ref) ? `NRR-${ref}` : null);
