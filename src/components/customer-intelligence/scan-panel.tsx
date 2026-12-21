"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form-controls";
import { runScanAction, type ScanSummary } from "@/lib/actions/customer-intelligence";
import { OPPORTUNITY_TYPES, TYPE_LABELS } from "@/lib/customer-intelligence/labels";
import { useAction } from "@/components/revenue-intelligence/use-action";

/**
 * Manual scan. The scan only finds and updates opportunities: it never
 * contacts anyone, and dismissed or snoozed opportunities stay as they are.
 */
export function ScanPanel({ clientId, clientName, isAdmin, canEdit, defaultTypes = [] }: { clientId: string; clientName: string; isAdmin: boolean; canEdit: boolean; defaultTypes?: string[] }) {
  const [kind, setKind] = useState<"full" | "incremental">("full");
  const [scope, setScope] = useState<"client" | "all">("client");
  const [type, setType] = useState<string>(defaultTypes.length === 1 ? defaultTypes[0] : "");
  const [summary, setSummary] = useState<ScanSummary | null>(null);
  const { run, pending, error } = useAction();
  if (!canEdit) return null;
  const types = type ? [type] : defaultTypes;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Select aria-label="Scan type" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="w-auto">
          <option value="full">Full scan</option>
          <option value="incremental">Changes since last full scan</option>
        </Select>
        {isAdmin && (
          <Select aria-label="Scope" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} className="w-auto">
            <option value="client">{clientName}</option>
            <option value="all">Every client</option>
          </Select>
        )}
        <Select aria-label="Opportunity type" value={type} onChange={(e) => setType(e.target.value)} className="w-auto">
          <option value="">{defaultTypes.length > 1 ? "These opportunity types" : "All opportunity types"}</option>
          {OPPORTUNITY_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
        </Select>
        <Button icon={<RefreshCw className={`size-4 ${pending ? "animate-spin" : ""}`} />} loading={pending}
          onClick={() => run(() => runScanAction({ clientId: scope === "all" ? null : clientId, kind, types }), {
            success: (d) => `Scan ${d.status === "succeeded" ? "complete" : d.status}: ${d.discovered} new, ${d.updated} updated`, onDone: setSummary,
          })}>
          {pending ? "Scanning…" : "Run scan"}
        </Button>
      </div>
      {pending && <p role="status" className="text-sm text-muted">Scanning {scope === "all" ? "every client, one at a time" : clientName}. Large databases can take a little while.</p>}
      {summary && (
        <div role="status" className="rounded-xl border border-line bg-ice/60 p-3 text-sm">
          <p className="font-semibold text-navy">Scan {summary.status === "succeeded" ? "complete" : summary.status} in {summary.durationMs === null ? "—" : `${(summary.durationMs / 1000).toFixed(1)}s`}</p>
          <p className="text-muted">{summary.analysed.toLocaleString("en-GB")} customers analysed · {summary.discovered} discovered · {summary.updated} updated · {summary.excluded} left as they were (dismissed, lost or snoozed) · {summary.expired} expired</p>
          {summary.warnings.length > 0 && <ul className="mt-1 list-disc pl-5 text-[#92400e]">{summary.warnings.map((w, i) => <li key={i}>{w.detail}</li>)}</ul>}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      <p className="text-xs text-muted">Scans find and update opportunities only. They never contact customers. The daily 08:00 scan is off unless an owner or admin turns it on.</p>
    </div>
  );
}
