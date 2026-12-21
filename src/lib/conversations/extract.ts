/**
 * Deterministic extraction of what the CUSTOMER SAID (never operator-verified
 * facts) from their messages. Each fact keeps its evidence: the words it came
 * from. Unclear things are left missing rather than guessed; "information
 * available" or similar never fills technical details.
 */
import { resolveRelativeDate } from "./dates";

export interface ExtractedFact { key: string; value: string; valueDate?: string; evidence: string; messageId?: string }
export interface InboundText { id?: string; text: string; at: string }

const SERVICES: [RegExp, string][] = [
  [/\b(new|replace(ment)?|install(ation)?)\b[^.?!]{0,30}\b(combi|boiler)\b|\b(combi|boiler)\b[^.?!]{0,30}\b(replace(ment)?|install(ation)?|new one)\b/i, "Boiler replacement"],
  [/\b(boiler|heating)\b[^.?!]{0,30}\bservic(e|ing)\b|\bservic(e|ing)\b[^.?!]{0,30}\bboiler\b/i, "Boiler service"],
  [/\b(no (heat(ing)?|hot water)|boiler (is )?(broken|not working|keeps|leaking))\b/i, "Boiler repair"],
  [/\bradiator/i, "Radiator work"],
  [/\b(leak|leaking|burst|drip(ping)?)\b/i, "Leak repair"],
  [/\b(bathroom|shower|toilet|tap|sink)\b/i, "Bathroom plumbing"],
  [/\b(rewire|rewiring)\b/i, "Rewire"],
  [/\b(eicr|electrical (safety )?(check|inspection|certificate))\b/i, "Electrical inspection (EICR)"],
  [/\b(fuse ?box|consumer unit)\b/i, "Consumer unit"],
  [/\b(socket|light(ing)?|switch)\b/i, "Electrical works"],
  [/\b(ev|car) charg(er|ing)\b/i, "EV charger"],
  [/\bboiler\b/i, "Boiler enquiry"],
];
const POSTCODE = /\b([A-Z]{1,2}[0-9][0-9A-Z]?)\s?([0-9][A-Z]{2})?\b/;

function sentenceAround(text: string, idx: number): string {
  const start = Math.max(text.lastIndexOf(".", idx) + 1, text.lastIndexOf("\n", idx) + 1, 0);
  const endDot = text.slice(idx).search(/[.?!\n]/);
  return text.slice(start, endDot === -1 ? undefined : idx + endDot + 1).trim().slice(0, 200);
}

export function extractFacts(messages: InboundText[]): ExtractedFact[] {
  const out = new Map<string, ExtractedFact>();
  // Later messages win: the customer may have changed their mind.
  for (const msg of [...messages].sort((a, b) => a.at.localeCompare(b.at))) {
    const text = msg.text.slice(0, 4000);
    const put = (key: string, value: string, evidenceIdx: number, valueDate?: string) =>
      out.set(key, { key, value, valueDate, evidence: sentenceAround(text, evidenceIdx), messageId: msg.id });
    for (const [re, label] of SERVICES) {
      const m = text.match(re);
      if (m && m.index !== undefined) { put("service", label, m.index); break; }
    }
    const pc = text.toUpperCase().match(POSTCODE);
    if (pc && pc.index !== undefined && /\d/.test(pc[1]) && !/^(EICR|Q\d)/.test(pc[1])) put("location", pc[2] ? `${pc[1]} ${pc[2]}` : pc[1], pc.index);
    let m: RegExpMatchArray | null;
    if ((m = text.match(/\b(gas|smell of gas|smell gas|carbon monoxide|co alarm|sparking|burning smell|smoke)\b/i)) && m.index !== undefined) put("urgency", "Emergency (possible danger)", m.index);
    else if ((m = text.match(/\b(urgent(ly)?|asap|as soon as possible|emergency|no heating|no hot water|today if possible)\b/i)) && m.index !== undefined) put("urgency", "Urgent", m.index);
    else if ((m = text.match(/\b(no rush|not urgent|whenever|in the new year|next month|sometime)\b/i)) && m.index !== undefined) put("urgency", "Not urgent", m.index);
    if ((m = text.match(/\b(call me|phone me|ring me|give me a (call|ring)|call back|callback|call me back)\b/i)) && m.index !== undefined) put("preferred_contact", "Phone call", m.index);
    else if ((m = text.match(/\b(text me|by text|sms)\b/i)) && m.index !== undefined) put("preferred_contact", "Text message", m.index);
    else if ((m = text.match(/\b(email me|by email|reply by email)\b/i)) && m.index !== undefined) put("preferred_contact", "Email", m.index);
    const when = resolveRelativeDate(text, msg.at);
    if (when) {
      const i = text.toLowerCase().indexOf(when.phrase.split(" ").pop() ?? "");
      put("requested_time", `${when.phrase} (${when.date}${when.approximate ? ", approximate" : ""}; preferred, not booked)`, Math.max(i, 0), when.date);
    }
    if ((m = text.match(/\b(semi|detached|terrace(d)?|flat|bungalow|tenement)\b/i)) && m.index !== undefined) put("property_type", m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), m.index);
    if ((m = text.match(/\b(\d{1,2})[- ]?(years?|yrs?) old\b/i)) && m.index !== undefined && /boiler/i.test(text)) put("boiler_age", `${m[1]} years old`, m.index);
    if ((m = text.match(/\b(oil|lpg|gas)[- ]?(fired|boiler)\b/i)) && m.index !== undefined) put("fuel_type", m[1].toUpperCase() === "LPG" ? "LPG" : m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), m.index);
    if ((m = text.match(/\b(Q|QT|QUOTE)[- ]?#?(\d{2,8})\b/i)) && m.index !== undefined) put("quote_ref", `${m[1].toUpperCase()}-${m[2]}`, m.index);
  }
  return [...out.values()];
}

/** Phrases that sound informative but give no technical detail. */
export function isVagueDetail(text: string): boolean {
  return /^(information available|details available|see above|as discussed|usual|the usual|same as before|n\/?a|tbc)\.?$/i.test(text.trim());
}
