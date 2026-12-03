import { AlertTriangle, Check, Circle, Lock, PencilLine } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { CampaignBadge, StepState, WorkflowStep } from "@/lib/campaigns/workflow-status";
import { cn } from "@/lib/utils";

const ICON: Record<StepState, typeof Check> = { done: Check, current: PencilLine, todo: Circle, blocked: Lock, warning: AlertTriangle };
const STYLE: Record<StepState, string> = {
  done: "bg-teal text-white",
  current: "bg-brand text-white",
  todo: "bg-canvas text-muted border border-line",
  blocked: "bg-canvas text-muted border border-line",
  warning: "bg-[#fff6e5] text-[#8a4b00] border border-[#fbdca4]",
};
const STATE_TEXT: Record<StepState, string> = { done: "Done", current: "In progress", todo: "Not started", blocked: "Not available here", warning: "Needs attention" };

/**
 * AI Analysis → Campaign Draft → Review & Edit → Save → Human Approval → Brevo Draft.
 * Built from existing states only; it never implies a campaign is approved or sent.
 */
export function CampaignProgress({ steps, badges }: { steps: WorkflowStep[]; badges: CampaignBadge[] }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 sm:p-5" aria-labelledby="campaign-progress-title" data-testid="campaign-progress">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 id="campaign-progress-title" className="text-[15px] font-bold text-navy">Where this campaign is</h3>
        <div className="flex flex-wrap gap-1.5" data-testid="campaign-badges">
          {badges.map((b) => <Badge key={b.label} tone={b.tone}>{b.label}</Badge>)}
        </div>
      </div>
      <ol className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        {steps.map((s, i) => {
          const Icon = ICON[s.state];
          return (
            <li key={s.key} className="flex min-w-0 gap-3 xl:flex-col xl:gap-2" data-testid={`step-${s.key}`} data-state={s.state}>
              <span className={cn("grid size-8 shrink-0 place-items-center rounded-full text-xs font-bold", STYLE[s.state])} aria-hidden>
                <Icon className="size-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-navy">
                  <span className="sr-only">Step {i + 1}: </span>{s.title}
                  <span className="sr-only"> ({STATE_TEXT[s.state]})</span>
                </span>
                <span className="block text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">{s.detail}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
