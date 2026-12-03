/**
 * Finding the customer record for a reply or sale. Conservative: an exact
 * email, phone or customer reference is a match; a name is only ever a
 * suggestion for a person to confirm. Nothing here links anything by itself.
 * Pure and browser-safe; no customer data leaves the caller.
 */

export interface MatchableContact {
  id: string;
  email: string | null;
  phone: string | null;
  customerReference: string | null;
  name: string | null;
}

export type CustomerMatch<T> =
  | { kind: "exact"; contact: T; on: "email" | "phone" | "reference" }
  | { kind: "suggestions"; contacts: T[] }
  | { kind: "none" };

const digits = (s: string) => s.replace(/\D/g, "").replace(/^44/, "0");

export function matchCustomer<T extends MatchableContact>(query: string, contacts: readonly T[], limit = 8): CustomerMatch<T> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return { kind: "none" };
  if (q.includes("@")) {
    const hits = contacts.filter((c) => c.email?.toLowerCase() === q);
    return hits.length === 1 ? { kind: "exact", contact: hits[0], on: "email" } : hits.length > 1 ? { kind: "suggestions", contacts: hits.slice(0, limit) } : { kind: "none" };
  }
  const d = digits(q);
  if (d.length >= 9 && /^[\d\s()+-]+$/.test(q)) {
    const hits = contacts.filter((c) => c.phone && digits(c.phone) === d);
    return hits.length === 1 ? { kind: "exact", contact: hits[0], on: "phone" } : hits.length > 1 ? { kind: "suggestions", contacts: hits.slice(0, limit) } : { kind: "none" };
  }
  const ref = contacts.filter((c) => c.customerReference?.toLowerCase() === q);
  if (ref.length === 1) return { kind: "exact", contact: ref[0], on: "reference" };
  const words = q.split(/\s+/).filter(Boolean);
  const named = contacts.filter((c) => {
    const hay = `${c.name ?? ""} ${c.customerReference ?? ""} ${c.email ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return named.length ? { kind: "suggestions", contacts: named.slice(0, limit) } : { kind: "none" };
}
