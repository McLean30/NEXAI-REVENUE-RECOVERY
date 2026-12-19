/** Permanent client deletion: shared types and helpers (browser and server). */

export interface DeletionCounts {
  contacts: number; imports: number; eligibilityReviews: number; suppressions: number; segments: number; analyses: number;
  campaigns: number; replies: number; leadActions: number; inboundMessages: number; revenueEntries: number;
}

export interface BrevoDraftRef { brevoCampaignId: string; campaignName: string; brevoStatus: string | null }
export interface BrevoListRef { listId: string; listName: string | null; campaignName: string }
export interface BrevoAssets { folderName: string; drafts: BrevoDraftRef[]; lists: BrevoListRef[] }

export interface ClientDeletionSummary {
  clientId: string;
  businessName: string;
  status: string;
  counts: DeletionCounts;
  salesPence: number;
  commissionPence: number;
  brevo: BrevoAssets;
  /** The Brevo clean-up scenario is configured, so Brevo clean-up can be requested. */
  brevoCleanupAvailable: boolean;
}

/** What happened to one Brevo item. "manual" = not attempted: remove it in Brevo yourself. */
export type BrevoItemStatus = "manual" | "deleted" | "not_found" | "skipped" | "failed" | "unconfirmed";
export interface BrevoItemReport { type: "list" | "draft_campaign"; id: string; name: string; status: BrevoItemStatus; detail: string | null }

export interface ClientDeletionReport {
  businessName: string;
  deleted: Record<string, number>;
  brevo: {
    /** not_requested | not_configured | requested (see the items for what Brevo confirmed) | failed (Make.com didn't answer usefully). */
    cleanup: "none_needed" | "not_requested" | "not_configured" | "requested" | "failed";
    folderName: string;
    items: BrevoItemReport[];
  };
}

/** sessionStorage key for the Clients page notice shown after a deletion. */
export const DELETION_NOTICE_KEY = "nrr.clientDeleted";

const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : []);

/** One Brevo folder per client (matches the NRR 05 naming). */
export function folderNameFor(businessName: string): string {
  const clean = businessName.replace(/[\u0000-\u001f\u007f|]+/g, " ").replace(/\s+/g, " ").trim() || "Client";
  return `NRR | ${clean.length > 60 ? `${clean.slice(0, 59).trimEnd()}…` : clean}`;
}

export function brevoAssetsFrom(json: unknown, businessName: string): BrevoAssets {
  const o = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  return {
    folderName: folderNameFor(businessName),
    drafts: arr(o.draft_campaigns).map((d) => ({ brevoCampaignId: str(d.brevo_campaign_id), campaignName: str(d.campaign_name), brevoStatus: d.brevo_status ? str(d.brevo_status) : null }))
      .filter((d) => d.brevoCampaignId),
    lists: arr(o.lists).map((l) => ({ listId: str(l.list_id), listName: l.list_name ? str(l.list_name) : null, campaignName: str(l.campaign_name) }))
      .filter((l) => l.listId),
  };
}

export function summaryFromRpc(json: unknown, brevoCleanupAvailable: boolean): ClientDeletionSummary | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  const c = (o.counts ?? {}) as Record<string, unknown>;
  const r = (o.revenue ?? {}) as Record<string, unknown>;
  const businessName = str(o.business_name);
  return {
    clientId: str(o.client_id), businessName, status: str(o.status),
    counts: {
      contacts: int(c.contacts), imports: int(c.imports), eligibilityReviews: int(c.eligibility_reviews), suppressions: int(c.suppressions),
      segments: int(c.segments), analyses: int(c.analyses), campaigns: int(c.campaigns), replies: int(c.replies),
      leadActions: int(c.lead_actions), inboundMessages: int(c.inbound_messages), revenueEntries: int(c.revenue_entries),
    },
    salesPence: int(r.sales_pence), commissionPence: int(r.commission_pence),
    brevo: brevoAssetsFrom(o.brevo, businessName),
    brevoCleanupAvailable,
  };
}

/** The Brevo items to report, with the outcome Make.com confirmed for each (if any). */
export function brevoItemReports(
  assets: BrevoAssets,
  confirmed: { type: "list" | "draft_campaign"; id: string; outcome: Exclude<BrevoItemStatus, "manual" | "unconfirmed">; detail: string | null }[] | null,
): BrevoItemReport[] {
  const find = (type: "list" | "draft_campaign", id: string) => confirmed?.find((r) => r.type === type && r.id === id);
  const status = (type: "list" | "draft_campaign", id: string): { status: BrevoItemStatus; detail: string | null } => {
    if (!confirmed) return { status: "manual", detail: null };
    const r = find(type, id);
    return r ? { status: r.outcome, detail: r.detail } : { status: "unconfirmed", detail: null };
  };
  return [
    ...assets.lists.map((l) => ({ type: "list" as const, id: l.listId, name: l.listName ?? `List for ${l.campaignName}`, ...status("list", l.listId) })),
    ...assets.drafts.map((d) => ({ type: "draft_campaign" as const, id: d.brevoCampaignId, name: d.campaignName, ...status("draft_campaign", d.brevoCampaignId) })),
  ];
}

export const BREVO_STATUS_LABELS: Record<BrevoItemStatus, string> = {
  manual: "Remove in Brevo yourself",
  deleted: "Deleted in Brevo (confirmed)",
  not_found: "Not found in Brevo (already gone)",
  skipped: "Not deleted (Brevo said it isn't an unsent draft)",
  failed: "Brevo couldn't delete it: remove it yourself",
  unconfirmed: "Not confirmed: check in Brevo",
};
