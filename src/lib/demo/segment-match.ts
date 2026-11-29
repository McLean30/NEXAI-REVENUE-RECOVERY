/**
 * Pure segment matching (browser and server): maps free text such as
 * "boiler_service", "Past boiler service customers (boiler_service)" or a
 * draft's target segment to one known demo segment.
 */

export interface SegmentRef {
  key: string;
  label: string;
  category: string;
}

const KEYWORDS: Record<string, RegExp> = {
  boiler_service: /boiler serv/,
  bathroom_repair: /bathroom/,
  heating_installation: /heating install|installation/,
  other: /other|general/,
};

export function matchSegmentIn<T extends SegmentRef>(segments: readonly T[], text: string): T | null {
  const t = text.toLowerCase();
  return (
    segments.find((s) => t === s.key || t.includes(s.key)) ??
    segments.find((s) => t.includes(s.label.toLowerCase()) || t.includes(s.category.toLowerCase())) ??
    segments.find((s) => KEYWORDS[s.key]?.test(t)) ??
    null
  );
}
