/**
 * Relative dates in customer messages ("tomorrow", "Thursday", "next week"),
 * resolved against WHEN THE MESSAGE WAS SENT in UK local time (Europe/London),
 * never against when someone happens to read it. A resolved date is a
 * preference the customer stated, not a booking.
 */
import { addDays, londonIsoDate } from "@/lib/revenue/dates";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export interface ResolvedDate { date: string; phrase: string; approximate: boolean }

function weekday(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The first relative or explicit date in `text`, resolved from the message's UK date. Null when none is clear. */
export function resolveRelativeDate(text: string, messageAt: Date | string): ResolvedDate | null {
  const base = londonIsoDate(typeof messageAt === "string" ? new Date(messageAt) : messageAt);
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9/ ]+/g, " ").replace(/\s+/g, " ")} `;
  let m: RegExpMatchArray | null;
  if (/ day after tomorrow /.test(t)) return { date: addDays(base, 2), phrase: "the day after tomorrow", approximate: false };
  if (/ (today|this (morning|afternoon|evening)|tonight) /.test(t)) return { date: base, phrase: "today", approximate: false };
  if (/ tomorrow /.test(t)) return { date: addDays(base, 1), phrase: "tomorrow", approximate: false };
  if ((m = t.match(/ in (\d{1,2}|a|one|two|three) (day|days|week|weeks) /))) {
    const n = ({ a: 1, one: 1, two: 2, three: 3 } as Record<string, number>)[m[1]] ?? Number(m[1]);
    return { date: addDays(base, m[2].startsWith("week") ? n * 7 : n), phrase: m[0].trim(), approximate: m[2].startsWith("week") };
  }
  if (/ next week /.test(t)) {
    const toMonday = ((8 - weekday(base)) % 7) || 7;
    return { date: addDays(base, toMonday), phrase: "next week", approximate: true };
  }
  for (let i = 0; i < 7; i++) {
    const name = DAYS[i];
    const re = new RegExp(` (next |this |on )?${name} `);
    const hit = t.match(re);
    if (!hit) continue;
    let diff = (i - weekday(base) + 7) % 7;
    if (diff === 0) diff = 7;                       // "Thursday" said on a Thursday means next week's
    if (hit[1] === "next " && diff < 7) diff += 7;  // "next Thursday" = the one after this coming one
    return { date: addDays(base, diff), phrase: hit[0].trim(), approximate: false };
  }
  if ((m = t.match(/ (\d{1,2})(st|nd|rd|th)? (of )?(january|february|march|april|may|june|july|august|september|october|november|december) /))) {
    return explicit(base, Number(m[1]), MONTHS.indexOf(m[4]) + 1, m[0].trim());
  }
  if ((m = t.match(/ (\d{1,2})\/(\d{1,2}) /))) return explicit(base, Number(m[1]), Number(m[2]), m[0].trim());
  return null;
}

function explicit(base: string, day: number, month: number, phrase: string): ResolvedDate | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let year = Number(base.slice(0, 4));
  const pad = (n: number) => String(n).padStart(2, "0");
  let iso = `${year}-${pad(month)}-${pad(day)}`;
  if (new Date(`${iso}T12:00:00Z`).getUTCDate() !== day) return null;
  if (iso < base) { year += 1; iso = `${year}-${pad(month)}-${pad(day)}`; }  // a past date means next year's (UK day/month order)
  return { date: iso, phrase, approximate: false };
}
