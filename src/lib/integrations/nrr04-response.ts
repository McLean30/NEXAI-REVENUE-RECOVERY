/**
 * NRR 04 OUTPUT VALIDATOR (AI Reply Analyser).
 *
 * Expected: { category, summary, recommended_action, requires_human,
 * stop_followups, warnings[] }. category must be one of the six supported
 * values. Both safety flags MUST be the boolean true: anything else
 * (false, "true", missing) is rejected as unsafe and never shown or saved
 * as a completed analysis. Nothing here acts on the analysis.
 */

import { extractObject, own, precheck, toList, toText } from "./parse-ai-json";
import { normaliseCategory, type ReplyCategory } from "@/lib/replies/categories";

export interface Nrr04Analysis {
  category: ReplyCategory;
  summary: string;
  recommended_action: string;
  requires_human: true;
  stop_followups: true;
  warnings: string[];
}

const KNOWN = ["category", "summary", "recommended_action", "requires_human", "stop_followups", "warnings"];

export type Nrr04Parse =
  | { ok: true; value: { analysis: Nrr04Analysis; response_fields: string[] } }
  | { ok: false; code: "empty_response" | "no_ai_response" | "invalid_json" | "missing_fields" | "unsafe_response"; missing?: string[] };

export function parseNrr04Response(raw: string): Nrr04Parse {
  const pre = precheck(raw);
  if (pre) return { ok: false, code: pre };
  const o = extractObject(raw, KNOWN);
  if (!o) return { ok: false, code: "invalid_json" };

  const missing: string[] = [];
  const category = normaliseCategory(own(o, "category"));
  if (!category) missing.push(Object.hasOwn(o, "category") ? "category (unsupported value)" : "category");
  const summary = toText(own(o, "summary")).slice(0, 2000);
  if (!summary) missing.push("summary");
  const recommended_action = toText(own(o, "recommended_action")).slice(0, 2000);
  if (!recommended_action) missing.push("recommended_action");
  for (const f of ["requires_human", "stop_followups"]) if (!Object.hasOwn(o, f)) missing.push(f);
  if (missing.length) return { ok: false, code: "missing_fields", missing };

  const unsafe = ["requires_human", "stop_followups"].filter((f) => o[f] !== true);
  if (unsafe.length) return { ok: false, code: "unsafe_response", missing: unsafe.map((f) => `${f} must be true`) };

  return {
    ok: true,
    value: {
      analysis: { category: category!, summary, recommended_action, requires_human: true, stop_followups: true, warnings: toList(own(o, "warnings")) },
      response_fields: Object.keys(o).slice(0, 30),
    },
  };
}
