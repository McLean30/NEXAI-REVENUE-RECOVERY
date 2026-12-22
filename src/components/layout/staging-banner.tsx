import { ShieldCheck } from "lucide-react";

/** Always visible in the isolated staging deployment (NRR_ENVIRONMENT=staging). */
export function StagingBanner() {
  return (
    <div role="note" aria-label="Staging environment" className="mb-5 rounded-xl border border-[#c7d7f5] bg-[#eef4ff] px-4 py-2.5 text-[13px] leading-snug text-[#1d3a6b]">
      <p className="flex items-start gap-2 sm:items-center">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[#2f5fb3] sm:mt-0" aria-hidden />
        <span>
          <strong className="font-bold tracking-wide">STAGING</strong>
          <span className="mx-1.5 text-[#8aa6d8]" aria-hidden>·</span>
          Separate database with fictional data. Outbound email, SMS, Make and push are off; nothing reaches customers.
        </span>
      </p>
    </div>
  );
}
