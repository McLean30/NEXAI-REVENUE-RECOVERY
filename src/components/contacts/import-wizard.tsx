"use client";

import Link from "next/link";
import Papa from "papaparse";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowLeft, ArrowRight, BadgeCheck, CheckCircle2, CircleAlert, Copy, FileSpreadsheet, Info,
  Loader2, ShieldOff, Upload, X,
} from "lucide-react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  CONTACT_FIELDS, FIELD_BY_KEY, IMPORT_BATCH_SIZE, MAX_COLUMNS, MAX_FILE_BYTES, MAX_ROWS,
  checkMapping, suggestMapping, type ColumnTarget,
} from "@/lib/contacts/fields";
import { ISSUE_LABELS, validateRows, type IssueCode, type ValidatedRow, type ValidationSummary } from "@/lib/contacts/validate";
import {
  finishImportAction, importBatchAction, matchContactsAction, previousImportOfFileAction, startImportAction,
} from "@/lib/actions/contacts";
import type { ClientOption } from "@/lib/contacts/types";

const STEPS = ["Client & file", "Preview", "Map columns", "Validate", "Eligibility", "Confirm", "Results"] as const;

interface Parsed {
  fileName: string;
  fileSize: number;
  sha256: string;
  headers: string[];
  rows: string[][];
}

interface Matches {
  existing: Set<string>;
  suppressed: Map<string, string>;
}

interface Results {
  importId: string;
  created: number;
  updated: number;
  skipped: number;
  suppressionsAdded: number;
  status: "completed" | "cancelled" | "failed";
  error?: string;
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCsv(file: File, useWorker = typeof Worker !== "undefined"): Promise<{ headers: string[]; rows: string[][]; error?: string }> {
  return new Promise((resolve) => {
    Papa.parse<string[]>(file, {
      // A background worker keeps the page responsive with large files.
      worker: useWorker,
      skipEmptyLines: "greedy",
      complete: (res) => {
        const data = res.data as string[][];
        if (data.length === 0) return resolve({ headers: [], rows: [], error: "The file is empty." });
        const raw = data[0].map((h, i) => (h ?? "").trim() || `Column ${i + 1}`);
        const seen = new Map<string, number>();
        const headers = raw.map((h) => {
          const n = (seen.get(h) ?? 0) + 1;
          seen.set(h, n);
          return n > 1 ? `${h} (${n})` : h;
        });
        resolve({ headers, rows: data.slice(1) });
      },
      error: () =>
        // If the worker can't start in this browser, parse on the main thread instead.
        useWorker ? parseCsv(file, false).then(resolve) : resolve({ headers: [], rows: [], error: "This file couldn't be read as CSV." }),
    });
  });
}

export function ImportWizard({ clients, initialClientId }: { clients: ClientOption[]; initialClientId: string | null }) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const usable = clients.filter((c) => !c.archived);
  const [step, setStep] = useState(0);
  const [clientId, setClientId] = useState(initialClientId && usable.some((c) => c.id === initialClientId) ? initialClientId : (usable[0]?.id ?? ""));
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [mapping, setMapping] = useState<ColumnTarget[]>([]);
  const [validation, setValidation] = useState<{ rows: ValidatedRow[]; summary: ValidationSummary } | null>(null);
  const [matches, setMatches] = useState<Matches | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [previousImport, setPreviousImport] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<"skip" | "fill_blanks">("skip");
  const [includeReview, setIncludeReview] = useState(true);
  const [ackEligibility, setAckEligibility] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const cancelRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const client = clients.find((c) => c.id === clientId);

  // Warn before leaving while an import is running.
  useEffect(() => {
    if (!progress) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [progress]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const mappingProblems = useMemo(() => checkMapping(mapping), [mapping]);

  async function onFile(file: File | undefined) {
    setFileError(null);
    setParsed(null);
    setValidation(null);
    setMatches(null);
    if (!file) return;
    if (!/\.csv$/i.test(file.name)) return setFileError("Choose a .csv file. Excel files can be saved as CSV first (File → Save As → CSV).");
    if (file.size === 0) return setFileError("The file is empty.");
    if (file.size > MAX_FILE_BYTES) return setFileError(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB. Split it into smaller files.`);
    setParsing(true);
    try {
      const [buf, result] = await Promise.all([file.arrayBuffer(), parseCsv(file)]);
      if (result.error) return setFileError(result.error);
      if (result.headers.length > MAX_COLUMNS) return setFileError(`The file has more than ${MAX_COLUMNS} columns.`);
      if (result.rows.length === 0) return setFileError("The file has a header row but no customers.");
      if (result.rows.length > MAX_ROWS) return setFileError(`The file has ${formatNumber(result.rows.length)} rows. The limit is ${formatNumber(MAX_ROWS)} per import — split the file.`);
      const sha256 = await sha256Hex(buf);
      setParsed({ fileName: file.name, fileSize: file.size, sha256, headers: result.headers, rows: result.rows });
      setMapping(suggestMapping(result.headers));
      const prev = await previousImportOfFileAction(clientId, sha256);
      setPreviousImport(prev.ok ? prev.data.importedAt : null);
    } finally {
      setParsing(false);
    }
  }

  async function runValidation() {
    if (!parsed) return;
    setChecking(true);
    setCheckError(null);
    // Yield so the spinner paints before validating thousands of rows.
    await new Promise((r) => setTimeout(r, 20));
    const v = validateRows(parsed.headers, parsed.rows, mapping);
    setValidation(v);
    const emails = v.rows.filter((r) => r.record).map((r) => r.record!.email);
    const res = await matchContactsAction(clientId, emails);
    setChecking(false);
    if (!res.ok) {
      setCheckError(res.message);
      if (res.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return;
    }
    setMatches({ existing: new Set(res.data.existing), suppressed: new Map(res.data.suppressed.map((s) => [s.email, s.reason])) });
    setStep(3);
  }

  const importable = useMemo(
    () => (validation ? validation.rows.filter((r) => r.record && (r.status === "valid" || (includeReview && r.status === "review"))) : []),
    [validation, includeReview],
  );
  const counts = useMemo(() => {
    if (!validation || !matches) return null;
    const existing = importable.filter((r) => matches.existing.has(r.record!.email)).length;
    const keptSuppressed = importable.filter((r) => matches.suppressed.has(r.record!.email)).length;
    const newOnes = importable.length - existing;
    const elig = { unknown: 0, pending_review: 0, consent_recorded: 0, ineligible: 0 };
    for (const r of importable) {
      if (matches.existing.has(r.record!.email)) continue;
      const s = r.record!.eligibility_status;
      if (s === "unknown" || s === "pending_review" || s === "consent_recorded" || s === "ineligible") elig[s]++;
      else elig.pending_review++;
    }
    const optOuts = importable.filter((r) => r.record!.suppress_reason).length;
    return { existing, keptSuppressed, newOnes, elig, optOuts };
  }, [importable, validation, matches]);

  async function runImport() {
    if (!parsed || !validation || !client) return;
    cancelRef.current = false;
    const columnMapping = Object.fromEntries(parsed.headers.map((h, i) => [h.slice(0, 200), mapping[i]]));
    const issues = validation.rows.flatMap((r) => r.issues).slice(0, 2000).map((i) => ({ row: i.row, field: i.field, code: i.code }));
    const start = await startImportAction({
      clientId,
      fileName: parsed.fileName.slice(0, 255),
      fileSize: parsed.fileSize,
      sha256: parsed.sha256,
      columnMapping,
      existingStrategy: strategy,
      includeReviewRows: includeReview,
      counts: {
        total: validation.summary.totalRows,
        valid: validation.summary.valid,
        review: validation.summary.review,
        rejected: validation.summary.rejected,
        duplicate: validation.summary.duplicate,
      },
      issues,
    });
    if (!start.ok) {
      toast({ tone: "error", title: "Import not started", description: start.message });
      return;
    }
    const importId = start.data.importId;
    const records = importable.map((r) => r.record!);
    const total = { created: 0, updated: 0, skipped: 0, suppressionsAdded: 0 };
    setProgress({ done: 0, total: records.length });
    setStep(6);
    let status: Results["status"] = "completed";
    let error: string | undefined;
    for (let i = 0; i < records.length; i += IMPORT_BATCH_SIZE) {
      if (cancelRef.current) {
        status = "cancelled";
        break;
      }
      const res = await importBatchAction(importId, records.slice(i, i + IMPORT_BATCH_SIZE));
      if (!res.ok) {
        status = "failed";
        error = res.message;
        break;
      }
      total.created += res.data.created;
      total.updated += res.data.updated;
      total.skipped += res.data.skipped_existing;
      total.suppressionsAdded += res.data.suppressions_added;
      setProgress({ done: Math.min(records.length, i + IMPORT_BATCH_SIZE), total: records.length });
    }
    await finishImportAction(importId, status);
    setProgress(null);
    setResults({ importId, ...total, status, error });
    router.refresh();
  }

  if (usable.length === 0) {
    return (
      <Card className="p-6 text-sm text-muted">
        There are no active clients to import into. <Link href="/clients/new" className="font-semibold text-brand">Add a client</Link> first.
      </Card>
    );
  }

  const canNext =
    (step === 0 && parsed && clientId) ||
    step === 1 ||
    (step === 2 && mappingProblems.length === 0) ||
    (step === 3 && importable.length > 0) ||
    (step === 4 && ackEligibility);

  return (
    <div className="space-y-5">
      <Stepper step={step} />
      <Card className="p-5 sm:p-6">
        <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-navy outline-none">
          <span className="sr-only">Step {step + 1} of {STEPS.length}: </span>
          {STEPS[step]}
        </h2>

        {/* ---------------------------------------------------- 1. client & file */}
        {step === 0 && (
          <div className="mt-5 space-y-6">
            <div className="max-w-md">
              <label htmlFor={`${id}-client`} className="text-sm font-semibold text-navy">Client business</label>
              <Select id={`${id}-client`} className="mt-1.5" value={clientId} onChange={(e) => { setClientId(e.target.value); setParsed(null); }}>
                {usable.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
              </Select>
              <p className="mt-1.5 text-xs text-muted">Contacts are stored only under this client and can never be moved to another client.</p>
            </div>
            <div>
              <label
                htmlFor={`${id}-file`}
                className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line-strong bg-canvas px-4 py-8 text-center transition-colors hover:border-brand hover:bg-brand-50 focus-within:border-brand"
              >
                {parsing ? <Loader2 className="size-7 animate-spin text-brand" aria-hidden /> : <Upload className="size-7 text-brand" aria-hidden />}
                <span className="font-semibold text-navy">{parsing ? "Reading file…" : parsed ? "Choose a different file" : "Choose a CSV file"}</span>
                <span className="text-xs text-muted">CSV up to {MAX_FILE_BYTES / 1024 / 1024} MB and {formatNumber(MAX_ROWS)} rows. Nothing is saved until you confirm.</span>
                <input id={`${id}-file`} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} disabled={parsing} />
              </label>
              {fileError && <Alert tone="error">{fileError}</Alert>}
              {parsed && (
                <div className="mt-4 flex items-start gap-3 rounded-xl border border-line bg-surface p-4">
                  <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-teal-700" aria-hidden />
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-semibold text-navy">{parsed.fileName}</p>
                    <p className="text-muted">{formatNumber(parsed.rows.length)} rows · {parsed.headers.length} columns · {(parsed.fileSize / 1024).toFixed(0)} KB</p>
                  </div>
                </div>
              )}
              {previousImport && (
                <Alert tone="warning">
                  This exact file was already imported for this client on {new Date(previousImport).toLocaleDateString("en-GB")}. Importing again is safe — existing contacts are not duplicated.
                </Alert>
              )}
            </div>
            <p className="flex items-start gap-2 text-xs text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              The file is read in your browser. Only the mapped customer fields are sent to the secure database when you confirm; the original file is not stored.
            </p>
          </div>
        )}

        {/* ---------------------------------------------------------- 2. preview */}
        {step === 1 && parsed && (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-muted">The first 5 of {formatNumber(parsed.rows.length)} rows, exactly as they appear in the file.</p>
            <ScrollTable headers={parsed.headers} rows={parsed.rows.slice(0, 5)} caption="First rows of the uploaded file" />
          </div>
        )}

        {/* ------------------------------------------------------------ 3. map */}
        {step === 2 && parsed && (
          <div className="mt-4 space-y-5">
            <p className="text-sm text-muted">
              Match each column to a customer field. Suggestions are pre-filled — please check them. Columns you don&apos;t need can be excluded,
              or kept as additional information.
            </p>
            {mappingProblems.map((p) => <Alert key={p.code + p.message} tone="error">{p.message}</Alert>)}
            <ul className="divide-y divide-line rounded-2xl border border-line">
              {parsed.headers.map((h, i) => {
                const sample = parsed.rows.find((r) => (r[i] ?? "").trim())?.[i] ?? "";
                return (
                  <li key={h} className="grid gap-2 p-3.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center sm:gap-4">
                    <div className="min-w-0">
                      <label htmlFor={`${id}-map-${i}`} className="block truncate text-sm font-semibold text-navy">{h}</label>
                      <p className="truncate text-xs text-muted">e.g. {sample || "(empty)"}</p>
                    </div>
                    <Select id={`${id}-map-${i}`} value={mapping[i]} onChange={(e) => setMapping((m) => m.map((t, j) => (j === i ? (e.target.value as ColumnTarget) : t)))}>
                      <option value="__ignore">Exclude this column</option>
                      <option value="__additional">Keep as additional information</option>
                      {CONTACT_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}{f.key === "email" ? " (required)" : ""}</option>)}
                    </Select>
                  </li>
                );
              })}
            </ul>
            {mappingProblems.length === 0 && <MappedPreview parsed={parsed} mapping={mapping} />}
          </div>
        )}

        {/* ------------------------------------------------------- 4. validate */}
        {step === 3 && validation && matches && counts && (
          <div className="mt-4 space-y-5">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label="Valid" value={validation.summary.valid} tone="teal" />
              <Tile label="Need review" value={validation.summary.review} tone="amber" />
              <Tile label="Duplicates in file" value={validation.summary.duplicate} tone="slate" />
              <Tile label="Rejected" value={validation.summary.rejected} tone="rose" />
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <Tile label="New contacts" value={counts.newOnes} tone="blue" />
              <Tile label="Already stored for this client" value={counts.existing} tone="slate" />
              <Tile label="Already suppressed (stay suppressed)" value={counts.keptSuppressed} tone="violet" />
            </div>
            {validation.summary.blankRowsSkipped > 0 && <p className="text-xs text-muted">{validation.summary.blankRowsSkipped} blank rows were ignored.</p>}

            <IssueList rows={validation.rows} />

            <fieldset className="space-y-2 rounded-2xl border border-line p-4">
              <legend className="px-1 text-sm font-semibold text-navy">Contacts already stored for this client</legend>
              <Radio name="strategy" checked={strategy === "skip"} onChange={() => setStrategy("skip")} label="Skip them (recommended)" hint="Existing records are left exactly as they are." />
              <Radio name="strategy" checked={strategy === "fill_blanks"} onChange={() => setStrategy("fill_blanks")} label="Fill in blank details only" hint="Adds missing names, phone, service or purchase date. Never overwrites existing values, and never changes eligibility or suppression." />
            </fieldset>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-line p-4 text-sm">
              <input type="checkbox" className="mt-0.5 size-5 accent-brand" checked={includeReview} onChange={(e) => setIncludeReview(e.target.checked)} />
              <span>
                <span className="font-semibold text-navy">Import rows that need review</span>
                <span className="block text-muted">Problem values (such as unreadable dates) are left blank and the contact&apos;s eligibility is set to pending review. Rejected rows and duplicates are never imported.</span>
              </span>
            </label>
            {importable.length === 0 && <Alert tone="error">There are no rows that can be imported.</Alert>}
          </div>
        )}

        {/* ---------------------------------------------------- 5. eligibility */}
        {step === 4 && counts && (
          <div className="mt-4 space-y-5">
            <div className="rounded-2xl border border-[#c4dcf7] bg-brand-50 p-4 text-sm leading-relaxed text-brand-700">
              <p className="font-semibold">No contact will be marked as eligible for email marketing by this import.</p>
              <p className="mt-1">
                Imported evidence is recorded for review only. An owner or admin must review the evidence for each contact (UK PECR and UK GDPR),
                and a separate provider-policy check happens before any sending. Missing or uncertain evidence keeps contacts out of
                campaign-ready audiences.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label="Unknown (no evidence)" value={counts.elig.unknown} tone="slate" />
              <Tile label="Pending review" value={counts.elig.pending_review} tone="amber" />
              <Tile label="Consent evidence recorded" value={counts.elig.consent_recorded} tone="sky" />
              <Tile label="Opted out → suppressed" value={counts.optOuts} tone="rose" />
            </div>
            <p className="text-xs text-muted">Counts are for new contacts. Existing contacts keep their current eligibility; opt-outs in the file are still added as suppressions.</p>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-line p-4 text-sm">
              <input type="checkbox" className="mt-0.5 size-5 accent-brand" checked={ackEligibility} onChange={(e) => setAckEligibility(e.target.checked)} />
              <span className="text-ink">I understand these contacts are not eligible for marketing until their evidence has been reviewed and verified.</span>
            </label>
          </div>
        )}

        {/* --------------------------------------------------------- 6. confirm */}
        {step === 5 && parsed && counts && client && (
          <div className="mt-4 space-y-4 text-sm">
            <dl className="grid gap-x-6 gap-y-3 rounded-2xl border border-line p-4 sm:grid-cols-2">
              <Row label="Client" value={client.businessName} />
              <Row label="File" value={parsed.fileName} />
              <Row label="Rows to send" value={formatNumber(importable.length)} />
              <Row label="New contacts" value={formatNumber(counts.newOnes)} />
              <Row label="Existing contacts" value={`${formatNumber(counts.existing)} · ${strategy === "skip" ? "skipped" : "blank details filled"}`} />
              <Row label="Opt-outs to suppress" value={formatNumber(counts.optOuts)} />
              <Row label="Not imported" value={`${formatNumber(validation!.summary.rejected)} rejected, ${formatNumber(validation!.summary.duplicate)} duplicates${includeReview ? "" : `, ${formatNumber(validation!.summary.review)} needing review`}`} />
            </dl>
            <p className="text-muted">The import runs in batches of {IMPORT_BATCH_SIZE}. You can stop it between batches; anything already saved stays, and re-running the file later won&apos;t create duplicates.</p>
          </div>
        )}

        {/* --------------------------------------------------------- 7. results */}
        {step === 6 && (
          <div className="mt-4 space-y-5" aria-live="polite">
            {progress && (
              <div className="space-y-3">
                <p className="flex items-center gap-2 text-sm font-semibold text-navy"><Loader2 className="size-4 animate-spin" aria-hidden /> Importing {formatNumber(progress.done)} of {formatNumber(progress.total)}…</p>
                <div className="h-3 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Import progress">
                  <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
                </div>
                <Button variant="secondary" onClick={() => (cancelRef.current = true)} icon={<X className="size-4" aria-hidden />}>Stop after this batch</Button>
              </div>
            )}
            {results && (
              <>
                {results.status === "completed" && <Alert tone="success">Import complete.</Alert>}
                {results.status === "cancelled" && <Alert tone="warning">Import stopped. Contacts saved before stopping have been kept.</Alert>}
                {results.status === "failed" && <Alert tone="error">The import stopped: {results.error} Contacts saved before the problem have been kept; re-running the same file is safe.</Alert>}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Tile label="Contacts added" value={results.created} tone="teal" />
                  <Tile label="Existing (skipped)" value={results.skipped} tone="slate" />
                  <Tile label="Existing (blanks filled)" value={results.updated} tone="blue" />
                  <Tile label="Suppressions added" value={results.suppressionsAdded} tone="violet" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <ButtonLink href={`/customer-databases/imports/${results.importId}`} variant="secondary">View import summary</ButtonLink>
                  <ButtonLink href={`/customer-databases?client=${clientId}`}>Go to contacts</ButtonLink>
                </div>
              </>
            )}
          </div>
        )}

        {checkError && <Alert tone="error">{checkError}</Alert>}

        {/* --------------------------------------------------------- navigation */}
        {step < 6 && (
          <div className="mt-6 flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-between">
            <div className="flex gap-2">
              <ButtonLink href={`/customer-databases?client=${clientId}`} variant="ghost">Cancel</ButtonLink>
              {step > 0 && <Button variant="secondary" onClick={() => setStep(step - 1)} icon={<ArrowLeft className="size-4" aria-hidden />}>Back</Button>}
            </div>
            {step === 2 ? (
              <Button onClick={runValidation} disabled={mappingProblems.length > 0} loading={checking}>
                {checking ? "Validating…" : "Validate records"}
              </Button>
            ) : step === 5 ? (
              <Button onClick={runImport} icon={<Upload className="size-4" aria-hidden />}>Import {formatNumber(importable.length)} rows</Button>
            ) : (
              <Button onClick={() => setStep(step + 1)} disabled={!canNext}>
                Continue <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

/* ----------------------------------------------------------------- helpers */

function Stepper({ step }: { step: number }) {
  return (
    <>
      <p className="text-sm font-semibold text-navy sm:hidden">Step {step + 1} of {STEPS.length} · {STEPS[step]}</p>
      <ol className="hidden gap-2 sm:flex" aria-label="Import steps">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 flex-col gap-1.5" aria-current={i === step ? "step" : undefined}>
            <span className={cn("h-1.5 rounded-full", i < step ? "bg-teal" : i === step ? "bg-brand" : "bg-line")} />
            <span className={cn("text-xs font-medium", i === step ? "text-navy" : "text-muted")}>{s}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Alert({ tone, children }: { tone: "error" | "warning" | "success"; children: ReactNode }) {
  const styles = {
    error: "border-[#f3c4bf] bg-[#fef3f2] text-[#912018]",
    warning: "border-[#f1d9a6] bg-[#fff8ea] text-[#6b3d00]",
    success: "border-[#bfe8e2] bg-teal-50 text-teal-700",
  }[tone];
  const Icon = tone === "error" ? CircleAlert : tone === "warning" ? AlertTriangle : CheckCircle2;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("mt-3 flex items-start gap-2.5 rounded-xl border p-3.5 text-sm", styles)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

function Tile({ label, value, tone }: { label: string; value: number; tone: "teal" | "amber" | "slate" | "rose" | "blue" | "violet" | "sky" }) {
  const t = {
    teal: "text-teal-700", amber: "text-[#8a4b00]", slate: "text-navy", rose: "text-[#a3261d]", blue: "text-brand-700", violet: "text-[#5b3cc4]", sky: "text-[#075985]",
  }[tone];
  return (
    <div className="rounded-2xl border border-line bg-surface p-3.5">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={cn("mt-1 font-display text-2xl font-bold tabular", t)}>{formatNumber(value)}</p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="truncate font-semibold text-navy">{value}</dd>
    </div>
  );
}

function Radio({ name, checked, onChange, label, hint }: { name: string; checked: boolean; onChange: () => void; label: string; hint: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl p-2 text-sm hover:bg-canvas">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-0.5 size-5 accent-brand" />
      <span>
        <span className="font-semibold text-navy">{label}</span>
        <span className="block text-muted">{hint}</span>
      </span>
    </label>
  );
}

function ScrollTable({ headers, rows, caption }: { headers: string[]; rows: (string | null)[][]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-line" tabIndex={0} role="region" aria-label={caption}>
      <table className="min-w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line bg-canvas text-xs text-muted">
            {headers.map((h) => <th key={h} scope="col" className="px-3 py-2.5 font-semibold whitespace-nowrap">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            <tr key={i}>
              {headers.map((_, j) => <td key={j} className="max-w-56 truncate px-3 py-2 whitespace-nowrap text-ink">{r[j] || <span className="text-muted">—</span>}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MappedPreview({ parsed, mapping }: { parsed: Parsed; mapping: ColumnTarget[] }) {
  const sample = useMemo(() => validateRows(parsed.headers, parsed.rows.slice(0, 5), mapping), [parsed, mapping]);
  const keys = ["email", "first_name", "last_name", "previous_service", "last_purchase_date", "eligibility_status"] as const;
  const labels: Record<(typeof keys)[number], string> = {
    email: "Email", first_name: "First name", last_name: "Last name", previous_service: "Previous service",
    last_purchase_date: "Last purchase", eligibility_status: "Eligibility on import",
  };
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-navy">How the first rows will be stored</h3>
      <ScrollTable
        caption="Preview of mapped records"
        headers={keys.map((k) => labels[k])}
        rows={sample.rows.map((r) => (r.record ? keys.map((k) => String(r.record![k] ?? "").replaceAll("_", " ") || null) : ["(row will be rejected)", null, null, null, null, null]))}
      />
    </div>
  );
}

const ISSUE_GROUPS: { title: string; icon: typeof CircleAlert; codes: IssueCode[]; tone: string }[] = [
  { title: "Rejected rows", icon: CircleAlert, codes: ["missing_email", "invalid_email"], tone: "text-[#a3261d]" },
  { title: "Duplicates within the file", icon: Copy, codes: ["duplicate_in_file"], tone: "text-navy" },
  { title: "Values needing review", icon: AlertTriangle, codes: ["invalid_date", "future_date", "value_too_long", "additional_fields_limit"], tone: "text-[#8a4b00]" },
  { title: "Eligibility evidence needing review", icon: BadgeCheck, codes: ["unrecognised_consent", "consent_without_evidence", "soft_opt_in_needs_review"], tone: "text-[#8a4b00]" },
  { title: "Opt-outs (will be suppressed)", icon: ShieldOff, codes: ["opt_out_recorded"], tone: "text-[#5b3cc4]" },
];

function IssueList({ rows }: { rows: ValidatedRow[] }) {
  const all = rows.flatMap((r) => r.issues);
  const groups = ISSUE_GROUPS.map((g) => ({ ...g, issues: all.filter((i) => g.codes.includes(i.code)) })).filter((g) => g.issues.length);
  if (groups.length === 0) return <p className="flex items-center gap-2 text-sm text-teal-700"><CheckCircle2 className="size-4" aria-hidden /> No problems found.</p>;
  return (
    <div className="space-y-2">
      {groups.map((g) => (
        <details key={g.title} className="group rounded-2xl border border-line">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm">
            <span className={cn("flex items-center gap-2 font-semibold", g.tone)}><g.icon className="size-4" aria-hidden />{g.title}</span>
            <span className="rounded-full bg-canvas px-2 py-0.5 text-xs font-semibold text-navy tabular">{formatNumber(g.issues.length)}</span>
          </summary>
          <ul className="max-h-64 divide-y divide-line overflow-y-auto border-t border-line text-sm">
            {g.issues.slice(0, 200).map((i, n) => (
              <li key={n} className="flex gap-3 px-4 py-2">
                <span className="w-16 shrink-0 text-muted tabular">Row {i.row}</span>
                <span className="text-ink">
                  {i.field !== "row" && i.field !== "email" ? <strong className="font-semibold">{FIELD_BY_KEY[i.field]?.label ?? i.field}: </strong> : null}
                  {ISSUE_LABELS[i.code]}
                </span>
              </li>
            ))}
            {g.issues.length > 200 && <li className="px-4 py-2 text-muted">…and {formatNumber(g.issues.length - 200)} more (all recorded in the import summary).</li>}
          </ul>
        </details>
      ))}
    </div>
  );
}
