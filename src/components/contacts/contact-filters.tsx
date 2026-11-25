"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { Search, X } from "lucide-react";
import { Input, Select } from "@/components/ui/form-controls";
import { Button } from "@/components/ui/button";
import { EFFECTIVE_ELIGIBILITY, ELIGIBILITY_LABELS } from "@/lib/contacts/eligibility";
import { ACTIVITY_OPTIONS } from "@/lib/contacts/segments";

/** Search and filters kept in the URL, so results are shareable and survive refresh. */
export function ContactFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const id = useId();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(params.get("q") ?? "");

  const push = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete("page");
    start(() => router.push(`${pathname}?${next.toString()}`));
  };

  // Debounced search.
  useEffect(() => {
    if ((params.get("q") ?? "") === q) return;
    const t = setTimeout(() => push({ q: q.trim() }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const active = Boolean(params.get("q") || params.get("eligibility") || params.get("activity"));

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center" aria-busy={pending || undefined}>
      <div className="relative flex-1">
        <label htmlFor={`${id}-q`} className="sr-only">
          Search contacts
        </label>
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input id={`${id}-q`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search email, name or customer reference" className="pl-10" autoComplete="off" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:flex">
        <div className="lg:w-56">
          <label htmlFor={`${id}-e`} className="sr-only">
            Filter by marketing eligibility
          </label>
          <Select id={`${id}-e`} value={params.get("eligibility") ?? ""} onChange={(e) => push({ eligibility: e.target.value })}>
            <option value="">All eligibility states</option>
            <option value="marketing_eligible">Eligible for marketing</option>
            {EFFECTIVE_ELIGIBILITY.map((s) => (
              <option key={s} value={s}>
                {ELIGIBILITY_LABELS[s]}
              </option>
            ))}
          </Select>
        </div>
        <div className="lg:w-60">
          <label htmlFor={`${id}-a`} className="sr-only">
            Filter by last purchase
          </label>
          <Select id={`${id}-a`} value={params.get("activity") ?? ""} onChange={(e) => push({ activity: e.target.value })}>
            {Object.entries(ACTIVITY_OPTIONS).map(([k, label]) => (
              <option key={k} value={k === "any" ? "" : k}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {active && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setQ("");
            push({ q: "", eligibility: "", activity: "" });
          }}
          icon={<X className="size-4" aria-hidden />}
        >
          Clear
        </Button>
      )}
    </div>
  );
}
