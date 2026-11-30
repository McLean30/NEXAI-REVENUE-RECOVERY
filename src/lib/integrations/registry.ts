/**
 * Planned external integrations.
 *
 * This file is DESCRIPTIVE ONLY. Live integrations, demo mode only, aggregate
 * fictional data only: NRR 01 (Milestone 3, nrr01-*.ts) and NRR 02
 * (Milestone 4, nrr02-*.ts), NRR 03 in TEST MODE (Milestone 5, nrr03-*.ts:
 * safety block or simulated draft only), NRR 04 (Milestone 6, nrr04-*.ts:
 * reply analysis only, no outbound action). Nothing calls Brevo directly, and
 * BREVO_API_KEY is never read. Nothing calls OpenAI, Gmail or Outlook.
 * Mark a scenario "connected_tested" only after a successful real Make.com run.
 * Integrations:
 *
 *  - run exclusively on the server (Route Handlers / Server Actions);
 *  - read secrets from server-only environment variables, never NEXT_PUBLIC_*;
 *  - be scoped per client via `integration_references` in the database;
 *  - require explicit human approval before any email can be sent.
 */

export type IntegrationStatus = "not_connected" | "connected_untested" | "connected_tested" | "connected_safety_tested";

export const INTEGRATION_STATUS_LABELS: Record<IntegrationStatus, string> = {
  connected_tested: "Connected · tested",
  connected_safety_tested: "Connected · safety block tested",
  connected_untested: "Connected · awaiting live test",
  not_connected: "Not connected",
};

export interface PlannedIntegration {
  id: string;
  name: string;
  provider: "Make.com" | "Brevo" | "OpenAI" | "Supabase" | "Email inbox";
  purpose: string;
  milestone: number | string;
  status: IntegrationStatus;
  notes?: string;
}

export const MAKE_SCENARIOS: PlannedIntegration[] = [
  {
    id: "nrr-01",
    name: "NRR 01 – AI Customer & Campaign Analyser",
    provider: "Make.com",
    purpose: "Analyses business information and aggregated customer segments to recommend campaign opportunities.",
    milestone: 3,
    status: "connected_tested",
    notes: "Fictional demo data only: Customer Databases → Analyse Customer Database. Real Make.com run verified.",
  },
  {
    id: "nrr-02",
    name: "NRR 02 – AI Campaign Creator",
    provider: "Make.com",
    purpose: "Generates professional campaign email content from approved business information and strategy.",
    milestone: 4,
    status: "connected_tested",
    notes: "Fictional demo data only: after an analysis, Create Campaign Draft. Real Make.com run verified.",
  },
  {
    id: "nrr-03",
    name: "NRR 03 – Brevo Campaign Manager",
    provider: "Make.com",
    purpose: "Prepares approved email campaign drafts for Brevo.",
    milestone: 4,
    status: "connected_safety_tested",
    notes: "TEST MODE only: Campaign Studio → Prepare Campaign. Live run verified the expected safety block (no approval, eligibility unverified). Never creates a real Brevo campaign.",
  },
  {
    id: "nrr-04",
    name: "NRR 04 – AI Reply Analyser",
    provider: "Make.com",
    purpose: "Classifies incoming replies so interested customers can be handed to the business owner.",
    milestone: 6,
    status: "connected_untested",
    notes: "Fictional demo replies only: Replies & Leads → Analyse Customer Reply. Analysis only; never replies to customers. Awaiting a live dashboard test.",
  },
];

export const PLATFORM_INTEGRATIONS: PlannedIntegration[] = [
  { id: "supabase", name: "Supabase database & auth", provider: "Supabase", purpose: "Secure multi-client database, staff authentication and Row Level Security.", milestone: "2A", status: "not_connected" },
  { id: "brevo", name: "Brevo", provider: "Brevo", purpose: "Campaign drafts, approved sending and unsubscribe handling.", milestone: 4, status: "not_connected" },
  { id: "openai", name: "OpenAI", provider: "OpenAI", purpose: "Model configuration for analysis, copywriting and reply classification.", milestone: 3, status: "not_connected" },
  { id: "inbox", name: "Reply inbox", provider: "Email inbox", purpose: "Receiving campaign replies for classification.", milestone: 5, status: "not_connected" },
];

/** AI reply categories the NRR 04 analyser will use (Milestone 5). */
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
