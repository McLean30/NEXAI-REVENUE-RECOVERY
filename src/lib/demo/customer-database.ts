import "server-only";
/**
 * FICTIONAL DEMO CUSTOMER DATABASE — ABC Plumbing & Heating (Milestone 2B demo).
 *
 * Exactly 100 invented customers, generated deterministically in code. Names
 * are random pairings of common first names and surnames; every email uses the
 * reserved `.example` domain (RFC 2606), so it can never reach anyone. There
 * are no telephone numbers, addresses or other personal details.
 *
 * This module is server-only and never touches Supabase. The shared demo
 * password therefore only ever reaches this fictional data, and protected
 * Supabase tables (and their RLS policies) are not involved at all.
 *
 * The data is read-only and identical on every device and for every viewer.
 */

import { DEMO_CLIENT_IDS } from "./seed";

/** Fictional "today" used for recency, so figures stay stable. */
export const DEMO_AS_OF = "2026-11-29";
export const DEMO_DATABASE_SIZE = 100;
export const DEMO_EMAIL_DOMAIN = "abc-customers.example";

export const DEMO_BUSINESS = {
  clientId: DEMO_CLIENT_IDS.abc,
  businessName: "ABC Plumbing & Heating",
  industry: "Plumbing and Heating",
  location: "United Kingdom",
  status: "Demo Client",
  businessDescription:
    "Family-run plumbing and heating firm serving homeowners across a fictional UK town and surrounding villages, with a strong base of repeat boiler-service customers.",
  services: ["Annual boiler servicing", "Boiler and central heating installation", "Bathroom repairs", "Emergency call-outs", "Power flushing"],
  targetCustomer: "Past residential customers who have not booked a service recently",
  campaignGoal: "Reactivate past customers who are due or overdue a boiler service or heating check",
  /** Approved fictional brand tone (used by NRR 02 only). */
  brandTone:
    "Friendly, professional and reassuring. Use clear, natural British English with a helpful, trustworthy local-business feel. Avoid jargon, pushy sales language, exaggerated claims and unapproved offers.",
} as const;

export const DEMO_SEGMENTS = {
  boiler_service: { label: "Past boiler service customers", category: "Boiler servicing", count: 30 },
  bathroom_repair: { label: "Past bathroom repair customers", category: "Bathroom repairs", count: 20 },
  heating_installation: { label: "Past heating installation customers", category: "Heating installation", count: 15 },
  other: { label: "Other historical customers", category: "General plumbing", count: 35 },
} as const;
export type DemoSegment = keyof typeof DEMO_SEGMENTS;
export const DEMO_SEGMENT_KEYS = Object.keys(DEMO_SEGMENTS) as DemoSegment[];

export const CUSTOMER_STATUSES = { active: "Active (serviced within 12 months)", lapsed: "Lapsed (12–24 months)", dormant: "Dormant (24+ months)" } as const;
export type CustomerStatus = keyof typeof CUSTOMER_STATUSES;

export const SUPPRESSION_STATUSES = {
  not_suppressed: "Not suppressed",
  unsubscribed: "Suppressed: unsubscribed",
  hard_bounce: "Suppressed: hard bounce",
  marketing_objection: "Suppressed: marketing objection",
} as const;
export type SuppressionStatus = keyof typeof SUPPRESSION_STATUSES;

/** Every demo contact starts NOT VERIFIED; nobody is verified eligible. */
export type MarketingEligibility = "not_verified";

/** What the dashboard shows. Suppression always makes a contact ineligible. */
export type EligibilityIndicator = "eligible" | "ineligible" | "unverified";
export const ELIGIBILITY_INDICATOR_LABELS: Record<EligibilityIndicator, string> = {
  eligible: "Eligible",
  ineligible: "Ineligible",
  unverified: "Unverified",
};

export interface DemoContact {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  segment: DemoSegment;
  previousService: string;
  previousServiceCategory: string;
  lastServiceDate: string;
  customerStatus: CustomerStatus;
  marketingEligibility: MarketingEligibility;
  suppressionStatus: SuppressionStatus;
}

const FIRST = [
  "Amelia", "Oliver", "Isla", "George", "Ava", "Harry", "Mia", "Noah", "Ella", "Jack", "Grace", "Leo", "Freya", "Oscar", "Lily",
  "Arthur", "Sophie", "Charlie", "Evie", "Thomas", "Poppy", "Alfie", "Ruby", "Henry", "Daisy", "Jacob", "Chloe", "Freddie", "Holly",
  "William", "Esme", "James", "Millie", "Joshua", "Imogen", "Samuel", "Phoebe", "Edward", "Rosie", "Daniel", "Matilda", "Lewis",
  "Hannah", "Ethan", "Zara", "Max", "Erin", "Callum", "Niamh", "Rhys",
];
const LAST = [
  "Hart", "Fletcher", "Barnes", "Whitaker", "Lowe", "Pritchard", "Holloway", "Marsh", "Kendall", "Ashby", "Thornton", "Bell",
  "Carver", "Drummond", "Ellison", "Forsyth", "Garner", "Hale", "Ingram", "Jarvis", "Kirby", "Lambert", "Mercer", "Norris",
  "Oakley", "Parry", "Quinlan", "Rowe", "Sheridan", "Tate", "Underwood", "Vaughan", "Wardle", "Yates", "Abbott", "Bramley",
  "Coates", "Denton", "Eastwood", "Fenwick", "Gilmore", "Harding", "Iveson", "Jennings", "Kemp", "Linley", "Moss", "Nash",
  "Overton", "Pickering",
];
const SERVICES: Record<DemoSegment, string[]> = {
  boiler_service: ["Annual boiler service", "Boiler service and safety check", "Boiler service and gas safety record"],
  bathroom_repair: ["Leaking shower repair", "Toilet cistern repair", "Bath tap replacement", "Bathroom leak repair"],
  heating_installation: ["Combi boiler installation", "Central heating installation", "Radiator installation"],
  other: ["Emergency call-out", "Burst pipe repair", "Power flushing", "Outside tap installation", "Water pressure check"],
};
/** Days before DEMO_AS_OF: [min, max] per segment, giving a realistic recency mix. */
const AGE_RANGE: Record<DemoSegment, [number, number]> = {
  boiler_service: [60, 1100],
  bathroom_repair: [30, 1400],
  heating_installation: [200, 1700],
  other: [20, 1800],
};
/** Positions (1-based) of suppressed contacts, with reasons. */
const SUPPRESSED: Record<number, SuppressionStatus> = {
  7: "unsubscribed", 23: "hard_bounce", 41: "unsubscribed", 58: "marketing_objection", 77: "unsubscribed", 94: "hard_bounce",
};

/** Small deterministic PRNG (mulberry32) so the data is the same everywhere. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY_MS = 86_400_000;
export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / DAY_MS);
}

export function customerStatusFor(lastServiceDate: string, asOf = DEMO_AS_OF): CustomerStatus {
  const d = daysBetween(lastServiceDate, asOf);
  return d < 365 ? "active" : d < 730 ? "lapsed" : "dormant";
}

export function eligibilityIndicator(c: Pick<DemoContact, "marketingEligibility" | "suppressionStatus">): EligibilityIndicator {
  if (c.suppressionStatus !== "not_suppressed") return "ineligible";
  return c.marketingEligibility === "not_verified" ? "unverified" : "eligible";
}

function generate(): DemoContact[] {
  const rand = prng(20261129);
  const out: DemoContact[] = [];
  let i = 0;
  for (const segment of DEMO_SEGMENT_KEYS) {
    for (let k = 0; k < DEMO_SEGMENTS[segment].count; k++, i++) {
      const firstName = FIRST[i % FIRST.length];
      const lastName = LAST[(i * 3 + Math.floor(i / FIRST.length) * 7) % LAST.length];
      const n = i + 1;
      const [min, max] = AGE_RANGE[segment];
      const age = Math.floor(min + rand() * (max - min));
      const lastServiceDate = new Date(Date.parse(DEMO_AS_OF) - age * DAY_MS).toISOString().slice(0, 10);
      const services = SERVICES[segment];
      out.push({
        id: `abc-demo-${String(n).padStart(3, "0")}`,
        firstName,
        lastName,
        email: `${firstName}.${lastName}.${String(n).padStart(3, "0")}@${DEMO_EMAIL_DOMAIN}`.toLowerCase(),
        segment,
        previousService: services[Math.floor(rand() * services.length)],
        previousServiceCategory: DEMO_SEGMENTS[segment].category,
        lastServiceDate,
        customerStatus: customerStatusFor(lastServiceDate),
        marketingEligibility: "not_verified",
        suppressionStatus: SUPPRESSED[n] ?? "not_suppressed",
      });
    }
  }
  return out;
}

const CONTACTS: readonly DemoContact[] = Object.freeze(generate());

/** All fictional contacts for a demo client (only ABC has a database). */
export function getDemoContacts(clientId: string = DEMO_CLIENT_IDS.abc): readonly DemoContact[] {
  return clientId === DEMO_CLIENT_IDS.abc ? CONTACTS : [];
}

export function getDemoContact(id: string): DemoContact | null {
  return CONTACTS.find((c) => c.id === id) ?? null;
}

// --- Querying ---------------------------------------------------------------

export const RECENCY_BUCKETS = {
  "0-6m": { label: "0–6 months", min: 0, max: 183 },
  "6-12m": { label: "6–12 months", min: 183, max: 365 },
  "12-24m": { label: "12–24 months", min: 365, max: 730 },
  "24m+": { label: "24+ months", min: 730, max: Infinity },
} as const;
export type RecencyBucket = keyof typeof RECENCY_BUCKETS;

export function recencyBucket(lastServiceDate: string, asOf = DEMO_AS_OF): RecencyBucket {
  const d = daysBetween(lastServiceDate, asOf);
  return (Object.keys(RECENCY_BUCKETS) as RecencyBucket[]).find((k) => d >= RECENCY_BUCKETS[k].min && d < RECENCY_BUCKETS[k].max)!;
}

export interface DemoContactQuery {
  search?: string;
  segment?: string;
  eligibility?: string;
  status?: string;
  recency?: string;
}

const isKey = <T extends object>(obj: T, k: string | undefined): k is Extract<keyof T, string> => Boolean(k) && Object.hasOwn(obj, k!);

/** Filter + search. Unknown filter values are ignored, never trusted. */
export function queryDemoContacts(contacts: readonly DemoContact[], q: DemoContactQuery): DemoContact[] {
  const term = (q.search ?? "").trim().toLowerCase().slice(0, 100);
  return contacts.filter((c) => {
    if (isKey(DEMO_SEGMENTS, q.segment) && c.segment !== q.segment) return false;
    if (isKey(ELIGIBILITY_INDICATOR_LABELS, q.eligibility) && eligibilityIndicator(c) !== q.eligibility) return false;
    if (isKey(CUSTOMER_STATUSES, q.status) && c.customerStatus !== q.status) return false;
    if (isKey(RECENCY_BUCKETS, q.recency) && recencyBucket(c.lastServiceDate) !== q.recency) return false;
    if (term) {
      const hay = `${c.firstName} ${c.lastName} ${c.email} ${c.id} ${c.previousService}`.toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });
}

export interface DemoDatabaseStats {
  total: number;
  bySegment: Record<DemoSegment, number>;
  byIndicator: Record<EligibilityIndicator, number>;
  byStatus: Record<CustomerStatus, number>;
  suppressed: number;
}

export function demoDatabaseStats(contacts: readonly DemoContact[]): DemoDatabaseStats {
  const s: DemoDatabaseStats = {
    total: contacts.length,
    bySegment: { boiler_service: 0, bathroom_repair: 0, heating_installation: 0, other: 0 },
    byIndicator: { eligible: 0, ineligible: 0, unverified: 0 },
    byStatus: { active: 0, lapsed: 0, dormant: 0 },
    suppressed: 0,
  };
  for (const c of contacts) {
    s.bySegment[c.segment]++;
    s.byIndicator[eligibilityIndicator(c)]++;
    s.byStatus[c.customerStatus]++;
    if (c.suppressionStatus !== "not_suppressed") s.suppressed++;
  }
  return s;
}
