/**
 * Integration statuses shown in the dashboard. DESCRIPTIVE ONLY: nothing here
 * calls Make.com or Brevo, and no status is checked in real time.
 *
 * Three different things are kept apart:
 *  - the HISTORICAL test result recorded here (a dated run from the live
 *    dashboard; it doesn't say the scenario is on today);
 *  - whether this server is SET UP for the scenario (its setting is present),
 *    read from the environment by the page, without contacting anything;
 *  - a RECENT connection check, which lives in the Integration Control Centre
 *    (Settings → Integrations), never here.
 * Update a status only after a real run proves it, and record what was proven.
 */

export type IntegrationStatus = "live_tested" | "connected_untested" | "not_connected" | "live" | "not_built";

export const INTEGRATION_STATUS_LABELS: Record<IntegrationStatus, string> = {
  live_tested: "Tested from the live dashboard",
  connected_untested: "Configured · not yet tested",
  not_connected: "Not connected",
  live: "Live",
  not_built: "Not built yet",
};

export interface PlannedIntegration {
  id: string;
  name: string;
  provider: "Make.com" | "Brevo" | "OpenAI" | "Supabase" | "Email inbox";
  purpose: string;
  milestone: number | string;
  status: IntegrationStatus;
  /** Date of the verified test (YYYY-MM-DD), when status is live_tested. */
  verifiedOn?: string;
  /** Exactly what the test proved, and its limits. */
  evidence?: string;
  /** Server setting that must be present for this scenario to be usable here (never its value). */
  setting?: string;
  notes?: string;
}

export const MAKE_SCENARIOS: PlannedIntegration[] = [
  {
    id: "nrr-01",
    name: "NRR 01 – AI Customer & Campaign Analyser",
    provider: "Make.com",
    purpose: "Analyses business information and aggregated customer segments to recommend campaign opportunities.",
    milestone: 3,
    status: "live_tested",
    verifiedOn: "2026-12-02",
    evidence: "Analysed a client database from the live dashboard (aggregate counts only, test mode) and saved the result.",
    setting: "MAKE_NRR01_WEBHOOK_URL",
  },
  {
    id: "nrr-02",
    name: "NRR 02 – AI Campaign Creator",
    provider: "Make.com",
    purpose: "Writes campaign email drafts from a saved analysis, the business details and the brand tone.",
    milestone: 4,
    status: "live_tested",
    verifiedOn: "2026-12-02",
    evidence: "Created and saved a campaign draft from the live dashboard (test mode). Drafts still need review and owner approval before any sending.",
    setting: "MAKE_NRR02_WEBHOOK_URL",
  },
  {
    id: "nrr-03",
    name: "NRR 03 – Brevo Campaign Manager",
    provider: "Make.com",
    purpose: "Creates the unsent Brevo draft for a bulk campaign. NRR 03 itself never sends or schedules.",
    milestone: 4,
    status: "live_tested",
    verifiedOn: "2026-12-02",
    evidence: "Test run: returned the expected safety block, then created one unsent Brevo draft with no recipients.",
    setting: "MAKE_NRR03_WEBHOOK_URL",
  },
  {
    id: "nrr-04",
    name: "NRR 04 – AI Reply Analyser",
    provider: "Make.com",
    purpose: "Classifies a customer reply and suggests a next step for a person to take.",
    milestone: 6,
    status: "live_tested",
    verifiedOn: "2026-12-02",
    evidence: "Test run: classified a reply pasted into the live dashboard. It also classifies captured replies when reply capture (NRR 06) is on. It never replies to customers.",
    setting: "MAKE_NRR04_WEBHOOK_URL",
  },
  {
    id: "nrr-05",
    name: "NRR 05 – Brevo Audience Sync",
    provider: "Make.com",
    purpose: "Puts a reviewed segment campaign's verified eligible recipients into that campaign's own Brevo list. Never sends or schedules.",
    milestone: "Phase 6",
    status: "live_tested",
    verifiedOn: "2026-12-06",
    evidence: "Test run: put the reviewed recipients of 3 campaigns into their own Brevo lists from the live dashboard. Without it, the CSV export is the fallback.",
    setting: "MAKE_NRR05_WEBHOOK_URL",
  },
  {
    id: "nrr-06",
    name: "NRR 06 – Reply Capture & Routing",
    provider: "Make.com",
    purpose: "Receives the copy of each campaign reply forwarded from a client's registered mailbox and stores it in NRR; NRR 04 then classifies it.",
    milestone: "Reply tracking",
    status: "live_tested",
    verifiedOn: "2026-12-10",
    evidence: "Test run: 3 forwarded replies were captured into the live dashboard. Capture only works while it is switched on for the server.",
    setting: "NRR_INBOUND_REPLIES_ENABLED",
  },
  {
    id: "nrr-07",
    name: "Brevo Clean-up (optional)",
    provider: "Make.com",
    purpose: "Optional: after a client is deleted, removes the Brevo lists and unsent drafts NRR created for it. Never deletes contacts.",
    milestone: "Client deletion",
    status: "not_connected",
    evidence: "No test recorded. Until it is set up, deleted clients' Brevo items are listed for manual removal.",
    setting: "MAKE_BREVO_CLEANUP_WEBHOOK_URL",
  },
];

export const PLATFORM_INTEGRATIONS: PlannedIntegration[] = [
  { id: "supabase", name: "Supabase database & auth", provider: "Supabase", purpose: "Database, owner sign-in and Row Level Security.", milestone: "2A", status: "live" },
  { id: "brevo", name: "Brevo", provider: "Brevo", purpose: "Bulk campaigns: unsent drafts through NRR 03, then an owner-approved send from the dashboard. Individually personalised emails: sent one by one through Brevo. Each route is off unless switched on for the server.", milestone: 4, status: "not_connected" },
  { id: "openai", name: "OpenAI", provider: "OpenAI", purpose: "Used inside the Make.com scenarios; not called by the dashboard.", milestone: 3, status: "not_connected" },
  { id: "inbox", name: "Reply inbox", provider: "Email inbox", purpose: "Automatic capture of campaign replies (NRR 06), then classification (NRR 04). Works only while capture is switched on for the server.", milestone: 5, status: "not_connected" },
];

/** "2 Dec 2026" for a YYYY-MM-DD verification date. */
export function formatVerifiedOn(date: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

/** Reply categories (descriptive list). */
export const REPLY_CATEGORIES = [
  "Interested",
  "Pricing Question",
  "Booking Request",
  "General Question",
  "Not Interested",
  "Unsubscribe Request",
  "Complaint",
  "Out of Office",
  "Unclear",
] as const;

export const SALE_STATUSES = [
  "Interested",
  "Contacted",
  "Appointment Booked",
  "Quote Sent",
  "Sale Confirmed",
  "Paid",
  "Not Converted",
  "Cancelled",
] as const;

export const COMMISSION_STATUSES = [
  "Pending Verification",
  "Earned",
  "Invoiced",
  "Due",
  "Paid",
  "Adjusted",
] as const;
