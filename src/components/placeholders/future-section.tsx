import { Lock, ShieldCheck, type LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/misc";
import { buttonClasses } from "@/components/ui/button";

export interface Capability {
  icon: LucideIcon;
  title: string;
  description: string;
}

export interface WorkflowStep {
  title: string;
  description: string;
  tag?: string;
}

interface FutureSectionProps {
  title: string;
  description: string;
  milestone: number | string;
  milestoneName: string;
  heroIcon: LucideIcon;
  heroTitle: string;
  heroText: ReactNode;
  plannedActionLabel: string;
  capabilities: Capability[];
  workflowTitle?: string;
  workflow?: WorkflowStep[];
  safeguards: string[];
  children?: ReactNode;
}

/**
 * Consistent layout for sections that are planned but not yet functional.
 * Makes it explicit what will exist, when, and which safeguards will apply —
 * without any control pretending to work.
 */
export function FutureSection({
  title,
  description,
  milestone,
  milestoneName,
  heroIcon: HeroIcon,
  heroTitle,
  heroText,
  plannedActionLabel,
  capabilities,
  workflowTitle = "How it will work",
  workflow,
  safeguards,
  children,
}: FutureSectionProps) {
  const noteId = useId();
  return (
    <>
      <PageHeader
        eyebrow={<Badge tone="blue">Planned for Milestone {milestone} · {milestoneName}</Badge>}
        title={title}
        description={description}
      />

      <div className="space-y-6 lg:space-y-8">
        {/* Hero */}
        <section className="relative overflow-hidden rounded-3xl bg-navy p-6 text-white shadow-pop sm:p-8 lg:p-10">
          <div
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(80%_120%_at_100%_0%,rgb(22_120_220/0.45),transparent_60%),radial-gradient(60%_80%_at_0%_100%,rgb(8_154_137/0.22),transparent_60%)]"
            aria-hidden
          />
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(rgb(255_255_255)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255)_1px,transparent_1px)] [background-size:32px_32px]"
            aria-hidden
          />
          <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-2xl">
              <span className="grid size-12 place-items-center rounded-2xl bg-white/10 ring-1 ring-white/15" aria-hidden>
                <HeroIcon className="size-6 text-[#8cc7ff]" />
              </span>
              <h2 className="mt-5 text-xl font-bold sm:text-2xl">{heroTitle}</h2>
              <div className="mt-2 text-[15px] leading-relaxed text-[#c4d1e0]">{heroText}</div>
            </div>
            <div className="flex flex-col items-start gap-2 lg:items-end">
              <button type="button" disabled aria-describedby={noteId} className={buttonClasses("primary", "lg", "bg-white text-navy shadow-none")}>
                <Lock className="size-4" aria-hidden />
                {plannedActionLabel}
              </button>
              <p id={noteId} className="text-xs text-[#9fb3cc]">
                Not available yet — arrives in Milestone {milestone}.
              </p>
            </div>
          </div>
        </section>

        {/* Capabilities */}
        <section aria-labelledby={`${noteId}-caps`}>
          <h2 id={`${noteId}-caps`} className="mb-3 text-sm font-semibold tracking-wide text-muted uppercase">
            What this section will do
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3">
            {capabilities.map(({ icon: Icon, title: capTitle, description: capDesc }) => (
              <li key={capTitle} className="rounded-2xl border border-line bg-surface p-5 shadow-card transition-shadow hover:shadow-card-hover">
                <span className="grid size-10 place-items-center rounded-xl bg-ice text-brand" aria-hidden>
                  <Icon className="size-5" />
                </span>
                <h3 className="mt-4 text-[15px] font-semibold text-navy">{capTitle}</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted">{capDesc}</p>
              </li>
            ))}
          </ul>
        </section>

        {children}

        <div className="grid gap-6 xl:grid-cols-5">
          {workflow && (
            <Card className="xl:col-span-3">
              <CardHeader title={workflowTitle} />
              <ol className="px-5 py-5 sm:px-6">
                {workflow.map((step, i) => (
                  <li key={step.title} className="relative flex gap-4 pb-6 last:pb-0">
                    {i < workflow.length - 1 && <span className="absolute top-9 bottom-0 left-[17px] w-px bg-line" aria-hidden />}
                    <span className="relative grid size-9 shrink-0 place-items-center rounded-full bg-navy text-sm font-bold text-white">
                      {i + 1}
                    </span>
                    <div className="min-w-0 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-navy">{step.title}</h3>
                        {step.tag && <Badge tone="slate" dot={false}>{step.tag}</Badge>}
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-muted">{step.description}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </Card>
          )}
          <Card className={workflow ? "xl:col-span-2" : "xl:col-span-5"}>
            <CardHeader title="Built-in safeguards" icon={<ShieldCheck className="size-[18px]" />} />
            <ul className="space-y-3 px-5 py-5 sm:px-6">
              {safeguards.map((s) => (
                <li key={s} className="flex gap-3 text-sm leading-relaxed text-ink">
                  <ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />
                  {s}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
