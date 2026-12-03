import Link from "next/link";
import { Loader2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success";
type Size = "sm" | "md" | "lg" | "icon";

const base =
  "inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-xl text-center leading-snug font-semibold max-w-full [&>svg]:shrink-0 transition-[background-color,border-color,color,box-shadow,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:translate-y-px disabled:pointer-events-none disabled:opacity-55 aria-disabled:pointer-events-none aria-disabled:opacity-55";

const variants: Record<Variant, string> = {
  primary: "bg-brand text-white shadow-[0_1px_2px_rgb(22_120_220/0.25),inset_0_1px_0_rgb(255_255_255/0.12)] hover:bg-brand-600",
  secondary: "border border-line bg-surface text-navy shadow-card hover:border-line-strong hover:bg-brand-50",
  ghost: "text-navy hover:bg-ice/70",
  danger: "bg-[#c2352b] text-white shadow-sm hover:bg-[#a52b22]",
  success: "bg-teal-700 text-white shadow-sm hover:bg-[#055f55]",
};

// Mobile sizes are at least 44px tall for comfortable touch targets. Heights are
// minimums so a long label can wrap inside the button on a narrow screen instead
// of spilling out (labels still sit on one line wherever they fit).
const sizes: Record<Size, string> = {
  sm: "min-h-10 px-3 py-1.5 text-sm sm:min-h-9",
  md: "min-h-11 px-4 py-2 text-sm sm:min-h-10",
  lg: "min-h-12 px-5 py-2.5 text-[15px]",
  icon: "size-11 sm:size-10",
};

export function buttonClasses(variant: Variant = "primary", size: Size = "md", className?: string) {
  return cn(base, variants[variant], sizes[size], className);
}

interface ButtonProps extends ComponentProps<"button"> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({ variant, size, loading, icon, className, children, disabled, type = "button", ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

interface ButtonLinkProps extends ComponentProps<typeof Link> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
}

export function ButtonLink({ variant, size, icon, className, children, ...props }: ButtonLinkProps) {
  return (
    <Link className={buttonClasses(variant, size, className)} {...props}>
      {icon}
      {children}
    </Link>
  );
}
