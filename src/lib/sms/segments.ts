/**
 * SMS length and segment estimates (GSM 03.38 / UCS-2).
 *
 * - GSM-7: 160 characters in one message; 153 per part when split.
 *   Extension characters (€ [ ] { } \ ~ ^ |) and form feed take two.
 * - Any character outside GSM-7 (emoji, curly quotes, most accents) switches
 *   the WHOLE message to UCS-2: 70 in one message, 67 per part. Characters
 *   outside the Basic Multilingual Plane (most emoji) count as two.
 *
 * These are estimates: carriers and the Android gateway may differ slightly,
 * so the composer leaves headroom rather than promising an exact count.
 */

const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "\f^{}\\[~]|€";
const BASIC = new Set([...GSM_BASIC]);
const EXTENDED = new Set([...GSM_EXTENDED]);

export type SmsEncoding = "GSM-7" | "UCS-2";

export interface SegmentInfo {
  encoding: SmsEncoding;
  /** Characters as the user sees them. */
  characters: number;
  /** Units the network counts (septets for GSM-7, 16-bit units for UCS-2). */
  units: number;
  segments: number;
  /** Units left in the current part before another part is needed. */
  remainingInSegment: number;
  perSegment: number;
  /** Characters that forced UCS-2 (first few, de-duplicated). */
  unicodeCharacters: string[];
}

export const MAX_SMS_SEGMENTS = 6;

/** Common "smart" characters that can be swapped for GSM-7 equivalents. */
const REPLACEMENTS: Record<string, string> = {
  "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u201B": "'", "\u201C": '"', "\u201D": '"', "\u201E": '"',
  "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00A0": " ", "\u2022": "-", "\u00B4": "'", "\u2032": "'",
};

export function isGsmCharacter(ch: string): boolean {
  return BASIC.has(ch) || EXTENDED.has(ch);
}

export function analyseSms(text: string): SegmentInfo {
  const chars = [...text];
  const unicode = [...new Set(chars.filter((c) => !isGsmCharacter(c)))];
  if (unicode.length === 0) {
    const units = chars.reduce((n, c) => n + (EXTENDED.has(c) ? 2 : 1), 0);
    const single = units <= 160;
    const per = single ? 160 : 153;
    const segments = units === 0 ? 0 : single ? 1 : Math.ceil(units / 153);
    return { encoding: "GSM-7", characters: chars.length, units, segments, perSegment: per, remainingInSegment: segments === 0 ? 160 : segments * per - units, unicodeCharacters: [] };
  }
  // UTF-16 code units: astral characters (most emoji) count as two.
  const units = text.length;
  const single = units <= 70;
  const per = single ? 70 : 67;
  const segments = single ? 1 : Math.ceil(units / 67);
  return { encoding: "UCS-2", characters: chars.length, units, segments, perSegment: per, remainingInSegment: segments * per - units, unicodeCharacters: unicode.slice(0, 8) };
}

/** Swap curly quotes, dashes and ellipses for plain equivalents (keeps the message GSM-7 where possible). */
export function toGsmFriendly(text: string): string {
  return [...text].map((c) => REPLACEMENTS[c] ?? c).join("");
}
