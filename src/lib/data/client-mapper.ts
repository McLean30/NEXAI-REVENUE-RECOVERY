import { INDUSTRIES, type ActivityEvent, type ActivityType, type Client, type ClientInput, type Industry } from "@/lib/types/domain";
import type { NrrAuditEventRow, NrrClientRow } from "@/lib/types/database";

/** Map a database row to the UI's `Client` shape. */
export function clientFromRow(row: NrrClientRow): Client {
  const industry = (INDUSTRIES as readonly string[]).includes(row.industry) ? (row.industry as Industry) : "Other";
  return {
    id: row.id,
    businessName: row.business_name,
    industry,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone ?? "",
    websiteUrl: row.website_url ?? "",
    businessDescription: row.business_description ?? "",
    servicesOffered: row.services_offered ?? [],
    approxDatabaseSize: row.approx_database_size,
    commissionRate: Number(row.commission_rate),
    status: row.status,
    internalNotes: row.internal_notes ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    statusBeforeArchive: row.status_before_archive,
  };
}

/**
 * Columns written for an insert/update. Status is excluded: archiving and
 * restoring are separate, explicit operations.
 */
export function clientInputToRow(input: ClientInput) {
  return {
    business_name: input.businessName,
    industry: input.industry,
    contact_name: input.contactName,
    contact_email: input.contactEmail,
    contact_phone: input.contactPhone,
    website_url: input.websiteUrl,
    business_description: input.businessDescription,
    services_offered: input.servicesOffered,
    approx_database_size: input.approxDatabaseSize,
    commission_rate: input.commissionRate,
    internal_notes: input.internalNotes,
  } satisfies Partial<NrrClientRow>;
}

const ACTION_TYPES: Record<string, ActivityType> = {
  client_created: "client_created",
  client_updated: "client_updated",
  client_status_changed: "status_changed",
  client_archived: "client_archived",
  client_restored: "client_restored",
};

export function activityFromAuditRow(row: NrrAuditEventRow): ActivityEvent {
  return {
    id: String(row.id),
    clientId: row.client_id ?? "",
    type: ACTION_TYPES[row.action] ?? "note",
    summary: row.summary,
    actor: row.actor_name ?? "Unknown user",
    occurredAt: row.occurred_at,
  };
}
