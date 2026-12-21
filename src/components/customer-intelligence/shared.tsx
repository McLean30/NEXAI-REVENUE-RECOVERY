import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { FACTOR_LABELS, PROTECTION_LABELS, STAGE_LABELS, STAGE_TONES, TYPE_LABELS, priorityBand, type OpportunityStage, type OpportunityType } from "@/lib/customer-intelligence/labels";

/* Server-safe building blocks for the Customer Intelligence workspace. */

export const CI_TABS = [
  { href: "/customer-intelligence", label: "Overview" },
  { href: "/customer-intelligence/audit", label: "Database Audit" },
  { href: "/customer-intelligence/reactivation", label: "Reactivation" },
  { href: "/customer-intelligence/cross-selling", label: "Cross-Selling" },
  { href: "/customer-intelligence/opportunities", label: "Opportunity Centre" },
  { href: "/customer-intelligence/segments", label: "Customer Segments" },
  { href: "/customer-intelligence/catalogue", label: "Service Catalogue" },
] as const;

export type CiTab = (typeof CI_TABS)[number]["href"];

export function CiTabs({ active, clientId }: { active: CiTab; clientId?: string | null }) {
  return (
    <nav aria-label="Customer intelligence" className="-mx-4 mb-6 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max gap-1 rounded-2xl border border-line bg-surface p-1 shadow-card">
        {CI_TABS.map((t) => (
          <li key={t.href}>
            <Link
              href={clientId ? `${t.href}?client=${clientId}` : t.href}
              aria-current={t.href === active ? "page" : undefined}
              className={cn("block rounded-xl px-3 py-2 text-sm font-semibold transition-colors", t.href === active ? "bg-navy text-white" : "text-muted hover:bg-ice hover:text-navy")}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const control = "block w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:ring-4 focus:ring-brand/15 focus:outline-none";

/** Client chooser as a GET form (works without JavaScript; the URL is shareable). */
export function ClientPicker({ action, clients, clientId, extra, allowAll = false }: { action: string; clients: { id: string; name: string }[]; clientId: string | null; extra?: React.ReactNode; allowAll?: boolean }) {
  return (
    <form method="get" action={action} className="mb-6 flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card" aria-label="Choose client">
      <label className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1 text-xs font-semibold text-muted">
        Client
        <select name="client" defaultValue={clientId ?? ""} className={control}>
          {allowAll && <option value="">All clients you can see</option>}
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {extra}
      <button type="submit" className="min-h-10 rounded-xl bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy/90">Show</button>
    </form>
  );
}

export function controlClass() {
  return control;
}

export function TypeBadge({ type }: { type: OpportunityType }) {
  const tone = type.startsWith("service") ? "blue" : type.includes("dormant") ? "amber" : type === "cross_sell" ? "violet" : type.includes("quote") ? "navy" : type.includes("capacity") || type.includes("appointment") ? "teal" : "sky";
  return <Badge tone={tone} dot={false}>{TYPE_LABELS[type] ?? type}</Badge>;
}

export function StageBadge({ stage }: { stage: OpportunityStage }) {
  return <Badge tone={STAGE_TONES[stage] ?? "slate"}>{STAGE_LABELS[stage] ?? stage}</Badge>;
}

/** Priority is a ranking (0–100), never a probability. */
export function PriorityPill({ priority }: { priority: number }) {
  const b = priorityBand(priority);
  return (
    <span className="inline-flex items-center gap-1.5" title="Priority score for ordering work (0–100). Not a probability of conversion.">
      <span className={cn("inline-grid min-w-9 place-items-center rounded-lg px-1.5 py-0.5 text-sm font-bold tabular-nums", b.tone === "rose" ? "bg-[#fdeeee] text-[#a3261d]" : b.tone === "amber" ? "bg-[#fff6e5] text-[#92400e]" : "bg-ice text-muted")}>{priority}</span>
      <span className="text-xs text-muted">{b.label}</span>
    </span>
  );
}

export function PriorityBreakdown({ reasons }: { reasons: { factor: string; points: number; max: number }[] }) {
  if (reasons.length === 0) return <p className="text-sm text-muted">No scoring factors applied.</p>;
  return (
    <ul className="space-y-1.5">
      {[...reasons].sort((a, b) => b.max - a.max).map((r) => (
        <li key={r.factor} className="text-sm">
          <div className="flex justify-between gap-3"><span className="text-ink">{FACTOR_LABELS[r.factor] ?? r.factor}</span><span className="tabular-nums text-muted">{r.points} of {r.max}</span></div>
          <div className="mt-0.5 h-1.5 rounded-full bg-ice" aria-hidden><div className="h-1.5 rounded-full bg-brand" style={{ width: `${r.max ? (r.points / r.max) * 100 : 0}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

export function ProtectionList({ reasons, empty = "No contact restrictions." }: { reasons: { code: string; level: string; detail: string }[]; empty?: string }) {
  if (reasons.length === 0) return <p className="text-sm text-teal-700">{empty}</p>;
  return (
    <ul className="space-y-1">
      {reasons.map((r) => (
        <li key={r.code} className="flex items-start gap-2 text-sm">
          <Badge tone={r.level === "block" ? "rose" : r.level === "channel" ? "amber" : "slate"} dot={false}>{r.level === "block" ? "Blocked" : r.level === "channel" ? "Channel" : "Review"}</Badge>
          <span className="text-ink">{PROTECTION_LABELS[r.code] ?? r.detail}</span>
        </li>
      ))}
    </ul>
  );
}

export function ChannelChips({ channels, blocked }: { channels: { email: boolean; sms: boolean }; blocked: boolean }) {
  if (blocked) return <Badge tone="rose">Contact blocked</Badge>;
  return (
    <span className="flex flex-wrap gap-1">
      <Badge tone={channels.email ? "teal" : "slate"} dot={false}>{channels.email ? "Email ✓" : "No email"}</Badge>
      <Badge tone={channels.sms ? "teal" : "slate"} dot={false}>{channels.sms ? "Text ✓" : "No text"}</Badge>
    </span>
  );
}

export function EvidenceNote({ quality, confidence, missing }: { quality: string; confidence: string; missing: string[] }) {
  return (
    <span className="text-xs text-muted">
      Evidence {quality}, confidence {confidence}
      {missing.length > 0 && <> · missing: {missing.join(", ")}</>}
    </span>
  );
}

/** Formats a count with British separators. */
export const num = (v: number | null | undefined) => (v === null || v === undefined ? "Not recorded" : v.toLocaleString("en-GB"));
export const pct = (n: number | null | undefined, d: number | null | undefined) => (n === null || n === undefined || !d ? "—" : `${Math.round((n / d) * 100)}%`);
