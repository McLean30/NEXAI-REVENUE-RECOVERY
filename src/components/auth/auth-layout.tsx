import { ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/layout/wordmark";

/** Split layout for sign-in pages: navy brand panel on desktop, compact header on phones. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <aside className="brand-glow relative hidden overflow-hidden p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_70%_at_0%_0%,rgb(22_120_220/0.4),transparent_60%),radial-gradient(70%_60%_at_100%_100%,rgb(8_154_137/0.22),transparent_60%)]"
          aria-hidden
        />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgb(255_255_255)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255)_1px,transparent_1px)] [background-size:36px_36px]"
          aria-hidden
        />
        <Wordmark className="relative" size="lg" />
        <div className="relative max-w-md">
          <h2 className="text-3xl leading-tight font-bold">Recover revenue from the customers your clients already have.</h2>
          <p className="mt-4 text-[15px] leading-relaxed text-[#c4d1e0]">
            The Nexai operations platform for client campaigns, interested enquiries and verified results.
          </p>
        </div>
        <p className="relative flex items-center gap-2 text-sm text-[#9fb3cc]">
          <ShieldCheck className="size-4 text-[#6cd6c8]" aria-hidden />
          Private Nexai dashboard. Authorised use only.
        </p>
      </aside>
      <div className="flex flex-col">
        <header className="brand-glow-x flex h-16 items-center px-4 lg:hidden">
          <Wordmark />
        </header>
        <main id="main-content" className="flex flex-1 items-center justify-center px-4 py-10 sm:px-8">
          <div className="w-full max-w-[420px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
