/**
 * NRR 04 detailed classification. NRR 04 keeps its six broad categories and
 * currently puts the detailed class as a bracketed tag at the start of the
 * summary: "[quotation_requested] Wants a price for a combi swap". A
 * structured `classification` field (preferred contract) wins when present.
 *
 * The server never relies on this alone for opt-outs or emergencies: the
 * database applies deterministic text rules first (nrr_inbound_set_detailed_classification),
 * and suppression/contact permission are decided by the existing rules.
 */
import { isClassification, type Classification } from "./classification";

const ALIASES: Record<string, Classification> = {
  quote: "quotation_requested", quote_requested: "quotation_requested", price_request: "quotation_requested", callback: "callback_requested",
  call_back: "callback_requested", appointment: "appointment_requested", booking_request: "appointment_requested", question: "customer_question",
  later: "interested_later", support: "existing_customer_support", unsubscribe: "opt_out", stop: "opt_out", emergency: "potential_safety_emergency",
  safety: "potential_safety_emergency", safety_emergency: "potential_safety_emergency", unclear_intent: "unclear", review: "manual_review_required",
};

export interface DetailedClassification { classification: Classification | null; source: "ai_field" | "ai_tag" | null; summary: string; unknownTag: string | null }

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z_]/g, "");

export function detailedFromNrr04(analysis: { summary: string; classification?: unknown; detailed_classification?: unknown }): DetailedClassification {
  const field = typeof analysis.classification === "string" ? analysis.classification : typeof analysis.detailed_classification === "string" ? analysis.detailed_classification : null;
  const m = /^\s*\[([^\]]{2,40})\]\s*/.exec(analysis.summary);
  const summary = m ? analysis.summary.slice(m[0].length).trim() || analysis.summary : analysis.summary;
  const pick = (raw: string): Classification | null => { const n = norm(raw); return isClassification(n) ? n : ALIASES[n] ?? null; };
  if (field) {
    const c = pick(field);
    if (c) return { classification: c, source: "ai_field", summary, unknownTag: null };
  }
  if (m) {
    const c = pick(m[1]);
    // An unrecognised tag means a person must look: never guessed into a sales category.
    return c ? { classification: c, source: "ai_tag", summary, unknownTag: null } : { classification: "manual_review_required", source: "ai_tag", summary, unknownTag: m[1].slice(0, 40) };
  }
  return { classification: null, source: null, summary, unknownTag: null };
}
