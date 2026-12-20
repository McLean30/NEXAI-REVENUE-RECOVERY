"use client";

import Papa from "papaparse";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Download, FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Select } from "@/components/ui/form-controls";
import { importQuotationsAction } from "@/lib/actions/revenue-intelligence";
import {
  QUOTATION_FIELDS, QUOTATION_FIELD_LABELS, QUOTATION_ISSUE_LABELS, prepareQuotationRows, quotationErrorReport, sha256Hex, suggestQuotationMapping,
  toImportPayload, type QuotationField,
} from "@/lib/revenue/quotation-import";
import { formatMoney } from "@/lib/revenue/money";
import { useAction } from "./use-action";

const MAX_BYTES = 5 * 1024 * 1024;

type Parsed = { fileName: string; text: string; headers: string[]; rows: string[][] };

/**
 * Quotation import: read the CSV in the browser, map headings, preview every
 * row's issues, then send the prepared rows to the database, which matches
 * customers within the chosen client only, handles duplicates and refuses a
 * file it has already imported. Nothing is saved until "Import".
 */
export function QuotationImportWizard({ clients, today }: { clients: { id: string; name: string }[]; today: string }) {
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<(QuotationField | null)[]>([]);
  const [dateOrder, setDateOrder] = useState<"dmy" | "mdy">("dmy");
  const [updateExisting, setUpdateExisting] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; updated: number; skipped: number; invalid: number; unmatched: number; ambiguous: number; results: { row: number; outcome: string }[] } | null>(null);
  const { run, pending, error } = useAction();

  const prepared = useMemo(() => (parsed ? prepareQuotationRows(parsed.headers, parsed.rows, mapping, { today, dateOrder }) : null), [parsed, mapping, today, dateOrder]);
  const hasReference = mapping.includes("reference");

  function onFile(file: File | undefined) {
    setReadError(null); setResult(null); setParsed(null);
    if (!file) return;
    if (file.size > MAX_BYTES) { setReadError("The file is larger than 5 MB. Split it into smaller files."); return; }
    file.text().then((text) => {
      const res = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
      const all = (res.data as string[][]).map((r) => r.map((v) => String(v ?? "")));
      if (all.length < 2) { setReadError("The file needs a heading row and at least one quotation."); return; }
      if (all.length - 1 > 5000) { setReadError("At most 5,000 quotations per file."); return; }
      const headers = all[0].map((h, i) => h.trim() || `Column ${i + 1}`);
      setParsed({ fileName: file.name, text, headers, rows: all.slice(1) });
      setMapping(suggestQuotationMapping(headers));
    }).catch(() => setReadError("This file couldn't be read."));
  }

  async function doImport() {
    if (!parsed || !prepared) return;
    const sha = await sha256Hex(parsed.text);
    run(() => importQuotationsAction({ clientId, fileName: parsed.fileName, sha256: sha, rows: toImportPayload(prepared.importable), updateExisting }), {
      success: (d) => `${d.created} added, ${d.updated} updated, ${d.skipped} skipped`,
      onDone: (d) => setResult(d),
      refresh: false,
    });
  }

  function downloadReport() {
    if (!prepared) return;
    const csv = quotationErrorReport(prepared, result?.results ?? []);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = "quotation-import-report.csv"; a.click();
    URL.revokeObjectURL(url);
  }

  if (result) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {([["Added", result.created], ["Updated", result.updated], ["Skipped", result.skipped], ["Invalid", result.invalid], ["Customer not matched", result.unmatched], ["Several possible customers", result.ambiguous]] as const).map(([l, v]) => (
            <div key={l} className="rounded-2xl border border-line bg-surface p-3"><div className="text-xs text-muted">{l}</div><div className="text-xl font-semibold text-navy">{v}</div></div>
          ))}
        </div>
        <p className="text-sm text-muted">Unmatched and ambiguous quotations were imported without a customer. Open each one to choose the right customer — customers are never combined automatically. Scores and eligibility are calculated next.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon={<Download className="size-4" />} onClick={downloadReport}>Download row report</Button>
          <Link className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white" href={`/revenue-intelligence/quotations?client=${clientId}`}>View quotations</Link>
          <Button variant="ghost" onClick={() => { setResult(null); setParsed(null); }}>Import another file</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="qi-client" label="Client" required hint="Customers are matched within this client only.">
          <Select id="qi-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
        <Field id="qi-file" label="CSV file" required hint="Up to 5,000 rows and 5 MB. Export from your quoting system as CSV.">
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-line-strong bg-canvas px-3 py-2.5 text-sm font-semibold text-navy hover:bg-ice">
            <FileUp className="size-4" aria-hidden />{parsed ? parsed.fileName : "Choose a file"}
            <input id="qi-file" type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
        </Field>
      </div>
      {readError && <p role="alert" className="text-sm text-[#b42318]">{readError}</p>}

      {parsed && prepared && (
        <>
          <section className="space-y-3">
            <h2 className="text-[15px] font-semibold text-navy">1. Match your columns</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {parsed.headers.map((h, i) => (
                <Field key={`${h}-${i}`} id={`qi-map-${i}`} label={h} hint={parsed.rows[0]?.[i] ? `e.g. ${parsed.rows[0][i].slice(0, 40)}` : undefined}>
                  <Select id={`qi-map-${i}`} value={mapping[i] ?? ""} onChange={(e) => setMapping((m) => m.map((v, j) => (j === i ? ((e.target.value || null) as QuotationField | null) : v === e.target.value ? null : v)))}>
                    <option value="">Don&apos;t import</option>
                    {QUOTATION_FIELDS.map((f) => <option key={f} value={f}>{QUOTATION_FIELD_LABELS[f]}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">Dates like 03/04/2026 are
                <select value={dateOrder} onChange={(e) => setDateOrder(e.target.value as "dmy" | "mdy")} className="rounded-lg border border-line px-2 py-1"><option value="dmy">day/month/year (UK)</option><option value="mdy">month/day/year</option></select>
              </label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />Update quotations that already exist (matched by reference)</label>
            </div>
            {!hasReference && <p role="alert" className="text-sm text-[#b42318]">Choose which column holds the quotation reference.</p>}
          </section>

          <section className="space-y-3">
            <h2 className="text-[15px] font-semibold text-navy">2. Check the preview</h2>
            <div className="flex flex-wrap gap-2 text-sm">
              <Badge tone="teal">{prepared.counts.importable} ready to import</Badge>
              {prepared.counts.blocked > 0 && <Badge tone="rose">{prepared.counts.blocked} will be skipped</Badge>}
              {prepared.counts.withIssues > 0 && <Badge tone="amber">{prepared.counts.withIssues} with notes</Badge>}
              {prepared.counts.noIdentifier > 0 && <Badge tone="amber">{prepared.counts.noIdentifier} need manual customer matching</Badge>}
              {prepared.counts.expired > 0 && <Badge tone="amber">{prepared.counts.expired} with expired prices</Badge>}
              <Badge tone="slate">{formatMoney(prepared.counts.totalValuePence, { whole: true })} quoted{prepared.counts.unknownValue ? ` (+${prepared.counts.unknownValue} unknown)` : ""}</Badge>
            </div>
            <div className="max-h-[28rem] overflow-auto rounded-2xl border border-line">
              <table className="w-full min-w-[44rem] text-sm">
                <thead className="sticky top-0 bg-canvas text-left text-xs uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Reference</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2">Issued</th><th className="px-3 py-2">Expires</th><th className="px-3 py-2">Match on</th><th className="px-3 py-2">Notes</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {prepared.rows.slice(0, 200).map((r) => (
                    <tr key={r.data.row_number} className={r.blocked ? "bg-[#fdeeee]/50" : undefined}>
                      <td className="px-3 py-1.5 tabular-nums">{r.data.row_number}</td>
                      <td className="px-3 py-1.5">{r.data.reference ?? "—"}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{r.data.amount_pence ? formatMoney(Number(r.data.amount_pence)) : "Unknown"}</td>
                      <td className="px-3 py-1.5">{r.data.issued_on ?? "—"}</td>
                      <td className="px-3 py-1.5">{r.data.expires_on ?? "—"}</td>
                      <td className="px-3 py-1.5 text-xs">{[r.data.customer_reference && "customer ref", r.data.external_customer_ref && "external ref", r.data.email && "email", r.data.mobile && "mobile"].filter(Boolean).join(", ") || "—"}</td>
                      <td className="px-3 py-1.5 text-xs">{r.issues.map((i) => QUOTATION_ISSUE_LABELS[i]).join("; ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {prepared.rows.length > 200 && <p className="text-xs text-muted">Showing the first 200 rows; all {prepared.rows.length} are checked and counted above.</p>}
          </section>

          <section className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void doImport()} loading={pending} disabled={!hasReference || prepared.counts.importable === 0 || !clientId}>Import {prepared.counts.importable} quotations</Button>
            <Button variant="secondary" icon={<Download className="size-4" />} onClick={downloadReport}>Download row report</Button>
            <span className="text-xs text-muted">The whole file is imported or nothing is. Importing the same file again is refused.</span>
          </section>
          {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
        </>
      )}
    </div>
  );
}
