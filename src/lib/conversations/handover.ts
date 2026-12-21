/**
 * The client-facing handover: minimum necessary details, the customer's own
 * words kept distinct from verified facts, and caveats (a preferred date is not
 * a booking). Never includes internal notes, commission, unrelated history or
 * prompts. The person reviewing can edit the summary before confirming.
 */
export interface HandoverFactInput { key: string; value: string; source: "customer_statement" | "operator_verified" }
export interface HandoverDraft { summary: string; details: Record<string, string>; caveats: string[]; callbackRequested: boolean }

const DETAIL_KEYS: Record<string, string> = { service: "service", location: "area", urgency: "urgency", requested_time: "requested_time", job_details: "job_details", quote_ref: "quote_ref" };

export function buildHandover(input: { customerFirstName: string | null; contactMethod: "phone" | "email" | "sms" | null; contactValue: string | null; facts: HandoverFactInput[] }): HandoverDraft {
  const best = new Map<string, HandoverFactInput>();
  for (const f of input.facts) {
    const cur = best.get(f.key);
    if (!cur || (cur.source === "customer_statement" && f.source === "operator_verified")) best.set(f.key, f);
  }
  const details: Record<string, string> = {};
  if (input.customerFirstName) details.customer_name = input.customerFirstName;
  if (input.contactMethod) details.contact_method = input.contactMethod;
  if (input.contactValue) details.contact_value = input.contactValue;
  for (const [key, out] of Object.entries(DETAIL_KEYS)) {
    const f = best.get(key);
    if (f) details[out] = f.source === "customer_statement" ? `${f.value} (customer said)` : f.value;
  }
  const caveats: string[] = [];
  if (best.has("requested_time")) caveats.push("The preferred date/time is the customer's preference, not a booking.");
  if (!best.has("job_details") || best.get("job_details")!.source === "customer_statement") caveats.push("Technical details are still to be confirmed with the customer.");
  if ([...best.values()].some((f) => f.source === "customer_statement")) caveats.push("Items marked \"customer said\" haven't been verified.");
  const pref = best.get("preferred_contact")?.value ?? "";
  const callbackRequested = /phone|call/i.test(pref);
  const who = input.customerFirstName ?? "The customer";
  const what = best.get("service")?.value ?? "help";
  const where = best.get("location") ? ` in ${best.get("location")!.value}` : "";
  const when = best.get("requested_time") ? ` They'd prefer ${best.get("requested_time")!.value.split(" (")[0]}.` : "";
  const summary = `${who} would like ${what.toLowerCase()}${where}.${when}${callbackRequested ? " They've asked for a call back." : ""}`;
  return { summary, details, caveats, callbackRequested };
}
