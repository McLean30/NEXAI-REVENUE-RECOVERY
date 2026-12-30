"use client";

import Link from "next/link";
import Papa from "papaparse";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowLeft, ArrowRight, BadgeCheck, CalendarDays, CheckCircle2, CircleAlert, Copy, EyeOff, FileSpreadsheet,
  Info, Loader2, ShieldOff, Sparkles, Upload, UserX, X,
} from "lucide-react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { formatNumber, formatPence } from "@/lib/format";
import {
  CONTACT_FIELDS, FIELD_BY_KEY, IMPORT_BATCH_SIZE, MAX_COLUMNS, MAX_FILE_BYTES, MAX_ROWS, checkMapping, type ColumnTarget,
} from "@/lib/contacts/fields";
import { ISSUE_LABELS, validateRows, type IssueCode, type ValidatedRow, type ValidationSummary } from "@/lib/contacts/validate";
import { KIND_LABELS, analyseColumns, analyseDateFormats, targetsFrom, type ColumnAnalysis } from "@/lib/contacts/mapping";
import { XlsxError, findHeaderRow, readXlsx } from "@/lib/contacts/xlsx";
import type { DateOrder } from "@/lib/contacts/normalise";
import {
  commitImportAction, finishImportAction, matchContactsExtendedAction, previousImportOfFileAction, stageRowsAction, startImportAction,
} from "@/lib/actions/contacts";
import type { ClientOption } from "@/lib/contacts/types";

const STEPS = ["Upload", "Analyse", "Map columns", "Validate", "Review", "Confirm", "Results"] as const;

interface SourceSheet {
  name: string;
  rows: string[][];
  formulaCells: number;
  truncated: boolean;
  hidden: boolean;
}

interface Source {
  fileName: string;
  fileSize: number;
  sha256: string;
  format: "csv" | "xlsx";
  sheets: SourceSheet[];
}

/** The chosen sheet, cut at the header row. */
interface Table {
  sheet: SourceSheet;
  headerIndex: number;
  headers: string[];
  rows: string[][];
}

interface Matches {
  emails: Set<string>;
  phones: Set<string>;
  references: Set<string>;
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

/**
 * Every row of a CSV, as text. Blank lines are kept so row numbers match the spreadsheet.
 * Parsed on the main thread: a background worker that fails to start never reports back,
 * which left the page stuck on "Reading file…". Files are capped at 5 MB, which parses quickly.
 */
function parseCsv(file: File): Promise<{ rows: string[][]; error?: string }> {
  return new Promise((resolve) => {
    Papa.parse<string[]>(file, {
      skipEmptyLines: false,
      complete: (res) => {
        const rows = (res.data as string[][]).map((r) => r.map((v) => String(v ?? "")));
        // A trailing newline produces one empty row at the end.
        while (rows.length && rows[rows.length - 1].every((v) => !v.trim())) rows.pop();
        resolve(rows.length ? { rows } : { rows: [], error: "The file is empty." });
      },
      error: () => resolve({ rows: [], error: "This file couldn't be read as CSV." }),
    });
  });
}

function uniqueHeaders(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    const base = (h ?? "").trim().slice(0, 200) || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  });
}

function cutTable(sheet: SourceSheet, headerIndex: number): Table {
  const headerRow = sheet.rows[headerIndex] ?? [];
  const width = Math.max(headerRow.length, ...sheet.rows.slice(headerIndex + 1, headerIndex + 200).map((r) => r.length));
  const headers = uniqueHeaders(Array.from({ length: width }, (_, i) => headerRow[i] ?? ""));
  return { sheet, headerIndex, headers, rows: sheet.rows.slice(headerIndex + 1) };
}

const nonBlank = (rows: string[][]) => rows.filter((r) => r.some((v) => v && v.trim())).length;

export function ImportWizard({ clients, initialClientId }: { clients: ClientOption[]; initialClientId: string | null }) {
  const router = useRouter();
  const { toast } = useToast();
  const id = useId();
  const usable = clients.filter((c) => !c.archived);
  const [step, setStep] = useState(0);
  const [clientId, setClientId] = useState(initialClientId && usable.some((c) => c.id === initialClientId) ? initialClientId : (usable[0]?.id ?? ""));
  const [source, setSource] = useState<Source | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerIndex, setHeaderIndex] = useState(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [analysis, setAnalysis] = useState<ColumnAnalysis[]>([]);
  const [mapping, setMapping] = useState<ColumnTarget[]>([]);
  const [dateOrder, setDateOrder] = useState<DateOrder | null>(null);
  const [validation, setValidation] = useState<{ rows: ValidatedRow[]; summary: ValidationSummary } | null>(null);
  const [matches, setMatches] = useState<Matches | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [previousImport, setPreviousImport] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<"skip" | "fill_blanks">("skip");
  const [includeReview, setIncludeReview] = useState(true);
  const [skipSuspected, setSkipSuspected] = useState(false);
  const [ackEligibility, setAckEligibility] = useState(false);
  const [progress, setProgress] = useState<{ phase: "sending" | "saving"; done: number; total: number } | null>(null);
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

  const sheet = source?.sheets[sheetIndex] ?? null;
  const table = useMemo(() => (sheet ? cutTable(sheet, headerIndex) : null), [sheet, headerIndex]);
  const mappingProblems = useMemo(() => checkMapping(mapping), [mapping]);
  const dates = useMemo(() => (table && mapping.length ? analyseDateFormats(table.headers, table.rows, mapping) : null), [table, mapping]);
  const effectiveOrder: DateOrder | null = dates?.needsDecision ? dateOrder : (dateOrder ?? dates?.suggested ?? "dmy");

  function resetAfterFile() {
    setValidation(null);
    setMatches(null);
    setAnalysis([]);
    setMapping([]);
    setDateOrder(null);
  }

  async function onFile(file: File | undefined) {
    setFileError(null);
    setSource(null);
    resetAfterFile();
    if (!file) return;
    const isXlsx = /\.xlsx$/i.test(file.name);
    if (!isXlsx && !/\.csv$/i.test(file.name)) {
      return setFileError(/\.xls$/i.test(file.name) ? "Old .xls files can't be read. Open it in Excel and save as .xlsx or CSV." : "Choose a .csv or .xlsx file.");
    }
    if (file.size === 0) return setFileError("The file is empty.");
    if (file.size > MAX_FILE_BYTES) return setFileError(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB. Split it into smaller files.`);
    setParsing(true);
    try {
      const buf = await file.arrayBuffer();
      let sheets: SourceSheet[];
      if (isXlsx) {
        try {
          sheets = (await readXlsx(buf)).filter((s) => s.rows.length > 0);
        } catch (e) {
          return setFileError(e instanceof XlsxError ? e.message : "This Excel file couldn't be read. Try saving it again, or export it as CSV.");
        }
        if (!sheets.length) return setFileError("The workbook has no sheets with data.");
      } else {
        const res = await parseCsv(file);
        if (res.error) return setFileError(res.error);
        sheets = [{ name: "CSV", rows: res.rows, formulaCells: 0, truncated: false, hidden: false }];
      }
      const sha256 = await sha256Hex(buf);
      // Start with the first visible sheet that has the most rows.
      const visible = sheets.map((s, i) => ({ s, i })).filter((x) => !x.s.hidden);
      const best = (visible.length ? visible : sheets.map((s, i) => ({ s, i }))).reduce((a, b) => (nonBlank(b.s.rows) > nonBlank(a.s.rows) ? b : a));
      setSource({ fileName: file.name, fileSize: file.size, sha256, format: isXlsx ? "xlsx" : "csv", sheets });
      setSheetIndex(best.i);
      setHeaderIndex(findHeaderRow(best.s.rows));
      const prev = await previousImportOfFileAction(clientId, sha256);
      setPreviousImport(prev.ok ? prev.data.importedAt : null);
    } finally {
      setParsing(false);
    }
  }

  const tableProblem = useMemo(() => {
    if (!table) return null;
    if (table.headers.length > MAX_COLUMNS) return `This sheet has more than ${MAX_COLUMNS} columns.`;
    const n = nonBlank(table.rows);
    if (n === 0) return "There are no customer rows below the header row.";
    if (n > MAX_ROWS) return `This sheet has ${formatNumber(n)} customer rows. The limit is ${formatNumber(MAX_ROWS)} per import, so split the file.`;
    return null;
  }, [table]);

  function analyse() {
    if (!table) return;
    const a = analyseColumns(table.headers, table.rows);
    setAnalysis(a);
    setMapping(targetsFrom(a));
    setDateOrder(null);
    setValidation(null);
    setStep(2);
  }

  async function runValidation() {
    if (!table || !effectiveOrder) return;
    setChecking(true);
    setCheckError(null);
    // Yield so the spinner paints before validating thousands of rows.
    await new Promise((r) => setTimeout(r, 20));
    const v = validateRows(table.headers, table.rows, mapping, new Date(), { dateOrder: effectiveOrder, firstDataRow: table.headerIndex + 2 });
    setValidation(v);
    const recs = v.rows.filter((r) => r.record).map((r) => r.record!);
    const res = await matchContactsExtendedAction(clientId, {
      emails: recs.flatMap((r) => (r.email ? [r.email] : [])),
      phones: recs.flatMap((r) => (r.email ? [] : [r.phone, r.mobile].filter((x): x is string => Boolean(x)))),
      references: recs.flatMap((r) => (!r.email && r.customer_reference ? [r.customer_reference] : [])),
    });
    setChecking(false);
    if (!res.ok) {
      setCheckError(res.message);
      if (res.code === "unauthenticated") router.push("/sign-in?reason=expired");
      return;
    }
    setMatches({
      emails: new Set(res.data.emails),
      phones: new Set(res.data.phones),
      references: new Set(res.data.references),
      suppressed: new Map(res.data.suppressed.map((s) => [s.email, s.reason])),
    });
  }

  const importable = useMemo(
    () =>
      validation
        ? validation.rows.filter(
            (r) =>
              r.record &&
              (r.status === "valid" || (includeReview && r.status === "review")) &&
              !(skipSuspected && r.issues.some((i) => i.code === "suspected_duplicate")),
          )
        : [],
    [validation, includeReview, skipSuspected],
  );

  const counts = useMemo(() => {
    if (!validation || !matches) return null;
    const isExisting = (r: ValidatedRow) => {
      const c = r.record!;
      if (c.email) return matches.emails.has(c.email);
      return (!!c.phone && matches.phones.has(c.phone)) || (!!c.mobile && matches.phones.has(c.mobile)) || (!!c.customer_reference && matches.references.has(c.customer_reference));
    };
    const existing = importable.filter(isExisting).length;
    const keptSuppressed = importable.filter((r) => r.record!.email && matches.suppressed.has(r.record!.email)).length;
    const elig = { unknown: 0, pending_review: 0, consent_recorded: 0, ineligible: 0 };
    let phoneOnly = 0;
    for (const r of importable) {
      if (isExisting(r)) continue;
      if (!r.record!.email) phoneOnly++;
      const s = r.record!.eligibility_status;
      if (s === "unknown" || s === "pending_review" || s === "consent_recorded" || s === "ineligible") elig[s]++;
      else elig.pending_review++;
    }
    const optOuts = importable.filter((r) => r.record!.suppress_reason).length;
    const suspected = validation.rows.filter((r) => r.issues.some((i) => i.code === "suspected_duplicate")).length;
    return { existing, keptSuppressed, newOnes: importable.length - existing, elig, optOuts, phoneOnly, suspected };
  }, [importable, validation, matches]);

  async function runImport() {
    if (!source || !table || !validation || !client || !counts) return;
    cancelRef.current = false;
    const columnMapping = Object.fromEntries(table.headers.map((h, i) => [h.slice(0, 200), mapping[i]]));
    const mappingDetails = Object.fromEntries(
      table.headers.map((h, i) => [
        h.slice(0, 200),
        { target: mapping[i], confidence: analysis[i] && analysis[i].target === mapping[i] ? analysis[i].confidence : ("manual" as const) },
      ]),
    );
    const s = validation.summary;
    const health = {
      total: s.totalRows, valid: s.valid, review: s.review, duplicate: s.duplicate, rejected: s.rejected, blank_rows: s.blankRowsSkipped,
      missing_email: s.missingEmail, missing_phone: s.missingPhone, missing_name: s.missingName, phone_only: s.phoneOnly,
      invalid_email: s.invalidEmail, invalid_phone: s.invalidPhone, with_purchase_history: s.withPurchaseHistory,
      suspected_duplicates: s.suspectedDuplicates, duplicate_references: s.duplicateReferences, conflicting_duplicates: s.conflictingDuplicates,
      formula_values: s.formulaValues, formula_cells: table.sheet.formulaCells, opt_outs: s.optOuts, existing_matches: counts.existing,
      with_mobile: s.withMobile, mobile_only: s.mobileOnly, invalid_mobile: s.invalidMobile, sms_opt_outs: s.smsOptOuts,
    };
    const issues = validation.rows.flatMap((r) => r.issues).slice(0, 2000).map((i) => ({ row: i.row, field: i.field, code: i.code }));
    const start = await startImportAction({
      clientId,
      fileName: source.fileName.slice(0, 255),
      fileSize: source.fileSize,
      sha256: source.sha256,
      columnMapping,
      existingStrategy: strategy,
      includeReviewRows: includeReview,
      counts: { total: s.totalRows, valid: s.valid, review: s.review, rejected: s.rejected, duplicate: s.duplicate },
      issues,
      sourceFormat: source.format,
      sourceSheet: source.format === "xlsx" ? table.sheet.name.slice(0, 100) : undefined,
      dateFormat: effectiveOrder ?? undefined,
      mappingDetails,
      health,
      skipSuspectedDuplicates: skipSuspected,
    });
    if (!start.ok) {
      toast({ tone: "error", title: "Import not started", description: start.message });
      return;
    }
    const importId = start.data.importId;
    const records = importable.map((r) => r.record!);
    setProgress({ phase: "sending", done: 0, total: records.length });
    setStep(6);

    // 1. Send every row to the server's holding area. Nothing reaches the contact list yet.
    let stopped: Results["status"] | null = null;
    let error: string | undefined;
    for (let i = 0; i < records.length; i += IMPORT_BATCH_SIZE) {
      if (cancelRef.current) {
        stopped = "cancelled";
        break;
      }
      const res = await stageRowsAction(importId, records.slice(i, i + IMPORT_BATCH_SIZE));
      if (!res.ok) {
        stopped = "failed";
        error = res.message;
        break;
      }
      setProgress({ phase: "sending", done: Math.min(records.length, i + IMPORT_BATCH_SIZE), total: records.length });
    }
    if (stopped) {
      // Discards the held rows: the contact list is untouched.
      await finishImportAction(importId, stopped);
      setProgress(null);
      setResults({ importId, created: 0, updated: 0, skipped: 0, suppressionsAdded: 0, status: stopped, error });
      return;
    }

    // 2. Save everything in one database transaction: all rows or none.
    setProgress({ phase: "saving", done: records.length, total: records.length });
    const commit = await commitImportAction(importId, records.length);
    if (!commit.ok) {
      await finishImportAction(importId, "failed");
      setProgress(null);
      setResults({ importId, created: 0, updated: 0, skipped: 0, suppressionsAdded: 0, status: "failed", error: commit.message });
      return;
    }
    setProgress(null);
    setResults({
      importId,
      created: commit.data.created,
      updated: commit.data.updated,
      skipped: commit.data.skipped_existing,
      suppressionsAdded: commit.data.suppressions_added,
      status: "completed",
    });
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
    (step === 0 && source && clientId) ||
    (step === 3 && validation && matches) ||
    (step === 4 && importable.length > 0 && ackEligibility);

  return (
    <div className="space-y-5">
      <Stepper step={step} />
      <Card className="p-5 sm:p-6">
        <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-navy outline-none">
          <span className="sr-only">Step {step + 1} of {STEPS.length}: </span>
          {STEPS[step]}
        </h2>

        {/* ---------------------------------------------------------- 1. upload */}
        {step === 0 && (
          <div className="mt-5 space-y-6">
            <div className="max-w-md">
              <label htmlFor={`${id}-client`} className="text-sm font-semibold text-navy">Client business</label>
              <Select id={`${id}-client`} className="mt-1.5" value={clientId} onChange={(e) => { setClientId(e.target.value); setSource(null); resetAfterFile(); }}>
                {usable.map((c) => <option key={c.id} value={c.id}>{c.businessName}</option>)}
              </Select>
              <p className="mt-1.5 text-xs text-muted">Contacts are stored only under this client and are only matched against this client&apos;s existing records.</p>
            </div>
            <div>
              <label
                htmlFor={`${id}-file`}
                className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line-strong bg-canvas px-4 py-8 text-center transition-colors hover:border-brand hover:bg-brand-50 focus-within:border-brand"
              >
                {parsing ? <Loader2 className="size-7 animate-spin text-brand" aria-hidden /> : <Upload className="size-7 text-brand" aria-hidden />}
                <span className="font-semibold text-navy">{parsing ? "Reading file…" : source ? "Choose a different file" : "Choose a CSV or Excel file"}</span>
                <span className="text-xs text-muted">.csv or .xlsx, up to {MAX_FILE_BYTES / 1024 / 1024} MB and {formatNumber(MAX_ROWS)} customers. Nothing is saved until you confirm.</span>
                <input
                  id={`${id}-file`}
                  type="file"
                  accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="sr-only"
                  onChange={(e) => onFile(e.target.files?.[0])}
                  disabled={parsing}
                />
              </label>
              {fileError && <Alert tone="error">{fileError}</Alert>}
              {source && (
                <div className="mt-4 flex items-start gap-3 rounded-xl border border-line bg-surface p-4">
                  <FileSpreadsheet className="mt-0.5 size-5 shrink-0 text-teal-700" aria-hidden />
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-semibold text-navy">{source.fileName}</p>
                    <p className="text-muted">
                      {source.format === "xlsx" ? `Excel workbook · ${source.sheets.length} sheet${source.sheets.length === 1 ? "" : "s"}` : "CSV"} ·{" "}
                      {(source.fileSize / 1024).toFixed(0)} KB
                    </p>
                  </div>
                </div>
              )}
              {previousImport && (
                <Alert tone="warning">
                  This exact file was already imported for this client on {new Date(previousImport).toLocaleDateString("en-GB")}. Importing again won&apos;t duplicate contacts.
                </Alert>
              )}
            </div>
            <p className="flex items-start gap-2 text-xs text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              The file is read in your browser. Formulas are never run, and the file itself is not stored or sent to any AI service. Only the mapped
              customer fields are sent to the secure database, and only when you confirm.
            </p>
          </div>
        )}

        {/* --------------------------------------------------------- 2. analyse */}
        {step === 1 && source && table && sheet && (
          <div className="mt-4 space-y-5">
            {source.sheets.length > 1 && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-semibold text-navy">Which sheet holds the customers?</legend>
                <p className="text-xs text-muted">This workbook has {source.sheets.length} sheets. Only one sheet is imported at a time.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {source.sheets.map((s, i) => (
                    <label key={`${s.name}-${i}`} className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm", i === sheetIndex ? "border-brand bg-brand-50" : "border-line")}>
                      <input
                        type="radio"
                        name={`${id}-sheet`}
                        className="mt-0.5 size-5 accent-brand"
                        checked={i === sheetIndex}
                        onChange={() => { setSheetIndex(i); setHeaderIndex(findHeaderRow(s.rows)); }}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-navy">{s.name}</span>
                        <span className="block text-xs text-muted">
                          {formatNumber(nonBlank(s.rows))} rows with data{s.hidden ? " · hidden sheet" : ""}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="max-w-xl">
              <label htmlFor={`${id}-header`} className="text-sm font-semibold text-navy">Which row has the column headings?</label>
              <Select id={`${id}-header`} className="mt-1.5" value={headerIndex} onChange={(e) => setHeaderIndex(Number(e.target.value))}>
                {sheet.rows.slice(0, 21).map((r, i) => (
                  <option key={i} value={i}>
                    Row {i + 1}: {r.filter((v) => v && v.trim()).slice(0, 4).join(" · ").slice(0, 70) || "(blank)"}
                  </option>
                ))}
              </Select>
              {headerIndex > 0 && <p className="mt-1.5 text-xs text-muted">Rows above this (such as titles or notes) are ignored.</p>}
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label="Customer rows" value={nonBlank(table.rows)} tone="blue" />
              <Tile label="Columns" value={table.headers.length} tone="slate" />
              <Tile label="Blank rows" value={table.rows.length - nonBlank(table.rows)} tone="slate" />
              {source.format === "xlsx" && <Tile label="Formula cells (values used)" value={sheet.formulaCells} tone="amber" />}
            </div>
            {sheet.truncated && <Alert tone="warning">This sheet is larger than the reader&apos;s limits; rows or columns beyond them were not read.</Alert>}
            {tableProblem && <Alert tone="error">{tableProblem}</Alert>}

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-navy">First rows, as written in the file</h3>
              <div className="grid gap-3 md:grid-cols-2">
                {table.rows.filter((r) => r.some((v) => v && v.trim())).slice(0, 2).map((r, n) => (
                  <RawRowCard key={n} headers={table.headers} row={r} />
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- 3. map */}
        {step === 2 && table && (
          <div className="mt-4 space-y-5">
            <div className="flex items-start gap-2.5 rounded-xl border border-line bg-canvas p-3.5 text-sm text-ink">
              <Sparkles className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
              <p>
                Suggestions come from <strong>pattern-matching rules</strong> that look at each heading and the values beneath it. They are not
                produced by AI and nothing leaves your browser. Please check each one, especially any marked low confidence or ambiguous.
              </p>
            </div>
            {mappingProblems.map((p) => <Alert key={p.code + p.message} tone="error">{p.message}</Alert>)}
            <ul className="space-y-3">
              {table.headers.map((h, i) => (
                <MappingRow
                  key={h}
                  id={`${id}-map-${i}`}
                  header={h}
                  analysis={analysis[i]}
                  value={mapping[i]}
                  onChange={(t) => setMapping((m) => m.map((x, j) => (j === i ? t : x)))}
                />
              ))}
            </ul>
            {mappingProblems.length === 0 && <MappedPreview table={table} mapping={mapping} order={effectiveOrder ?? "dmy"} />}
          </div>
        )}

        {/* -------------------------------------------------------- 4. validate */}
        {step === 3 && table && dates && (
          <div className="mt-4 space-y-5">
            {dates.needsDecision && (
              <fieldset className="space-y-2 rounded-2xl border border-[#f1d9a6] bg-[#fff8ea] p-4">
                <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-[#6b3d00]">
                  <CalendarDays className="size-4" aria-hidden /> How are dates written in this file?
                </legend>
                <p className="text-sm text-[#6b3d00]">
                  {dates.conflicting
                    ? `Some dates only make sense day-first and others only month-first (${formatNumber(dates.dmyOnly)} vs ${formatNumber(dates.mdyOnly)}). Choose one; dates that don't fit it are left blank and flagged.`
                    : `${formatNumber(dates.ambiguous)} dates could be read either way, for example ${dates.examples.join(", ")}.`}
                  {dates.suggested ? "" : " The file doesn't show which is right, so please choose."}
                </p>
                <Radio name={`${id}-dates`} checked={dateOrder === "dmy"} onChange={() => { setDateOrder("dmy"); setValidation(null); }} label="Day first (UK): 03/04/2025 is 3 April 2025" hint={dates.dmyOnly ? `${formatNumber(dates.dmyOnly)} dates in the file only work this way.` : "The usual UK format."} />
                <Radio name={`${id}-dates`} checked={dateOrder === "mdy"} onChange={() => { setDateOrder("mdy"); setValidation(null); }} label="Month first (US): 03/04/2025 is 4 March 2025" hint={dates.mdyOnly ? `${formatNumber(dates.mdyOnly)} dates in the file only work this way.` : "Common in files exported from US software."} />
              </fieldset>
            )}
            {!dates.needsDecision && dates.columns.length > 0 && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <CalendarDays className="size-4" aria-hidden />
                Dates will be read {effectiveOrder === "mdy" ? "month first (US)" : "day first (UK)"}{dates.suggested ? ", as the file's own dates show" : ""}.
              </p>
            )}

            {!validation && (
              <Button onClick={runValidation} disabled={!effectiveOrder} loading={checking}>
                {checking ? "Checking records…" : `Check ${formatNumber(nonBlank(table.rows))} records`}
              </Button>
            )}

            {validation && matches && (
              <>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Tile label="Ready to import" value={validation.summary.valid} tone="teal" />
                  <Tile label="Need review" value={validation.summary.review} tone="amber" />
                  <Tile label="Repeated in file" value={validation.summary.duplicate} tone="slate" />
                  <Tile label="Can't be imported" value={validation.summary.rejected} tone="rose" />
                </div>
                {validation.summary.blankRowsSkipped > 0 && <p className="text-xs text-muted">{formatNumber(validation.summary.blankRowsSkipped)} empty rows were ignored.</p>}
                <IssueList rows={validation.rows} />
              </>
            )}
          </div>
        )}

        {/* ---------------------------------------------------------- 5. review */}
        {step === 4 && validation && counts && (
          <div className="mt-4 space-y-5">
            <HealthReport summary={validation.summary} counts={counts} />

            <fieldset className="space-y-2 rounded-2xl border border-line p-4">
              <legend className="px-1 text-sm font-semibold text-navy">Customers already stored for this client ({formatNumber(counts.existing)})</legend>
              <Radio name={`${id}-strategy`} checked={strategy === "skip"} onChange={() => setStrategy("skip")} label="Leave them as they are (recommended)" hint="Existing records are not changed." />
              <Radio name={`${id}-strategy`} checked={strategy === "fill_blanks"} onChange={() => setStrategy("fill_blanks")} label="Fill in blank details only" hint="Adds missing names, phone, service or purchase date. Never overwrites a value, and never changes eligibility or suppressions." />
            </fieldset>
            <Check checked={includeReview} onChange={setIncludeReview} title="Import rows that need review">
              Problem values (such as unreadable dates) are left blank and the contact is set to pending review. Rows that can&apos;t be imported and
              repeated rows are never imported.
            </Check>
            {counts.suspected > 0 && (
              <Check checked={skipSuspected} onChange={setSkipSuspected} title={`Leave out ${formatNumber(counts.suspected)} possible duplicates`}>
                These rows share a name and phone or reference with an earlier row but have a different email. They are never merged automatically:
                either import them as separate contacts, or leave them out and check them by hand.
              </Check>
            )}

            <div className="rounded-2xl border border-[#c4dcf7] bg-brand-50 p-4 text-sm leading-relaxed text-brand-700">
              <p className="font-semibold">No contact will be made eligible for email marketing by this import.</p>
              <p className="mt-1">
                Consent or soft opt-in noted in the file is recorded as evidence to review, not as permission. Use Marketing eligibility
                afterwards to decide who may be emailed. Imported contacts are not sent to Brevo or any other service.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label="New: no evidence" value={counts.elig.unknown} tone="slate" />
              <Tile label="New: pending review" value={counts.elig.pending_review} tone="amber" />
              <Tile label="New: consent noted" value={counts.elig.consent_recorded} tone="sky" />
              <Tile label="Opted out → suppressed" value={counts.optOuts} tone="rose" />
            </div>
            <Check checked={ackEligibility} onChange={setAckEligibility} title="I understand">
              These contacts are not eligible for marketing until their evidence has been reviewed and verified by the owner.
            </Check>
            {importable.length === 0 && <Alert tone="error">There are no rows that can be imported with these options.</Alert>}
          </div>
        )}

        {/* --------------------------------------------------------- 6. confirm */}
        {step === 5 && source && table && counts && client && validation && (
          <div className="mt-4 space-y-4 text-sm">
            <dl className="grid gap-x-6 gap-y-3 rounded-2xl border border-line p-4 sm:grid-cols-2">
              <Row label="Client" value={client.businessName} />
              <Row label="File" value={source.format === "xlsx" ? `${source.fileName} · ${table.sheet.name}` : source.fileName} />
              <Row label="Rows to import" value={formatNumber(importable.length)} />
              <Row label="New contacts" value={`${formatNumber(counts.newOnes)}${counts.phoneOnly ? ` (${formatNumber(counts.phoneOnly)} telephone only)` : ""}`} />
              <Row label="Already stored" value={`${formatNumber(counts.existing)} · ${strategy === "skip" ? "left unchanged" : "blank details filled"}`} />
              <Row label="Opt-outs to suppress" value={formatNumber(counts.optOuts)} />
              <Row label="Dates read as" value={effectiveOrder === "mdy" ? "Month first (US)" : "Day first (UK)"} />
              <Row
                label="Not imported"
                value={`${formatNumber(validation.summary.rejected)} unusable, ${formatNumber(validation.summary.duplicate)} repeated${includeReview ? "" : `, ${formatNumber(validation.summary.review)} needing review`}${skipSuspected ? `, ${formatNumber(counts.suspected)} possible duplicates` : ""}`}
              />
            </dl>
            <div className="space-y-2">
              <h3 className="font-semibold text-navy">What will be stored (first rows)</h3>
              <div className="grid gap-3 md:grid-cols-2">
                {importable.slice(0, 2).map((r) => (
                  <BeforeAfterCard key={r.rowNumber} headers={table.headers} mapping={mapping} raw={table.rows[r.rowNumber - table.headerIndex - 2] ?? []} row={r} />
                ))}
              </div>
            </div>
            <p className="flex items-start gap-2 text-muted">
              <ShieldOff className="mt-0.5 size-4 shrink-0" aria-hidden />
              All rows are saved together in one step. If anything goes wrong, nothing is saved and your contact list stays exactly as it is.
            </p>
          </div>
        )}

        {/* --------------------------------------------------------- 7. results */}
        {step === 6 && (
          <div className="mt-4 space-y-5" aria-live="polite">
            {progress && (
              <div className="space-y-3">
                <p className="flex items-center gap-2 text-sm font-semibold text-navy">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {progress.phase === "sending"
                    ? `Sending ${formatNumber(progress.done)} of ${formatNumber(progress.total)} rows…`
                    : `Saving ${formatNumber(progress.total)} rows in one step…`}
                </p>
                <div className="h-3 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Import progress">
                  <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
                </div>
                {progress.phase === "sending" && (
                  <Button variant="secondary" onClick={() => (cancelRef.current = true)} icon={<X className="size-4" aria-hidden />}>Stop (nothing will be saved)</Button>
                )}
              </div>
            )}
            {results && (
              <>
                {results.status === "completed" && <Alert tone="success">Import complete.</Alert>}
                {results.status === "cancelled" && <Alert tone="warning">Import stopped. Nothing was saved and your contact list is unchanged.</Alert>}
                {results.status === "failed" && <Alert tone="error">{results.error} Your contact list is unchanged; you can safely try again.</Alert>}
                {results.status === "completed" && (
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <Tile label="Contacts added" value={results.created} tone="teal" />
                    <Tile label="Existing (unchanged)" value={results.skipped} tone="slate" />
                    <Tile label="Existing (blanks filled)" value={results.updated} tone="blue" />
                    <Tile label="Suppressions added" value={results.suppressionsAdded} tone="violet" />
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <ButtonLink href={`/customer-databases/imports/${results.importId}`} variant="secondary">View import summary</ButtonLink>
                  {results.status === "completed" && <ButtonLink href={`/customer-databases/review?client=${clientId}`} variant="secondary">Marketing eligibility</ButtonLink>}
                  <ButtonLink href={`/customer-databases?client=${clientId}`}>Go to contacts</ButtonLink>
                </div>
              </>
            )}
          </div>
        )}

        {checkError && <Alert tone="error">{checkError}</Alert>}

        {/* ------------------------------------------------------- navigation */}
        {step < 6 && (
          <div className="mt-6 flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-between">
            <div className="flex gap-2">
              <ButtonLink href={`/customer-databases?client=${clientId}`} variant="ghost">Cancel</ButtonLink>
              {step > 0 && <Button variant="secondary" onClick={() => setStep(step - 1)} icon={<ArrowLeft className="size-4" aria-hidden />}>Back</Button>}
            </div>
            {step === 1 ? (
              <Button onClick={analyse} disabled={!!tableProblem}>
                Analyse columns <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : step === 2 ? (
              <Button onClick={() => { setValidation(null); setMatches(null); setStep(3); }} disabled={mappingProblems.length > 0}>
                Continue <ArrowRight className="size-4" aria-hidden />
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

/* ----------------------------------------------------------------- pieces */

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
      <dd className="break-words font-semibold text-navy">{value}</dd>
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

function Check({ checked, onChange, title, children }: { checked: boolean; onChange: (v: boolean) => void; title: string; children: ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-line p-4 text-sm">
      <input type="checkbox" className="mt-0.5 size-5 accent-brand" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-semibold text-navy">{title}</span>
        <span className="block text-muted">{children}</span>
      </span>
    </label>
  );
}

/** One file row as a list of heading → value (no horizontal scrolling on phones). */
function RawRowCard({ headers, row }: { headers: string[]; row: string[] }) {
  const cells = headers.map((h, i) => [h, row[i] ?? ""] as const).filter(([, v]) => v.trim());
  return (
    <dl className="space-y-1.5 rounded-2xl border border-line bg-surface p-3.5 text-sm">
      {cells.slice(0, 8).map(([h, v]) => (
        <div key={h} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
          <dt className="truncate text-muted">{h}</dt>
          <dd className="truncate text-ink">{v}</dd>
        </div>
      ))}
      {cells.length > 8 && <p className="text-xs text-muted">+{cells.length - 8} more columns</p>}
    </dl>
  );
}

const CONFIDENCE_STYLES = {
  high: "bg-teal-50 text-teal-700",
  medium: "bg-brand-50 text-brand-700",
  low: "bg-[#fff8ea] text-[#6b3d00]",
} as const;

const NAME_TARGETS = new Set<ColumnTarget>(["full_name", "first_name", "last_name", "__additional", "__ignore"]);

function targetLabel(t: ColumnTarget): string {
  if (t === "__ignore") return "Exclude";
  if (t === "__additional") return "Additional information";
  return FIELD_BY_KEY[t].label;
}

function MappingRow({
  id, header, analysis, value, onChange,
}: { id: string; header: string; analysis?: ColumnAnalysis; value: ColumnTarget; onChange: (t: ColumnTarget) => void }) {
  const changed = analysis && analysis.target !== value;
  const flagged = analysis && !changed && (analysis.ambiguous || analysis.confidence === "low") && value !== "__ignore";
  return (
    <li className={cn("rounded-2xl border p-3.5", flagged ? "border-[#f1d9a6]" : "border-line")}>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-start sm:gap-4">
        <div className="min-w-0">
          <label htmlFor={id} className="block truncate text-sm font-semibold text-navy">{header}</label>
          <p className="truncate text-xs text-muted">
            {analysis?.samples.length ? `e.g. ${analysis.samples.slice(0, 2).join(" · ")}` : "(empty column)"}
          </p>
          {analysis && (
            <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
              {/* Capitalised two-word values (e.g. "Bathroom repair") look like names; don't contradict a non-name mapping. */}
              {!((analysis.kind === "full_name" || analysis.kind === "name") && !NAME_TARGETS.has(value)) && (
                <span className="rounded-full bg-canvas px-2 py-0.5 text-navy">{KIND_LABELS[analysis.kind]}</span>
              )}
              {analysis.kind !== "empty" && <span className="rounded-full bg-canvas px-2 py-0.5 text-navy">{Math.round(analysis.filled * 100)}% filled</span>}
              {changed ? (
                <span className="rounded-full bg-canvas px-2 py-0.5 font-semibold text-navy">Your choice</span>
              ) : (
                <span className={cn("rounded-full px-2 py-0.5 font-semibold", CONFIDENCE_STYLES[analysis.confidence])}>{analysis.confidence} confidence</span>
              )}
              {analysis.ambiguous && !changed && <span className="rounded-full bg-[#fff8ea] px-2 py-0.5 font-semibold text-[#6b3d00]">Ambiguous</span>}
            </div>
          )}
        </div>
        <Select id={id} value={value} onChange={(e) => onChange(e.target.value as ColumnTarget)}>
          <option value="__ignore">Exclude this column</option>
          <option value="__additional">Keep as additional information</option>
          {CONTACT_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
        </Select>
      </div>
      {analysis && (analysis.notes.length > 0 || analysis.alternatives.length > 0) && (
        <details className="mt-2 text-xs text-muted">
          <summary className="min-h-8 cursor-pointer py-1 font-medium text-brand-700">Why this suggestion?</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {analysis.notes.map((n) => <li key={n}>{n}</li>)}
            {analysis.alternatives.length > 0 && <li>Could also be: {analysis.alternatives.map(targetLabel).join(", ")}</li>}
          </ul>
        </details>
      )}
    </li>
  );
}

/** Shown for every row (as before), with the SMS mobile beside the telephone. */
const PREVIEW_KEYS = ["email", "phone", "mobile", "first_name", "last_name", "customer_reference", "previous_service", "last_purchase_date", "eligibility_status"] as const;
const PREVIEW_LABELS: Record<(typeof PREVIEW_KEYS)[number], string> = {
  email: "Email", phone: "Telephone", mobile: "Mobile (SMS)", first_name: "First name", last_name: "Last name", customer_reference: "Reference",
  previous_service: "Previous service", last_purchase_date: "Last purchase", eligibility_status: "Eligibility on import",
};
/** Shown when a column is mapped to them, so correctly mapped values never look blank. */
const MAPPED_PREVIEW: { key: keyof NonNullable<ValidatedRow["record"]>; label: string; from: ColumnTarget[]; format?: (v: unknown) => string }[] = [
  { key: "last_completed_service", label: "Last completed service", from: ["last_completed_service"] },
  { key: "last_service_date", label: "Last service date", from: ["last_service_date"] },
  { key: "next_service_due", label: "Next service due", from: ["next_service_due"] },
  { key: "postcode", label: "Postcode", from: ["postcode"] },
  { key: "historical_value_pence", label: "Customer value", from: ["customer_value"], format: (v) => (typeof v === "number" ? formatPence(v) : "") },
  { key: "quote_refs", label: "Quotation references", from: ["quote_reference"], format: (v) => (Array.isArray(v) ? v.join(", ") : "") },
  { key: "sms_eligibility_status", label: "SMS eligibility on import", from: ["mobile", "phone", "sms_marketing_consent"] },
];

function StoredFields({ row, mapping }: { row: ValidatedRow; mapping: ColumnTarget[] }) {
  if (!row.record) return <p className="text-sm text-[#a3261d]">This row can&apos;t be imported: {row.issues.map((i) => ISSUE_LABELS[i.code]).join("; ")}</p>;
  const record = row.record;
  const extra = Object.keys(record.additional_fields);
  const lines: { key: string; label: string; value: string }[] = [
    ...PREVIEW_KEYS.map((k) => ({ key: k, label: PREVIEW_LABELS[k], value: String(record[k] ?? "").replaceAll("_", " ") })),
    ...MAPPED_PREVIEW.filter((f) => f.from.some((t) => mapping.includes(t))).map((f) => ({
      key: f.key, label: f.label, value: f.format ? f.format(record[f.key]) : String(record[f.key] ?? "").replaceAll("_", " "),
    })),
  ];
  return (
    <dl className="space-y-1.5 text-sm">
      {lines.map((l) => (
        <div key={l.key} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
          <dt className="text-muted">{l.label}</dt>
          <dd className="truncate text-ink">{l.value || <span className="text-muted">blank</span>}</dd>
        </div>
      ))}
      {extra.length > 0 && <p className="text-xs text-muted">Also kept: {extra.slice(0, 5).join(", ")}{extra.length > 5 ? "…" : ""}</p>}
    </dl>
  );
}

function MappedPreview({ table, mapping, order }: { table: Table; mapping: ColumnTarget[]; order: DateOrder }) {
  const sample = useMemo(() => {
    const rows = table.rows.filter((r) => r.some((v) => v && v.trim())).slice(0, 2);
    return validateRows(table.headers, rows, mapping, new Date(), { dateOrder: order, firstDataRow: table.headerIndex + 2 }).rows;
  }, [table, mapping, order]);
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-navy">How the first rows will be stored</h3>
      <div className="grid gap-3 md:grid-cols-2">
        {sample.map((r) => (
          <div key={r.rowNumber} className="rounded-2xl border border-line bg-surface p-3.5">
            <StoredFields row={r} mapping={mapping} />
          </div>
        ))}
      </div>
    </div>
  );
}

function BeforeAfterCard({ headers, mapping, raw, row }: { headers: string[]; mapping: ColumnTarget[]; raw: string[]; row: ValidatedRow }) {
  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface p-3.5">
      <p className="text-xs font-semibold text-muted">Row {row.rowNumber} in the file</p>
      <details>
        <summary className="min-h-8 cursor-pointer py-1 text-xs font-medium text-brand-700">Show the original values</summary>
        <RawRowCard headers={headers.filter((_, i) => mapping[i] !== "__ignore")} row={raw.filter((_, i) => mapping[i] !== "__ignore")} />
      </details>
      <StoredFields row={row} mapping={mapping} />
    </div>
  );
}

function HealthReport({
  summary, counts,
}: { summary: ValidationSummary; counts: { existing: number; newOnes: number; keptSuppressed: number; phoneOnly: number } }) {
  const lines: { label: string; value: number; icon: typeof Info; warn?: boolean }[] = [
    { label: "Rows checked", value: summary.totalRows, icon: FileSpreadsheet },
    { label: "New customers", value: counts.newOnes, icon: CheckCircle2 },
    { label: "Already stored for this client", value: counts.existing, icon: Copy },
    { label: "Already suppressed (stay suppressed)", value: counts.keptSuppressed, icon: ShieldOff },
    { label: "No email address (telephone only)", value: summary.phoneOnly, icon: UserX, warn: true },
    { label: "No email address (mobile only)", value: summary.mobileOnly, icon: UserX, warn: true },
    { label: "No telephone or mobile number", value: summary.missingPhone, icon: Info },
    { label: "Customers with a mobile number", value: summary.withMobile, icon: Info },
    { label: "Unrecognised mobile numbers", value: summary.invalidMobile, icon: CircleAlert, warn: true },
    { label: "SMS opt-outs (suppressed for SMS)", value: summary.smsOptOuts, icon: ShieldOff },
    { label: "No customer name", value: summary.missingName, icon: UserX, warn: true },
    { label: "Invalid email addresses", value: summary.invalidEmail, icon: CircleAlert, warn: true },
    { label: "Unrecognised phone numbers", value: summary.invalidPhone, icon: CircleAlert, warn: true },
    { label: "Customers with a purchase recorded", value: summary.withPurchaseHistory, icon: BadgeCheck },
    { label: "Repeated customers in the file", value: summary.duplicate, icon: Copy },
    { label: "Repeats with conflicting details", value: summary.conflictingDuplicates, icon: AlertTriangle, warn: true },
    { label: "Possible duplicates (not merged)", value: summary.suspectedDuplicates, icon: AlertTriangle, warn: true },
    { label: "References shared by different customers", value: summary.duplicateReferences, icon: AlertTriangle, warn: true },
    { label: "Formula text left blank", value: summary.formulaValues, icon: EyeOff, warn: true },
    { label: "Opt-outs", value: summary.optOuts, icon: ShieldOff },
  ];
  return (
    <section aria-labelledby="health-title" className="rounded-2xl border border-line p-4">
      <h3 id="health-title" className="text-sm font-semibold text-navy">Database health report</h3>
      <p className="mt-0.5 text-xs text-muted">Actual counts from this file. Nothing has been saved yet.</p>
      <ul className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {lines.map((l) => (
          <li key={l.label} className="flex items-center justify-between gap-3 border-b border-line/60 py-1.5">
            <span className={cn("flex min-w-0 items-center gap-2", l.warn && l.value > 0 ? "text-[#8a4b00]" : "text-ink")}>
              <l.icon className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{l.label}</span>
            </span>
            <span className="font-semibold text-navy tabular">{formatNumber(l.value)}</span>
          </li>
        ))}
      </ul>
      {summary.segments.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="min-h-8 cursor-pointer py-1 font-medium text-brand-700">Customers by previous service</summary>
          <ul className="mt-1 space-y-1">
            {summary.segments.slice(0, 12).map((s) => (
              <li key={s.label} className="flex justify-between gap-3"><span className="truncate">{s.label}</span><span className="tabular">{formatNumber(s.count)}</span></li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const ISSUE_GROUPS: { title: string; icon: typeof CircleAlert; codes: IssueCode[]; tone: string }[] = [
  { title: "Can't be imported", icon: CircleAlert, codes: ["missing_email", "missing_contact_details"], tone: "text-[#a3261d]" },
  { title: "Repeated in the file", icon: Copy, codes: ["duplicate_in_file", "duplicate_conflict"], tone: "text-navy" },
  { title: "Possible duplicates and shared references", icon: AlertTriangle, codes: ["suspected_duplicate", "duplicate_reference"], tone: "text-[#8a4b00]" },
  { title: "Missing or unusable contact details", icon: UserX, codes: ["invalid_email", "phone_only", "invalid_phone", "missing_name"], tone: "text-[#8a4b00]" },
  { title: "Values needing review", icon: AlertTriangle, codes: ["invalid_date", "future_date", "value_too_long", "formula_text", "additional_fields_limit"], tone: "text-[#8a4b00]" },
  { title: "Eligibility evidence needing review", icon: BadgeCheck, codes: ["unrecognised_consent", "consent_without_evidence", "soft_opt_in_needs_review"], tone: "text-[#8a4b00]" },
  { title: "Opt-outs (will be suppressed)", icon: ShieldOff, codes: ["opt_out_recorded", "opt_out_without_email"], tone: "text-[#5b3cc4]" },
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
            <span className={cn("flex items-center gap-2 font-semibold", g.tone)}><g.icon className="size-4 shrink-0" aria-hidden />{g.title}</span>
            <span className="rounded-full bg-canvas px-2 py-0.5 text-xs font-semibold text-navy tabular">{formatNumber(g.issues.length)}</span>
          </summary>
          <ul className="max-h-64 divide-y divide-line overflow-y-auto border-t border-line text-sm">
            {g.issues.slice(0, 200).map((i, n) => (
              <li key={n} className="flex gap-3 px-4 py-2">
                <span className="w-16 shrink-0 text-muted tabular">Row {i.row}</span>
                <span className="min-w-0 text-ink">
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
