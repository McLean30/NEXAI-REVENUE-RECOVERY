import "server-only";
/**
 * Server-side state of an individually personalised email campaign, read
 * under the signed-in user's access rules: the campaign, the client's
 * registered sender, the tagged Reply-To from the client's registered reply
 * mailbox, the approval fingerprint, and the reasons it can't be sent now.
 * The preview, the approval and the send all use this one function, so the
 * dashboard shows exactly the checks the send applies.
 */
import { replyToFor, type ReplyMailboxRow } from "@/lib/campaigns/delivery";
import { individualFingerprint, individualIdentity, type SenderIdentity } from "@/lib/campaigns/individual-email";

type Env = Record<string, string | undefined>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface IndividualCampaignRow {
  id: string; client_id: string; name: string; subject: string | null; email_body: string | null; personalisation_basis: string; reply_ref: string | null;
  delivery_mode: string; send_status: string | null; status: string; business_name: string;
}

export interface IndividualState {
  campaign: IndividualCampaignRow;
  identity: SenderIdentity | null;
  /** Problems with the sender or Reply-To (empty = both resolved). */
  identityProblems: string[];
  fingerprint: string;
}

export async function loadIndividualState(db: Db, campaignId: string, env: Env = process.env): Promise<IndividualState | null> {
  const { data } = await db.from("nrr_campaigns")
    .select("id, client_id, name, subject, email_body, personalisation_basis, reply_ref, delivery_mode, send_status, status, nrr_clients(business_name, sender_name, sender_email)")
    .eq("id", campaignId).maybeSingle();
  if (!data) return null;
  const { nrr_clients: client, ...row } = data as IndividualCampaignRow & { nrr_clients: { business_name: string; sender_name: string | null; sender_email: string | null } | null };
  const { data: mbs } = await db.from("nrr_reply_mailboxes").select("reply_address, route_token, status").eq("client_id", row.client_id);
  const replyTo = replyToFor((mbs ?? []) as ReplyMailboxRow[], row.reply_ref ?? null, env.NRR_REPLY_CAPTURE_ADDRESS);
  const id = individualIdentity({ client, replyTo });
  const identity = id.ok ? id.identity : null;
  const campaign: IndividualCampaignRow = { ...row, business_name: client?.business_name ?? "" };
  return {
    campaign, identity, identityProblems: id.ok ? [] : id.problems,
    fingerprint: individualFingerprint({ id: row.id, subject: row.subject ?? "", template: row.email_body ?? "", basis: row.personalisation_basis,
      senderEmail: identity?.senderEmail ?? null, senderName: identity?.senderName ?? null, replyTo: identity?.replyTo ?? null }),
  };
}

/** Server configuration the send needs (names only; values are never shown). */
export function individualServerProblems(env: Env = process.env, unsubscribeReady: boolean, brevoKey: boolean): string[] {
  const p: string[] = [];
  if (env.NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED !== "true") p.push("The server switch NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED is off.");
  if (!brevoKey) p.push("BREVO_API_KEY isn't configured on the server.");
  if (!unsubscribeReady) p.push("Unsubscribe links aren't configured (NRR_PUBLIC_BASE_URL, NRR_UNSUBSCRIBE_SECRET).");
  return p;
}
