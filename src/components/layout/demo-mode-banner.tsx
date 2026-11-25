import Link from "next/link";
import { FlaskConical } from "lucide-react";

/**
 * Always-visible notice that the application is running on fictional data.
 * Shown on every page in Milestone 1 because no secure database exists yet.
 */
export function DemoModeBanner() {
  return (
    <div role="note" aria-label="Demo mode" className="border-b border-[#f1d9a6] bg-[#fff8ea]">
      <div className="mx-auto flex max-w-[1400px] items-start gap-2.5 px-4 py-2.5 text-[13px] leading-snug text-[#6b3d00] sm:items-center sm:px-6 lg:px-10">
        <FlaskConical className="mt-0.5 size-4 shrink-0 text-[#b26a00] sm:mt-0" aria-hidden />
        <p className="min-w-0">
          <strong className="font-bold tracking-wide">DEMO MODE</strong>
          <span className="mx-1.5 text-[#d9a441]" aria-hidden>·</span>
          All data is fictional. Do not enter real client or customer information.
          <span className="hidden md:inline"> Changes are stored in this browser only.</span>{" "}
          <Link href="/settings#data-mode" className="font-semibold whitespace-nowrap underline decoration-[#d9a441] underline-offset-2 hover:text-[#4a2a00]">
            Learn more
          </Link>
        </p>
      </div>
    </div>
  );
}
