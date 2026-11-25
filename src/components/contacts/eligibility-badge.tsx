import { Badge } from "@/components/ui/badge";
import { ELIGIBILITY_LABELS, ELIGIBILITY_TONES, type EffectiveEligibility } from "@/lib/contacts/eligibility";

export function EligibilityBadge({ value, className }: { value: EffectiveEligibility; className?: string }) {
  return (
    <Badge tone={ELIGIBILITY_TONES[value]} className={className}>
      {ELIGIBILITY_LABELS[value]}
    </Badge>
  );
}
