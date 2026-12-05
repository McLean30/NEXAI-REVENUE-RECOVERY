import type { Bucket, SegmentationContact } from "@/lib/segmentation/engine";

/**
 * A fictional "Nexai Digital" database of 200 customers shaped like the live
 * test client: four services, some undated purchases, plus a few records with
 * two services and a few with none (to exercise those rules). Deterministic.
 */
export function nexaiDigitalContacts(): SegmentationContact[] {
  const plan: [string | null, number][] = [
    ["Professional Website", 66],
    ["professional website ", 2], // same service, different spelling
    ["Custom Business Software", 48],
    ["AI Agents & Automation", 38],
    ["AI agents and automation", 1],
    ["Other Digital Services", 35],
    ["Professional Website; AI Agents & Automation", 4],
    ["Custom Business Software | Professional Website", 2],
    [null, 3],
    ["", 1],
  ];
  const out: SegmentationContact[] = [];
  let i = 0;
  for (const [service, n] of plan) {
    for (let k = 0; k < n; k++) {
      i += 1;
      const year = 2021 + (i % 6);
      const month = String((i % 12) + 1).padStart(2, "0");
      const bucket: Bucket = i % 25 === 0 ? "suppressed" : i % 10 === 0 ? "eligible" : i % 17 === 0 ? "ineligible" : "unverified";
      out.push({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        service, category: null, customerType: null,
        lastPurchaseDate: i % 19 === 0 ? null : `${year}-${month}-15`,
        bucket,
      });
    }
  }
  return out;
}
