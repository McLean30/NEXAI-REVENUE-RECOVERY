import { cn } from "@/lib/utils";

/**
 * Text-based NEXAI wordmark placeholder. No official logo asset exists in the
 * project yet; replace this component's contents once one is supplied.
 */
export function Wordmark({ collapsed = false, className }: { collapsed?: boolean; className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <span
        className="grid size-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#2b8cf0] to-brand font-display text-[15px] font-extrabold text-white shadow-[0_6px_16px_-6px_rgb(22_120_220/0.8),inset_0_1px_0_rgb(255_255_255/0.25)]"
        aria-hidden
      >
        N
      </span>
      {!collapsed && (
        <span className="flex min-w-0 flex-col leading-none">
          <span className="font-display text-[17px] font-extrabold tracking-[0.18em] text-white">NEXAI</span>
          <span className="mt-1 text-[11px] font-medium tracking-wide whitespace-nowrap text-[#9fb3cc]">Revenue Recovery</span>
        </span>
      )}
      {collapsed && <span className="sr-only">Nexai Revenue Recovery</span>}
    </span>
  );
}
