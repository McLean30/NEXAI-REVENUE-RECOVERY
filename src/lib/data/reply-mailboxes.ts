import "server-only";
import { canDeleteClients, requireStaff } from "@/lib/auth/staff";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid } from "./supabase-clients";
import { forwardingAddressFor, type MailboxStatus, type ReplyMailbox } from "@/lib/replies/mailboxes";

const missing = (e: { code?: string } | null) => ["PGRST205", "PGRST202", "42P01", "42883", "42703"].includes(e?.code ?? "");

/** A client's reply mailboxes (RLS: staff with access to the client). "not_ready" until the database update. */
export async function listReplyMailboxes(clientId: string): Promise<{ mailboxes: ReplyMailbox[]; canManage: boolean; captureConfigured: boolean } | "not_ready"> {
  const staff = await requireStaff();
  const canManage = canDeleteClients(staff.role);
  const captureConfigured = forwardingAddressFor(process.env.NRR_REPLY_CAPTURE_ADDRESS, "0".repeat(32)) !== null;
  if (!isUuid(clientId)) return { mailboxes: [], canManage, captureConfigured };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = (await createSupabaseServerClient()) as any;
  const { data, error } = await supabase.from("nrr_reply_mailboxes")
    .select("id, label, reply_address, route_token, status, last_message_at, created_at")
    .eq("client_id", clientId).neq("status", "retired").order("created_at");
  if (missing(error)) return "not_ready";
  if (error) throw new Error("Unable to load reply mailboxes.");
  const rows = (data ?? []) as { id: string; label: string; reply_address: string; route_token: string; status: MailboxStatus; last_message_at: string | null; created_at: string }[];
  return {
    canManage, captureConfigured,
    mailboxes: rows.map((r) => ({
      id: r.id, label: r.label, replyAddress: r.reply_address, status: r.status, lastMessageAt: r.last_message_at, createdAt: r.created_at,
      // The route token is a secret: only owners/admins see the forwarding address that contains it.
      forwardingAddress: canManage ? forwardingAddressFor(process.env.NRR_REPLY_CAPTURE_ADDRESS, r.route_token) : null,
    })),
  };
}
