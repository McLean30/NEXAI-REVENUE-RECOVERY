import type { Client, ClientInput, Industry } from "@/lib/types/domain";
import { INDUSTRIES } from "@/lib/types/domain";
import type { ClientContactRow, ClientRow } from "@/lib/types/database";

/**
 * Mapping between database rows and the UI's `Client` shape. Used by the
 * Supabase repository in Milestone 2; covered by tests now so the mapping is
 * ready and the domain/database types cannot silently drift apart.
 */
export function clientFromRows(row: ClientRow, primaryContact: ClientContactRow | null): Client {
  const industry = (INDUSTRIES as readonly string[]).includes(row.industry) ? (row.industry as Industry) : "Other";
  return {
    id: row.id,
    businessName: row.business_name,
    industry,
    contactName: primaryContact?.full_name ?? "",
    contactEmail: primaryContact?.email ?? "",
    contactPhone: primaryContact?.phone ?? "",
    websiteUrl: row.website_url ?? "",
    businessDescription: row.business_description ?? "",
    servicesOffered: row.services_offered,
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

/** Columns written to `clients` for an insert/update (contact is stored separately). */
export function clientInputToRow(input: ClientInput) {
  return {
    business_name: input.businessName,
    industry: input.industry,
    website_url: input.websiteUrl || null,
    business_description: input.businessDescription || null,
    services_offered: input.servicesOffered,
    approx_database_size: input.approxDatabaseSize,
    commission_rate: input.commissionRate,
    status: input.status,
    internal_notes: input.internalNotes || null,
  } satisfies Partial<ClientRow>;
}

export function primaryContactFromInput(input: ClientInput, clientId: string) {
  return {
    client_id: clientId,
    full_name: input.contactName,
    email: input.contactEmail || null,
    phone: input.contactPhone || null,
    is_primary: true,
  } satisfies Partial<ClientContactRow>;
}
