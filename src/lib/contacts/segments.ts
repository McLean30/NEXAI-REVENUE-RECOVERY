import { z } from "zod";
import { EFFECTIVE_ELIGIBILITY } from "./eligibility";

export const ACTIVITY_OPTIONS = {
  any: "Any purchase date",
  recent_6m: "Recently active (last 6 months)",
  over_6m: "Inactive 6+ months",
  over_12m: "Inactive 12+ months",
  over_24m: "Inactive 24+ months",
  due_annual: "Potentially due annual service (11–13 months)",
  unknown_date: "Purchase date unknown",
} as const;

export const LAST_CONTACT_OPTIONS = {
  any: "Any",
  never: "No marketing contact recorded",
  within_90d: "Contacted in the last 90 days",
  over_90d: "Not contacted for 90+ days (or never)",
  over_180d: "Not contacted for 180+ days (or never)",
} as const;

export const FOLLOWUP_OPTIONS = { any: "Any", active: "Follow-ups allowed", stopped: "Follow-ups stopped" } as const;

const textFilter = z.string().trim().max(100).optional();
const dateFilter = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("").transform(() => undefined));

/** Validated on the server before reaching SQL (values are always bound, never concatenated). */
export const segmentFiltersSchema = z
  .object({
    activity: z.enum(Object.keys(ACTIVITY_OPTIONS) as [keyof typeof ACTIVITY_OPTIONS]).optional(),
    purchase_from: dateFilter,
    purchase_to: dateFilter,
    service: textFilter,
    category: textFilter,
    customer_type: textFilter,
    eligibility: z.array(z.enum(EFFECTIVE_ELIGIBILITY)).max(EFFECTIVE_ELIGIBILITY.length).optional(),
    last_contact: z.enum(Object.keys(LAST_CONTACT_OPTIONS) as [keyof typeof LAST_CONTACT_OPTIONS]).optional(),
    followups: z.enum(Object.keys(FOLLOWUP_OPTIONS) as [keyof typeof FOLLOWUP_OPTIONS]).optional(),
  })
  .strict();

export type SegmentFilters = z.infer<typeof segmentFiltersSchema>;

/** Drop empty/default values so stored filters stay minimal and comparable. */
export function compactFilters(f: SegmentFilters): SegmentFilters {
  const out: SegmentFilters = {};
  if (f.activity && f.activity !== "any") out.activity = f.activity;
  if (f.purchase_from) out.purchase_from = f.purchase_from;
  if (f.purchase_to) out.purchase_to = f.purchase_to;
  if (f.service) out.service = f.service;
  if (f.category) out.category = f.category;
  if (f.customer_type) out.customer_type = f.customer_type;
  if (f.eligibility?.length) out.eligibility = f.eligibility;
  if (f.last_contact && f.last_contact !== "any") out.last_contact = f.last_contact;
  if (f.followups && f.followups !== "any") out.followups = f.followups;
  return out;
}

/** Starting points offered in the segment builder. */
export const SEGMENT_PRESETS: { name: string; description: string; filters: SegmentFilters }[] = [
  { name: "Recently active customers", description: "Purchased in the last 6 months.", filters: { activity: "recent_6m" } },
  { name: "Inactive 6+ months", description: "No purchase recorded for at least 6 months.", filters: { activity: "over_6m" } },
  { name: "Inactive 12+ months", description: "No purchase recorded for at least a year.", filters: { activity: "over_12m" } },
  { name: "Inactive 24+ months", description: "No purchase recorded for at least two years.", filters: { activity: "over_24m" } },
  { name: "Potentially due annual service", description: "Last purchase 11–13 months ago.", filters: { activity: "due_annual" } },
  { name: "Unknown purchase date", description: "No last purchase date on record.", filters: { activity: "unknown_date" } },
  { name: "Marketing-ineligible contacts", description: "Ineligible, unsubscribed or suppressed.", filters: { eligibility: ["ineligible", "unsubscribed", "suppressed"] } },
];

export function describeFilters(f: SegmentFilters): string[] {
  const parts: string[] = [];
  if (f.activity) parts.push(ACTIVITY_OPTIONS[f.activity]);
  if (f.purchase_from || f.purchase_to) parts.push(`Last purchase ${f.purchase_from ?? "…"} to ${f.purchase_to ?? "…"}`);
  if (f.service) parts.push(`Service contains “${f.service}”`);
  if (f.category) parts.push(`Category contains “${f.category}”`);
  if (f.customer_type) parts.push(`Customer type contains “${f.customer_type}”`);
  if (f.eligibility?.length) parts.push(`Eligibility: ${f.eligibility.length} state${f.eligibility.length > 1 ? "s" : ""}`);
  if (f.last_contact) parts.push(LAST_CONTACT_OPTIONS[f.last_contact]);
  if (f.followups) parts.push(FOLLOWUP_OPTIONS[f.followups]);
  return parts.length ? parts : ["All contacts"];
}
