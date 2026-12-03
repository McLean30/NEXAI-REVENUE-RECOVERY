"use server";

/**
 * Demo mode only: search the fictional customer database so a person can link
 * a fictional reply to a fictional customer. The fictional database stays on
 * the server; only the matches are returned. Requires a valid demo session.
 */

import { cookies } from "next/headers";
import { IS_DEMO_MODE } from "@/lib/config";
import { DEMO_SESSION_COOKIE, getDemoAccessPassword, verifyDemoSessionToken } from "@/lib/auth/demo-session";
import { getDemoContacts, SUPPRESSION_STATUSES, type DemoContact } from "@/lib/demo/customer-database";
import { matchCustomer } from "@/lib/attribution/customer-match";
import type { LeadContact } from "@/lib/replies/lead-types";

/** A fictional contact in the lead shape. Nothing is invented: no phone or reference exists, so none is shown. */
function demoLeadContact(c: DemoContact, clientId: string): LeadContact {
  const suppressed = c.suppressionStatus !== "not_suppressed";
  return {
    id: c.id, clientId, name: `${c.firstName} ${c.lastName}`, email: c.email, phone: null, customerReference: null,
    customerType: null, previousService: c.previousService, previousCategory: c.previousServiceCategory, lastPurchaseDate: c.lastServiceDate,
    // Demo contacts are never verified eligible.
    marketing: c.suppressionStatus === "unsubscribed" ? "unsubscribed" : suppressed ? "suppressed" : "not_eligible",
    suppressionReason: suppressed ? SUPPRESSION_STATUSES[c.suppressionStatus] : null,
    followupsStopped: false,
  };
}

export async function searchDemoLeadContactsAction(clientId: unknown, query: unknown): Promise<{ ok: true; data: LeadContact[] } | { ok: false; message: string }> {
  if (!IS_DEMO_MODE) return { ok: false, message: "Not available." };
  const check = await verifyDemoSessionToken((await cookies()).get(DEMO_SESSION_COOKIE)?.value, getDemoAccessPassword());
  if (!check.valid) return { ok: false, message: "Your demo session has ended. Please sign in again." };
  if (typeof clientId !== "string" || typeof query !== "string" || clientId.length > 64 || query.length > 200) return { ok: false, message: "Invalid search." };
  const contacts = getDemoContacts(clientId).map((c) => demoLeadContact(c, clientId));
  const m = matchCustomer(query, contacts);
  return { ok: true, data: m.kind === "exact" ? [m.contact] : m.kind === "suggestions" ? m.contacts : [] };
}
