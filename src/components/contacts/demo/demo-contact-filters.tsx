"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { Search, X } from "lucide-react";
import { Input, Select } from "@/components/ui/form-controls";
import { Button } from "@/components/ui/button";

type Options = Record<string, string>;
const FILTER_KEYS = ["segment", "eligibility", "status", "recency"] as const;

/** Search and filters kept in the URL, so results are shareable and survive refresh. */
export function DemoContactFilters({
  segments, eligibility, statuses, recency,
}: { segments: Options; eligibility: Options; statuses: Options; recency: Options }) {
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
    start(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
  };

  useEffect(() => {
    if ((params.get("q") ?? "") === q) return;
    const t = setTimeout(() => push({ q: q.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const active = Boolean(params.get("q") || FILTER_KEYS.some((k) => params.get(k)));
  const selects: { key: (typeof FILTER_KEYS)[number]; label: string; all: string; options: Options }[] = [
    { key: "segment", label: "Filter by customer segment", all: "All segments", options: segments },
    { key: "eligibility", label: "Filter by marketing eligibility", all: "All eligibility", options: eligibility },
    { key: "status", label: "Filter by customer status", all: "All statuses", options: statuses },
    { key: "recency", label: "Filter by last service", all: "Any last service", options: recency },
  ];

  return (
    <div className="flex flex-col gap-3" aria-busy={pending || undefined}>
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <label htmlFor={`${id}-q`} className="sr-only">Search contacts</label>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input id={`${id}-q`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, ID or service" className="pl-10" autoComplete="off" />
        </div>
        {active && (
          <Button
            variant="ghost"
            size="sm"
            className="self-start sm:self-center"
            onClick={() => {
              setQ("");
              push({ q: "", segment: "", eligibility: "", status: "", recency: "" });
            }}
            icon={<X className="size-4" aria-hidden />}
          >
            Clear filters
          </Button>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        {selects.map((s) => (
          <div key={s.key}>
            <label htmlFor={`${id}-${s.key}`} className="sr-only">{s.label}</label>
            <Select id={`${id}-${s.key}`} name={s.key} value={params.get(s.key) ?? ""} onChange={(e) => push({ [s.key]: e.target.value })}>
              <option value="">{s.all}</option>
              {Object.entries(s.options).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </Select>
          </div>
        ))}
      </div>
    </div>
  );
}
