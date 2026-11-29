import { Badge, type Tone } from "@/components/ui/badge";

export type EligibilityIndicator = "eligible" | "ineligible" | "unverified";
const META: Record<EligibilityIndicator, { label: string; tone: Tone }> = {
  eligible: { label: "Eligible", tone: "teal" },
  ineligible: { label: "Ineligible", tone: "rose" },
  unverified: { label: "Unverified", tone: "amber" },
};

export function DemoEligibilityBadge({ value }: { value: EligibilityIndicator }) {
  return <Badge tone={META[value].tone}>{META[value].label}</Badge>;
}
