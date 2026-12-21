import Link from "next/link";
import { Bot, Target } from "lucide-react";
import { Kpi } from "@/components/revenue-intelligence/shared";
import { getOpportunitySummary } from "@/lib/data/customer-intelligence";
import { londonToday } from "@/lib/revenue/dates";

/** Customer Intelligence on the home dashboard. Hidden when the Build 2 schema isn't present. */
export async function CustomerIntelligenceHome() {
  const s = await getOpportunitySummary(londonToday()).catch(() => null);
  if (!s) return null;
  return (
    <section aria-labelledby="home-ci" className="mb-6 rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-ci" className="flex items-center gap-2 text-[15px] font-semibold text-navy"><Target className="size-4 text-brand" aria-hidden />Customer opportunities</h2>
        <div className="flex flex-wrap gap-3 text-sm">
          <Link href="/customer-intelligence/opportunities" className="font-semibold text-brand">Opportunity Centre</Link>
          <Link href="/atlas?ask=morning_briefing" className="inline-flex items-center gap-1 font-semibold text-brand"><Bot className="size-4" aria-hidden />Morning briefing</Link>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="New today" value={s.newToday.toLocaleString("en-GB")} href="/customer-intelligence/opportunities?sort=recent" />
        <Kpi label="Awaiting review" value={s.pendingReview.toLocaleString("en-GB")} href="/customer-intelligence/opportunities?stage=new" tone={s.pendingReview > 0 ? "warn" : "default"} />
        <Kpi label="Services overdue" value={s.overdue.toLocaleString("en-GB")} note={`${s.due.toLocaleString("en-GB")} due soon`} href="/customer-intelligence/reactivation?type=service_overdue" />
        <Kpi label="Reactivation and cross-selling" value={(s.reactivation + s.crossSell).toLocaleString("en-GB")} note={`${s.crossSell.toLocaleString("en-GB")} cross-selling`} href="/customer-intelligence/reactivation" />
      </div>
      <p className="mt-2 text-xs text-muted">{s.open.toLocaleString("en-GB")} open across your clients · {s.approved.toLocaleString("en-GB")} approved without a draft · {s.blocked.toLocaleString("en-GB")} blocked by contact protections. Nothing is sent automatically.</p>
    </section>
  );
}
