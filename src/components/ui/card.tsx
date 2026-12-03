import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("rounded-[var(--radius-card)] border border-line bg-surface shadow-card", className)}
      {...props}
    />
  );
}

interface CardHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
  headingLevel?: "h2" | "h3";
  id?: string;
}

export function CardHeader({ title, description, action, icon, className, headingLevel = "h2", id }: CardHeaderProps) {
  const Heading = headingLevel;
  return (
    // Wraps on narrow screens: the action (e.g. a badge) moves below the title instead of squeezing it.
    <div className={cn("flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-b border-line px-5 py-4 sm:px-6", className)}>
      <div className="flex min-w-0 flex-[1_1_15rem] items-start gap-3">
        {icon && (
          <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-ice text-brand" aria-hidden>
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <Heading id={id} className="text-[15px] font-semibold text-navy">
            {title}
          </Heading>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
      </div>
      {action && <div className="max-w-full shrink-0">{action}</div>}
    </div>
  );
}

export function CardBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-5 py-5 sm:px-6", className)} {...props} />;
}
