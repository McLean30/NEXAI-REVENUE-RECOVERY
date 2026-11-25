import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * Nexai brand lock-up: the glowing scorpion mark (extracted from the official
 * Nexai Digital logo onto a transparent background, public/brand/) with the
 * NEXAI wordmark set in light, widely-spaced Montserrat to match the logo.
 * Designed to sit on the dark navy / deep-blue header surfaces.
 */
export function Wordmark({
  collapsed = false,
  size = "md",
  className,
}: {
  collapsed?: boolean;
  size?: "md" | "lg";
  className?: string;
}) {
  const lg = size === "lg";
  return (
    <span className={cn("flex items-center", lg ? "gap-4" : "gap-2.5", className)}>
      <Image
        src={lg ? "/brand/nexai-mark-large.png" : "/brand/nexai-mark.png"}
        alt=""
        width={lg ? 106 : 29}
        height={lg ? 160 : 44}
        priority
        unoptimized
        className={cn("shrink-0 select-none", lg ? "h-24 w-auto" : "h-10 w-auto")}
        aria-hidden
      />
      {!collapsed && (
        <span className="flex min-w-0 flex-col leading-none">
          <span
            className={cn(
              "font-brand font-light text-[#d6e9ff] [text-shadow:0_0_14px_rgb(56_152_255/0.55)]",
              lg ? "text-[34px] tracking-[0.28em]" : "text-[19px] tracking-[0.26em]",
            )}
          >
            NEXAI
          </span>
          <span
            className={cn(
              "font-brand font-normal whitespace-nowrap text-[#8fc1ff] uppercase",
              lg ? "mt-2.5 text-[13px] tracking-[0.34em]" : "mt-1.5 text-[9.5px] tracking-[0.3em]",
            )}
          >
            Revenue Recovery
          </span>
        </span>
      )}
      {collapsed && <span className="sr-only">Nexai Revenue Recovery</span>}
    </span>
  );
}
