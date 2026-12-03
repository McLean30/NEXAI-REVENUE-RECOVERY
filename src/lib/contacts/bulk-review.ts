import { z } from "zod";
import { compactFilters, segmentFiltersSchema } from "./segments";
import { SUPPRESSION_REASONS } from "./eligibility";

/**
 * Bulk marketing-eligibility review: the shared vocabulary and the checks
 * the owner sees before confirming. The database applies the same rules
 * again (nrr_apply_eligibility_batch) and has the final say.
 *
 * This is a record of the owner's review of evidence, not a legal
 * certification. It follows the ICO's direct-marketing guidance as
 * understood when it was written; see docs/phase2-import-and-eligibility.md.
 */

export const BULK_ACTIONS = ["record_evidence", "verify_eligible", "mark_pending_review", "mark_ineligible", "suppress"] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export const BULK_ACTION_LABELS: Record<BulkAction, { title: string; description: string; positive: boolean }> = {
  record_evidence: {
    title: "Record evidence (still needs verifying)",
    description: "Notes the evidence against each contact. They are NOT marketable until verified.",
    positive: true,
  },
  verify_eligible: {
    title: "Verify as eligible for email marketing",
    description: "Owner only. Contacts become eligible, subject to suppressions and the later pre-send checks.",
    positive: true,
  },
  mark_pending_review: { title: "Mark as pending review", description: "Flags contacts for a closer look. Changes nothing else.", positive: false },
  mark_ineligible: { title: "Mark as ineligible", description: "Contacts are kept out of campaign audiences.", positive: false },
  suppress: { title: "Suppress (opt-out, objection, bounce)", description: "Adds a permanent suppression. Lifting one later needs a written reason.", positive: false },
};

export const ROUTES = ["consent", "soft_opt_in", "corporate_subscriber"] as const;
export type Route = (typeof ROUTES)[number];

export const ROUTE_INFO: Record<Route, { title: string; summary: string; checks: { key: string; label: string }[]; defaultLawfulBasis: "consent" | "legitimate_interests" }> = {
  consent: {
    title: "Documented consent",
    summary:
      "Each person actively agreed to receive marketing emails from this business (for example an unticked box they ticked). You can show who, when, how and what they were told.",
    checks: [{ key: "consent_records_checked", label: "I have checked the consent records (who, when, how, and the wording shown) for these contacts." }],
    defaultLawfulBasis: "consent",
  },
  soft_opt_in: {
    title: "Soft opt-in (existing customers)",
    summary:
      "Details were collected during a sale or negotiations for a sale, marketing is only about this business's own similar products or services, and people could refuse when their details were collected and in every message.",
    checks: [
      { key: "details_from_sale", label: "These details were collected during a sale, or negotiations for a sale, of this business's own products or services." },
      { key: "opt_out_offered", label: "People were given a clear, simple chance to refuse marketing when their details were collected." },
      { key: "similar_products", label: "Emails will only be about this business's own similar products or services." },
      { key: "no_opt_outs", label: "None of these contacts has refused or opted out (checked against the business's own records)." },
    ],
    defaultLawfulBasis: "legitimate_interests",
  },
  corporate_subscriber: {
    title: "Corporate subscriber (business email)",
    summary:
      "The email account belongs to a company, LLP, Scottish partnership or public body. PECR's consent rule for emails doesn't apply to these, but UK GDPR still does for named people, and every email must identify the sender and offer an opt-out.",
    checks: [
      { key: "not_sole_traders", label: "None of these are sole traders or partnerships (other than Scottish partnerships), which count as individuals." },
      { key: "opt_out_in_every_message", label: "Every email will identify the business and include a simple way to opt out." },
      { key: "lia_completed", label: "A legitimate interests assessment has been completed and recorded (needed when relying on legitimate interests)." },
    ],
    defaultLawfulBasis: "legitimate_interests",
  },
};

export const OUTCOME_LABELS: Record<string, { label: string; tone: "neutral" | "warning" | "blocked" }> = {
  apply: { label: "Will change", tone: "neutral" },
  unchanged: { label: "Already in that state", tone: "neutral" },
  excluded_suppressed: { label: "Suppressed: suppression always takes priority", tone: "blocked" },
  excluded_opted_out: { label: "Has opted out", tone: "blocked" },
  excluded_ineligible: { label: "Marked ineligible: review individually", tone: "blocked" },
  excluded_no_email: { label: "No email address", tone: "blocked" },
  excluded_already_verified: { label: "Already verified: left as it is", tone: "blocked" },
  excluded_individual_subscriber: { label: "Classified as an individual, not a corporate subscriber", tone: "blocked" },
  flag_no_purchase_history: { label: "No purchase recorded: soft opt-in needs a previous sale or negotiation", tone: "warning" },
  flag_personal_email_domain: { label: "Personal email address (e.g. Gmail): may be an individual subscriber", tone: "warning" },
  flag_no_consent_date: { label: "No consent date of their own on record", tone: "warning" },
  flag_different_route_recorded: { label: "Consent evidence already recorded on a different basis", tone: "warning" },
};

export const outcomeLabel = (code: string) => OUTCOME_LABELS[code]?.label ?? code.replaceAll("_", " ");

/* ------------------------------------------------------------- schemas */

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

export const selectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("ids"), ids: z.array(uuid).min(1).max(5000) }).strict(),
  z
    .object({
      mode: z.literal("filter"),
      filters: segmentFiltersSchema,
      search: z.string().trim().max(200).optional(),
      exclude_ids: z.array(uuid).max(5000).optional(),
    })
    .strict(),
]);
export type Selection = z.infer<typeof selectionSchema>;

const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);

export const changeSchema = z
  .object({
    action: z.enum(BULK_ACTIONS),
    route: z.enum(ROUTES).optional(),
    subscriber_type: z.enum(["unknown", "individual", "corporate"]).optional(),
    lawful_basis: z.enum(["not_recorded", "consent", "legitimate_interests"]).optional(),
    evidence_source: optText(300),
    evidence_reference: optText(300),
    evidence_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("").transform(() => undefined)),
    permission_scope: optText(500),
    notes: optText(2000),
    limitations: optText(2000),
    suppression_reason: z.enum(SUPPRESSION_REASONS).optional(),
    confirmations: z.record(z.string().max(40), z.boolean()).default({}),
    confirmed_by_owner: z.boolean(),
  })
  .strict();
export type Change = z.infer<typeof changeSchema>;

/** What's missing before this change can be applied (mirrors the database). */
export function changeProblems(c: Change, today = new Date()): string[] {
  const p: string[] = [];
  const positive = BULK_ACTION_LABELS[c.action].positive;
  if (positive) {
    if (!c.route) p.push("Choose the eligibility route.");
    if (!c.evidence_source && !c.evidence_reference) p.push("Record where the evidence is held (a source or a reference).");
    if (c.route) {
      for (const k of ROUTE_INFO[c.route].checks) {
        if (k.key === "lia_completed" && c.lawful_basis !== "legitimate_interests") continue;
        if (!c.confirmations[k.key]) p.push(`Confirm: ${k.label}`);
      }
    }
    if (c.route === "corporate_subscriber") {
      if (c.subscriber_type !== "corporate") p.push("Confirm these are corporate subscribers.");
      if (!c.lawful_basis || c.lawful_basis === "not_recorded") p.push("Record the UK GDPR lawful basis.");
    }
  }
  if ((c.action === "mark_ineligible" || c.action === "suppress") && (c.notes ?? "").length < 10) p.push("Explain the reason (at least 10 characters).");
  if (c.action === "suppress" && !c.suppression_reason) p.push("Choose a suppression reason.");
  if (c.evidence_date && c.evidence_date > today.toISOString().slice(0, 10)) p.push("The evidence date can't be in the future.");
  if (!c.confirmations.reviewed_evidence) p.push("Confirm you have reviewed the evidence for these contacts.");
  return p;
}

/** The payload sent to the database: only the fields relevant to the chosen action. */
export function toDatabaseChange(c: Change): Record<string, unknown> {
  const positive = BULK_ACTION_LABELS[c.action].positive;
  return {
    action: c.action,
    ...(positive
      ? {
          route: c.route,
          subscriber_type: c.subscriber_type ?? "unknown",
          lawful_basis: c.lawful_basis ?? "not_recorded",
          evidence_source: c.evidence_source,
          evidence_reference: c.evidence_reference,
          evidence_date: c.evidence_date,
          permission_scope: c.permission_scope,
        }
      : {}),
    notes: c.notes,
    limitations: c.limitations,
    suppression_reason: c.action === "suppress" ? c.suppression_reason : undefined,
    confirmations: c.confirmations,
    confirmed_by_owner: c.confirmed_by_owner,
  };
}

export function toDatabaseSelection(s: Selection): Record<string, unknown> {
  return s.mode === "ids" ? s : { ...s, filters: compactFilters(s.filters) };
}

export interface BatchPreview {
  selected: number;
  apply: number;
  unchanged: number;
  by_outcome: Record<string, number>;
  not_applied: { id: string; name: string | null; email: string | null; phone: string | null; outcome: string }[];
}
