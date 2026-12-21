/**
 * Atlas conversation assistance: the DETERMINISTIC LOCAL fallback.
 *
 * Advisory only. It reads one conversation of one client, that client's
 * PUBLISHED knowledge, and the recorded facts. Customer text is untrusted: it
 * is quoted as evidence, never followed. It never invents prices, discounts,
 * availability, appointments, diagnoses or payments; a price appears only when
 * a published price record for that service exists, and then as that record's
 * range with its source. Safety and opt-out handling always come first and
 * can't be overridden by any suggestion.
 */
import { CLASSIFICATION_LABELS, HIGH_INTENT, HUMAN_ONLY, NRR04_CATEGORY, isClassification, type Classification } from "./classification";
import { extractFacts, type ExtractedFact } from "./extract";
import { looksLikePromptInjection } from "./render";

export interface AssistMessage { id: string; direction: "inbound" | "outbound"; channel: "email" | "sms"; text: string; at: string }
export interface AssistKnowledge { id: string; kind: string; serviceKey: string | null; title: string; body: string; priceMinPence: number | null; priceMaxPence: number | null }
export interface AssistFact { key: string; value: string; source: "customer_statement" | "operator_verified" }
export interface TemplateField { key: string; label: string; required: boolean }
export interface AssistInput {
  clientName: string;
  customerFirstName: string | null;
  classification: string | null;
  messages: AssistMessage[];
  facts: AssistFact[];
  templateFields: TemplateField[] | null;
  knowledge: AssistKnowledge[];
  needsReview: boolean;
  optedOut: { email: boolean; sms: boolean };
}
export type Intent = "high" | "medium" | "low" | "none";
export type Urgency = "emergency" | "urgent" | "soon" | "flexible" | "unknown";
export interface AssistOutput {
  source: "local_rules" | "mock_agent" | "make_agent";
  summary: string;
  evidence: { quote: string; messageId: string | null }[];
  buying_intent: Intent;
  urgency: Urgency;
  classification: { suggested: Classification; label: string; nrr04: string; confidence: "high" | "medium" | "low"; human_only: boolean; current: string | null };
  missing_facts: string[];
  suggested_facts: ExtractedFact[];
  next_question: string | null;
  suggested_reply: string | null;
  reply_channel: "email" | "sms" | null;
  objections: string[];
  handover_ready: boolean;
  next_step: string;
  sources: { id: string; title: string }[];
  uncertainty: string[];
  warnings: string[];
}

const QUESTIONS: Record<string, string> = {
  service: "What would you like us to help with?",
  location: "Which area or postcode is the property in?",
  urgency: "How soon do you need this done?",
  preferred_contact: "Would you prefer a phone call, a text or an email?",
  requested_time: "Is there a day or time that suits you best?",
  job_details: "Could you tell us a little more about the job (for example the boiler make and age, or what isn't working)?",
  property_type: "What type of property is it?",
  boiler_age: "Roughly how old is the boiler, and do you know the make?",
  fuel_type: "Is the boiler gas, oil or LPG?",
  access: "Is there anything we should know about access or parking?",
};

export const pounds = (pence: number) => `£${(pence / 100).toLocaleString("en-GB", { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

function suggestClassification(text: string): { c: Classification; confidence: "high" | "medium" | "low" } {
  const t = text.toLowerCase();
  if (/\b(smell (of )?gas|gas leak|carbon monoxide|co alarm|sparking|burning smell|smoke|flood(ing)?)\b/.test(t)) return { c: "potential_safety_emergency", confidence: "high" };
  if (/^\s*(stop|unsubscribe|stopall|end|cancel|quit)\s*[.!]?\s*$/i.test(text) || /\b(unsubscribe|remove me|stop (texting|emailing|messaging) me|don'?t contact me)\b/.test(t)) return { c: "opt_out", confidence: "high" };
  if (/\b(complain|complaint|disgusted|unacceptable|ombudsman|refund|rip[- ]?off)\b/.test(t)) return { c: "complaint", confidence: "medium" };
  if (/\b(how much|price|cost|quote|quotation|estimate)\b/.test(t)) return { c: "quotation_requested", confidence: "high" };
  if (/\b(call me|ring me|phone me|call back|callback|give me a (call|ring))\b/.test(t)) return { c: "callback_requested", confidence: "high" };
  if (/\b(book|appointment|come out|visit|available on|can you come)\b/.test(t)) return { c: "appointment_requested", confidence: "medium" };
  if (/\b(not interested|no thanks|no thank you|not now|already (got|have) (someone|one))\b/.test(t)) return { c: "not_interested", confidence: "medium" };
  if (/\b(too expensive|can'?t afford|cheaper|other quotes?)\b/.test(t)) return { c: "objection", confidence: "medium" };
  if (/\b(later|next year|in the spring|new year|few months)\b/.test(t)) return { c: "interested_later", confidence: "low" };
  if (/\b(my (existing|last) (job|repair)|warranty|you (fitted|installed))\b/.test(t)) return { c: "existing_customer_support", confidence: "low" };
  if (/\?/.test(t)) return { c: "customer_question", confidence: "low" };
  if (/\b(yes|interested|sounds good|please)\b/.test(t)) return { c: "interested", confidence: "medium" };
  return { c: "unclear", confidence: "low" };
}

function priceFor(service: string | undefined, knowledge: AssistKnowledge[]): AssistKnowledge | null {
  const prices = knowledge.filter((k) => k.kind === "price" && k.priceMinPence !== null && k.priceMaxPence !== null);
  if (!service) return null;
  const s = service.toLowerCase();
  return prices.find((k) => (k.serviceKey && s.includes(k.serviceKey.replace(/_/g, " "))) || k.title.toLowerCase().split(/\W+/).some((w) => w.length > 4 && s.includes(w))) ?? null;
}

export function localAssist(input: AssistInput): AssistOutput {
  const inbound = input.messages.filter((m) => m.direction === "inbound");
  const latest = inbound.at(-1) ?? null;
  const latestText = latest?.text ?? "";
  const warnings: string[] = [];
  const uncertainty: string[] = [];
  const sources: { id: string; title: string }[] = [];
  if (inbound.some((m) => looksLikePromptInjection(m.text))) warnings.push("A customer message contains instructions aimed at an assistant. They were ignored.");

  const extracted = extractFacts(inbound.map((m) => ({ id: m.id, text: m.text, at: m.at })));
  const known = new Map<string, string>();
  for (const f of input.facts) known.set(f.key, f.value);
  for (const f of extracted) if (!known.has(f.key)) known.set(f.key, f.value);
  const suggestedFacts = extracted.filter((f) => !input.facts.some((x) => x.key === f.key));

  const current = isClassification(input.classification) ? input.classification : null;
  const guess = suggestClassification(latestText);
  // Deterministic safety and opt-out outrank everything; a recorded human-only class is never downgraded.
  const suggested: Classification = current && HUMAN_ONLY.has(current) ? current : guess.c === "potential_safety_emergency" || guess.c === "opt_out" ? guess.c : current ?? guess.c;
  const humanOnly = HUMAN_ONLY.has(suggested);

  const urgencyFact = known.get("urgency") ?? "";
  const urgency: Urgency = suggested === "potential_safety_emergency" || /emergency/i.test(urgencyFact) ? "emergency"
    : /^urgent/i.test(urgencyFact) ? "urgent" : known.has("requested_time") ? "soon" : /not urgent/i.test(urgencyFact) ? "flexible" : "unknown";
  const intent: Intent = suggested === "opt_out" || suggested === "not_interested" ? "none"
    : HIGH_INTENT.has(suggested) ? "high" : suggested === "interested_later" || suggested === "customer_question" || suggested === "objection" ? "medium" : "low";

  const missing = (input.templateFields ?? []).filter((f) => f.required && !known.has(f.key)).map((f) => f.label);
  if (!input.templateFields) uncertainty.push("No qualification checklist chosen yet.");
  const firstMissingKey = (input.templateFields ?? []).find((f) => f.required && !known.has(f.key))?.key ?? null;
  const objections: string[] = [];
  if (/\b(too expensive|can'?t afford|cheaper|other quotes?)\b/i.test(latestText)) objections.push("Price concern");
  if (/\b(not sure|need to think|ask my (wife|husband|partner)|landlord)\b/i.test(latestText)) objections.push("Needs time or someone else's agreement");

  const name = input.customerFirstName ? `Hi ${input.customerFirstName}` : "Hello";
  const sign = `\n\n${input.clientName}`;
  const replyChannel: "email" | "sms" | null = latest ? (input.optedOut[latest.channel] ? (latest.channel === "sms" ? (input.optedOut.email ? null : "email") : (input.optedOut.sms ? null : "sms")) : latest.channel) : null;
  let reply: string | null;
  let nextStep: string;
  const escalation = input.knowledge.find((k) => k.kind === "escalation");

  if (suggested === "potential_safety_emergency") {
    reply = `${name}, if you can smell gas or think there is danger, please leave the property, don't use switches or naked flames, and call the National Gas Emergency line on 0800 111 999 straight away. We will also call you.${sign}`;
    nextStep = "Phone the customer and the client now. Owner/admin must review before anything else.";
    if (escalation) sources.push({ id: escalation.id, title: escalation.title });
  } else if (suggested === "opt_out") {
    reply = null;
    nextStep = "No reply. The opt-out is recorded independently of Atlas; check it applied to the right channel.";
  } else if (suggested === "complaint") {
    reply = `${name}, thank you for letting us know, and I'm sorry to hear this. A member of the team will look into it and contact you personally.${sign}`;
    nextStep = escalation ? `Escalate to ${escalation.title}. Owner/admin review required.` : "Escalate to the client. Owner/admin review required.";
    if (escalation) sources.push({ id: escalation.id, title: escalation.title });
  } else if (suggested === "not_interested") {
    reply = `${name}, thanks for letting us know. We won't follow this up.${sign}`;
    nextStep = "Close the conversation; follow-ups have stopped.";
  } else {
    const parts: string[] = [`${name}, thanks for getting back to us.`];
    const asksPrice = /\b(how much|price|cost|quote|quotation|estimate)\b/i.test(latestText);
    if (asksPrice) {
      const p = priceFor(known.get("service"), input.knowledge);
      if (p && p.priceMinPence !== null && p.priceMaxPence !== null) {
        parts.push(`As a guide, ${p.title.toLowerCase()} is typically between ${pounds(p.priceMinPence)} and ${pounds(p.priceMaxPence)}; we'll confirm an exact price once we've seen what's needed.`);
        sources.push({ id: p.id, title: p.title });
      } else {
        parts.push("We'll confirm a price once we know a little more about the job.");
        uncertainty.push("No published price for this service: no figure was given.");
      }
    }
    if (/\b(call me|ring me|phone me|call back|callback)\b/i.test(latestText)) parts.push("We'll give you a call to talk it through.");
    if (known.has("requested_time")) parts.push("We'll check the diary for the time you mentioned and confirm with you; nothing is booked yet.");
    if (firstMissingKey && QUESTIONS[firstMissingKey]) parts.push(QUESTIONS[firstMissingKey]);
    reply = parts.join(" ") + sign;
    nextStep = missing.length ? `Ask for: ${missing.slice(0, 3).join(", ")}.` : "Review the handover and confirm it with the client.";
  }
  const tone = input.knowledge.find((k) => k.kind === "tone");
  if (tone && reply) sources.push({ id: tone.id, title: tone.title });
  const coverage = input.knowledge.find((k) => k.kind === "coverage_area");
  const area = known.get("location");
  if (area && coverage) {
    if (coverage.body.toUpperCase().includes(area.split(" ")[0])) sources.push({ id: coverage.id, title: coverage.title });
    else uncertainty.push(`${area} isn't listed in the published coverage areas.`);
  }
  if (input.needsReview) uncertainty.push("This conversation is waiting for owner/admin review.");
  if (replyChannel === null && reply) { uncertainty.push("The customer has opted out of both channels: don't reply."); reply = null; }

  const evidence = inbound.slice(-3).map((m) => ({ quote: m.text.replace(/\s+/g, " ").slice(0, 160), messageId: m.id }));
  const summaryBits = [CLASSIFICATION_LABELS[suggested]];
  if (known.get("service")) summaryBits.push(known.get("service")!);
  if (area) summaryBits.push(`in ${area}`);
  if (known.get("requested_time")) summaryBits.push(`prefers ${known.get("requested_time")!.split(" (")[0]}`);
  return {
    source: "local_rules",
    summary: summaryBits.join(" · "),
    evidence,
    buying_intent: intent,
    urgency,
    classification: { suggested, label: CLASSIFICATION_LABELS[suggested], nrr04: NRR04_CATEGORY[suggested], confidence: current === suggested ? "high" : guess.confidence, human_only: humanOnly, current },
    missing_facts: missing,
    suggested_facts: suggestedFacts,
    next_question: firstMissingKey ? QUESTIONS[firstMissingKey] ?? null : null,
    suggested_reply: reply,
    reply_channel: reply ? replyChannel : null,
    objections,
    handover_ready: missing.length === 0 && !!input.templateFields && !humanOnly && intent !== "none" && !input.needsReview,
    next_step: nextStep,
    sources: dedupe(sources),
    uncertainty,
    warnings,
  };
}

function dedupe<T extends { id: string }>(a: T[]): T[] {
  const seen = new Set<string>();
  return a.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}
