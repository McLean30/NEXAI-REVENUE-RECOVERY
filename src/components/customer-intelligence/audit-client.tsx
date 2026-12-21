"use client";

import Papa from "papaparse";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { FileDown, FileUp, Presentation, Save, Trash2, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import {
  addProspectRowsAction, analyseProspectAction, convertProspectAuditAction, createProspectAuditAction, deleteProspectAuditAction, deleteScenarioAction,
  generateAuditReportAction, saveScenarioAction, setProspectAggregateAction,
} from "@/lib/actions/customer-intelligence";
import { ILLUSTRATIVE_PRESETS, SCENARIO_FIELD_LABELS, calcScenario, type ScenarioInputs } from "@/lib/customer-intelligence/scenario";
import {
  AGGREGATE_FIELDS, PROSPECT_FIELDS, PROSPECT_FIELD_LABELS, PROSPECT_ISSUE_LABELS, prepareProspectRows, suggestProspectMapping, toProspectPayload, type ProspectField, type ProspectIssue,
} from "@/lib/customer-intelligence/prospect-import";
import { formatMoney } from "@/lib/revenue/money";
import { useAction } from "@/components/revenue-intelligence/use-action";
import type { ScenarioRow } from "@/lib/data/customer-intelligence";

// ------------------------------------------------------------- calculator
type Kind = "conservative" | "moderate" | "optimistic";
const KINDS: Kind[] = ["conservative", "moderate", "optimistic"];
const KIND_LABEL: Record<Kind, string> = { conservative: "Conservative", moderate: "Moderate", optimistic: "Optimistic" };

interface Form { db: string; elig: string; resp: string; qual: string; conv: string; avg: string; refund: string; comm: string; running: string; campaign: string; include: boolean }

const pctStr = (bps: number | null | undefined) => (bps === null || bps === undefined ? "" : String(bps / 100));
const poundStr = (p: number | null | undefined) => (p === null || p === undefined ? "" : String(p / 100));
const toBps = (s: string) => (s.trim() === "" ? null : Math.round(Number(s) * 100));
const toPence = (s: string) => (s.trim() === "" ? null : Math.round(Number(s.replace(/[£,]/g, "")) * 100));
const toInt = (s: string) => (s.trim() === "" ? null : Number(s.replace(/,/g, "")));

function formFrom(i: ScenarioInputs, include: boolean): Form {
  return {
    db: i.database_size?.toString() ?? "", elig: i.eligible_audience?.toString() ?? "", resp: pctStr(i.response_rate_bps), qual: pctStr(i.qualification_rate_bps),
    conv: pctStr(i.conversion_rate_bps), avg: poundStr(i.average_job_value_pence), refund: pctStr(i.refund_rate_bps), comm: pctStr(i.commission_bps),
    running: poundStr(i.running_costs_pence), campaign: poundStr(i.campaign_costs_pence), include,
  };
}

function inputsFrom(f: Form): ScenarioInputs {
  return {
    database_size: toInt(f.db), eligible_audience: toInt(f.elig), response_rate_bps: toBps(f.resp), qualification_rate_bps: toBps(f.qual), conversion_rate_bps: toBps(f.conv),
    average_job_value_pence: toPence(f.avg), refund_rate_bps: toBps(f.refund), commission_bps: toBps(f.comm), running_costs_pence: toPence(f.running), campaign_costs_pence: toPence(f.campaign),
  };
}

const ROWS: { key: string; label: string; money?: boolean }[] = [
  { key: "eligible_audience", label: "Eligible people" }, { key: "responses", label: "Responses" }, { key: "qualified_leads", label: "Qualified leads" },
  { key: "paying_jobs", label: "Paying jobs" }, { key: "gross_revenue_pence", label: "Gross revenue", money: true }, { key: "refunds_pence", label: "Less refunds", money: true },
  { key: "net_revenue_pence", label: "Net revenue", money: true }, { key: "commission_pence", label: "Commission", money: true },
  { key: "running_costs_pence", label: "Running costs", money: true }, { key: "campaign_costs_pence", label: "Campaign costs", money: true },
  { key: "client_revenue_after_fees_pence", label: "Client revenue after fees", money: true },
];

export function ScenarioCalculator({ owner, saved, defaults, canEdit, showCommission }: {
  owner: { clientId?: string; prospectAuditId?: string };
  saved: ScenarioRow[];
  defaults: { databaseSize: number | null; eligible: number | null; averageValuePence: number | null; commissionBps: number | null };
  canEdit: boolean;
  showCommission: boolean;
}) {
  const initial = useMemo(() => Object.fromEntries(KINDS.map((k) => {
    const s = saved.find((x) => x.kind === k);
    if (s) return [k, formFrom(s.inputs, s.includeInReport)];
    return [k, formFrom({ database_size: defaults.databaseSize, eligible_audience: defaults.eligible, average_job_value_pence: defaults.averageValuePence, commission_bps: defaults.commissionBps, ...ILLUSTRATIVE_PRESETS[k] } as ScenarioInputs, false)];
  })) as Record<Kind, Form>, [saved, defaults]);
  const [forms, setForms] = useState(initial);
  const { run, pending, error } = useAction();
  const results = KINDS.map((k) => calcScenario(inputsFrom(forms[k])));
  const set = (k: Kind, patch: Partial<Form>) => setForms((f) => ({ ...f, [k]: { ...f[k], ...patch } }));
  const field = (k: Kind, key: keyof Form, label: string, unit: "%" | "£" | "") => (
    <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
      <span>{label}{unit && ` (${unit})`}</span>
      <Input inputMode="decimal" disabled={!canEdit} value={String(forms[k][key])} onChange={(e) => set(k, { [key]: e.target.value } as Partial<Form>)} />
    </label>
  );
  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-[#fff6e5] p-3 text-sm text-[#92400e]">
        Illustrative only. The starting rates are placeholders to edit, not benchmarks or industry figures, and no projection is a forecast or a guarantee. Projections are never recorded as revenue.
      </p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {KINDS.map((k, i) => {
          const r = results[i];
          return (
            <section key={k} className="rounded-2xl border border-line p-4" aria-label={`${KIND_LABEL[k]} scenario`}>
              <h3 className="mb-3 text-sm font-semibold text-navy">{KIND_LABEL[k]}</h3>
              <div className="grid grid-cols-2 gap-2">
                {field(k, "db", "Database size", "")}
                {field(k, "elig", "Eligible audience", "")}
                {field(k, "resp", "Response rate", "%")}
                {field(k, "qual", "Qualification rate", "%")}
                {field(k, "conv", "Conversion rate", "%")}
                {field(k, "avg", "Average job value", "£")}
                {field(k, "refund", "Refund rate", "%")}
                {showCommission && field(k, "comm", "Commission", "%")}
                {field(k, "running", "Running costs", "£")}
                {field(k, "campaign", "Campaign costs", "£")}
              </div>
              {!r.ok && <p role="alert" className="mt-2 text-xs text-[#b42318]">{r.missing.length ? `Needed: ${r.missing.map((x) => SCENARIO_FIELD_LABELS[x] ?? x).join(", ")}. ` : ""}{r.invalid.length ? `Check: ${r.invalid.map((x) => SCENARIO_FIELD_LABELS[x] ?? x).join(", ")} (rates 0–100%, whole numbers, no negatives; eligible can't exceed the database).` : ""}</p>}
              {canEdit && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={forms[k].include} onChange={(e) => set(k, { include: e.target.checked })} /> Include in report</label>
                  <Button size="sm" variant="secondary" icon={<Save className="size-4" />} loading={pending} disabled={!r.ok}
                    onClick={() => run(() => saveScenarioAction({ id: saved.find((s) => s.kind === k)?.id ?? null, clientId: owner.clientId ?? null, prospectAuditId: owner.prospectAuditId ?? null, name: KIND_LABEL[k], kind: k, inputs: inputsFrom(forms[k]), includeInReport: forms[k].include }), { success: `${KIND_LABEL[k]} scenario saved` })}>Save</Button>
                  {saved.find((s) => s.kind === k) && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={`Remove ${KIND_LABEL[k]} scenario`} loading={pending} onClick={() => run(() => deleteScenarioAction({ id: saved.find((s) => s.kind === k)!.id }), { success: "Scenario removed" })} />}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <div className="overflow-x-auto rounded-2xl border border-line">
        <table className="w-full text-sm">
          <caption className="sr-only">Scenario comparison</caption>
          <thead className="bg-ice text-left text-xs uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Figure</th>{KINDS.map((k) => <th key={k} className="px-3 py-2 text-right">{KIND_LABEL[k]}</th>)}</tr></thead>
          <tbody>
            {ROWS.filter((row) => showCommission || row.key !== "commission_pence").map((row) => (
              <tr key={row.key} className="border-t border-line">
                <th scope="row" className="px-3 py-2 text-left font-normal text-ink">{row.label}</th>
                {results.map((r, i) => <td key={i} className="px-3 py-2 text-right tabular-nums">{r.ok ? (row.money ? formatMoney((r as unknown as Record<string, number>)[row.key], { whole: true }) : ((r as unknown as Record<string, number>)[row.key]).toLocaleString("en-GB")) : "—"}</td>)}
              </tr>
            ))}
            <tr className="border-t border-line font-semibold">
              <th scope="row" className="px-3 py-2 text-left">Return multiple</th>
              {results.map((r, i) => <td key={i} className="px-3 py-2 text-right tabular-nums">{r.ok ? (r.return_multiple === null ? "No costs entered" : `${r.return_multiple.toFixed(2)}×`) : "—"}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">
        How it&apos;s worked out: each rate applies to the result of the step before, starting from the eligible audience, and people are rounded down at every step.
        Gross revenue = paying jobs × average job value; refunds come off; commission is a percentage of net revenue (rounded to the penny, half up).
        Return multiple = net revenue ÷ (commission + running costs + campaign costs). It isn&apos;t profit: it doesn&apos;t include materials, labour or the client&apos;s own costs.
      </p>
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}

// ----------------------------------------------------------- audit report
export function AuditReportPanel({ clientId, isAdmin, canEdit }: { clientId: string; isAdmin: boolean; canEdit: boolean }) {
  const [commission, setCommission] = useState(false);
  const router = useRouter();
  const { run, pending, error } = useAction();
  if (!canEdit) return <p className="text-sm text-muted">Your role is read-only.</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">The report shows totals only: no individual customers, no other clients, no internal notes or operating costs. It goes to owners and admins for approval before it can be shared, like other client reports.</p>
      {isAdmin && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={commission} onChange={(e) => setCommission(e.target.checked)} /> <span>Include commission terms and fee-based figures in the scenarios <span className="text-muted">(confidential; leave off unless the client should see them)</span></span></label>}
      <Button icon={<FileDown className="size-4" />} loading={pending} onClick={() => run(() => generateAuditReportAction({ clientId, includeCommission: commission }), { success: "Report generated for review", onDone: (id) => router.push(`/revenue-intelligence/reports/${id}`), refresh: false })}>Generate audit report</Button>
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}

// --------------------------------------------------------- prospect audits
export function ProspectCreateForm() {
  const router = useRouter();
  const [f, setF] = useState({ label: "", trade: "heating", kind: "records" as "records" | "aggregate", authority: "", confirm: false, retain: false, days: "14" });
  const { run, pending, error } = useAction();
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      run(() => createProspectAuditAction({ label: f.label, trade: f.trade === "other" ? "other" : f.trade, inputKind: f.kind, authorityStatement: f.authority, confirmAuthority: f.confirm, retainContactDetails: f.retain, expiryDays: Number.parseInt(f.days, 10) }),
        { success: "Prospect audit created", onDone: (id) => router.push(`/customer-intelligence/audit/prospects/${id}`), refresh: false });
    }}>
      <Field id="pa-label" label="Prospect business" required><Input id="pa-label" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} maxLength={120} /></Field>
      <Field id="pa-trade" label="Trade"><Select id="pa-trade" value={f.trade} onChange={(e) => setF({ ...f, trade: e.target.value })}><option value="heating">Heating and gas</option><option value="plumbing">Plumbing</option><option value="electrical">Electrical</option><option value="other">Other</option></Select></Field>
      <Field id="pa-kind" label="What you have"><Select id="pa-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as typeof f.kind })}><option value="records">A customer list (CSV)</option><option value="aggregate">Totals only (no individual records)</option></Select></Field>
      <Field id="pa-days" label="Delete automatically after" hint="1 to 90 days"><Select id="pa-days" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })}>{["1", "7", "14", "30", "60", "90"].map((d) => <option key={d} value={d}>{d} day{d === "1" ? "" : "s"}</option>)}</Select></Field>
      <Field id="pa-auth" label="Your authority to process this data" required className="sm:col-span-2" hint="For example: the signed data processing agreement and its date. Anonymised or aggregate data is preferred.">
        <Textarea id="pa-auth" rows={2} value={f.authority} onChange={(e) => setF({ ...f, authority: e.target.value })} maxLength={1000} />
      </Field>
      <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-1" checked={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.checked })} /> I confirm we have the prospect&apos;s authority to process this data for an audit.</label>
      {f.kind === "records" && <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-1" checked={f.retain} onChange={(e) => setF({ ...f, retain: e.target.checked })} /> <span>Keep names and contact details so the list can be converted if they sign up. <span className="text-muted">Off by default: otherwise only derived facts are kept (valid email yes/no, postcode area, last date, spend). Importing never grants marketing permission.</span></span></label>}
      <p className="text-xs text-muted sm:col-span-2">Prospect audits are kept apart from client customers, campaigns, Atlas and Make. Creating, viewing, exporting and deleting are logged without the data itself.</p>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2">{error}</p>}
      <div className="sm:col-span-2"><Button type="submit" loading={pending} disabled={!f.confirm || f.label.trim().length < 2 || f.authority.trim().length < 10}>Create prospect audit</Button></div>
    </form>
  );
}

export function ProspectUpload({ auditId, today }: { auditId: string; today: string }) {
  const [file, setFile] = useState<{ name: string; headers: string[]; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<(ProspectField | null)[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const router = useRouter();
  const prepared = useMemo(() => (file ? prepareProspectRows(file.rows, mapping, today) : null), [file, mapping, today]);
  async function upload() {
    if (!prepared) return;
    setBusy(true); setFailure(null);
    const payload = toProspectPayload(prepared.rows);
    for (let i = 0; i < payload.length; i += 2000) {
      setProgress(`Uploading rows ${i + 1}–${Math.min(payload.length, i + 2000)} of ${payload.length}…`);
      const res = await addProspectRowsAction({ auditId, rows: payload.slice(i, i + 2000) });
      if (!res.ok) { setFailure(res.message); setBusy(false); setProgress(null); return; }
    }
    setProgress("Analysing…");
    const res = await analyseProspectAction({ auditId, dormantMonths: 12 });
    if (!res.ok) setFailure(res.message);
    setBusy(false); setProgress(null); setFile(null);
    router.refresh();
  }
  return (
    <div className="space-y-4">
      <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-line px-4 py-2 text-sm font-semibold text-navy hover:bg-ice">
        <FileUp className="size-4" aria-hidden /> Choose CSV file
        <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => {
          const fl = e.target.files?.[0];
          if (!fl) return;
          if (fl.size > 10 * 1024 * 1024) { setFailure("Files up to 10 MB."); return; }
          Papa.parse<string[]>(fl, { skipEmptyLines: true, complete: (r) => {
            const [headers, ...rows] = r.data;
            if (!headers || rows.length === 0) { setFailure("The file has no rows."); return; }
            if (rows.length > 20000) { setFailure("A prospect audit holds at most 20,000 rows."); return; }
            setFile({ name: fl.name, headers, rows }); setMapping(suggestProspectMapping(headers)); setFailure(null);
          } });
        }} />
      </label>
      <p className="text-xs text-muted">The file is read in your browser. Only the mapped columns are sent; the database keeps derived facts only unless this audit keeps contact details.</p>
      {file && prepared && (
        <>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {file.headers.map((h, i) => (
              <Field key={i} id={`map-${i}`} label={h || `Column ${i + 1}`}>
                <Select id={`map-${i}`} value={mapping[i] ?? ""} onChange={(e) => setMapping((m) => { const n = [...m]; const v = (e.target.value || null) as ProspectField | null; for (let j = 0; j < n.length; j++) if (v && n[j] === v) n[j] = null; n[i] = v; return n; })}>
                  <option value="">Don&apos;t use</option>{PROSPECT_FIELDS.map((f) => <option key={f} value={f}>{PROSPECT_FIELD_LABELS[f]}</option>)}
                </Select>
              </Field>
            ))}
          </div>
          <div className="rounded-xl bg-ice/60 p-3 text-sm">
            <p className="font-semibold text-navy">{file.rows.length.toLocaleString("en-GB")} rows in {file.name}</p>
            <ul className="mt-1 flex flex-wrap gap-2">{(Object.entries(prepared.issues) as [ProspectIssue, number][]).filter(([, v]) => v > 0).map(([k, v]) => <li key={k}><Badge tone="amber" dot={false}>{PROSPECT_ISSUE_LABELS[k]}: {v}</Badge></li>)}</ul>
          </div>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full text-xs">
              <caption className="sr-only">Preview of the first rows</caption>
              <thead className="bg-ice text-left text-muted"><tr><th className="px-2 py-1">Row</th><th className="px-2 py-1">Name</th><th className="px-2 py-1">Email</th><th className="px-2 py-1">Mobile</th><th className="px-2 py-1">Postcode</th><th className="px-2 py-1">Last date</th><th className="px-2 py-1">Spend</th><th className="px-2 py-1">Checks</th></tr></thead>
              <tbody>{prepared.rows.slice(0, 8).map((r) => (
                <tr key={r.row_number} className="border-t border-line"><td className="px-2 py-1">{r.row_number}</td><td className="px-2 py-1">{[r.first_name, r.last_name].filter(Boolean).join(" ") || "—"}</td><td className="px-2 py-1">{r.email ?? "—"}</td><td className="px-2 py-1">{r.mobile ?? "—"}</td><td className="px-2 py-1">{r.postcode ?? "—"}</td><td className="px-2 py-1">{r.last_date ?? "—"}</td>
                  <td className="px-2 py-1">{r.value_pence && /^\d+$/.test(r.value_pence) ? formatMoney(Number(r.value_pence)) : r.value_pence ?? "—"}</td><td className="px-2 py-1">{r.issues.map((x) => PROSPECT_ISSUE_LABELS[x]).join(", ") || "OK"}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <Button loading={busy} onClick={upload}>Upload and analyse</Button>
        </>
      )}
      {progress && <p role="status" className="text-sm text-muted">{progress}</p>}
      {failure && <p role="alert" className="text-sm text-[#b42318]">{failure}</p>}
    </div>
  );
}

export function AggregateForm({ auditId, initial }: { auditId: string; initial: Record<string, number> | null }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(AGGREGATE_FIELDS.map((f) => [f.key, initial?.[f.key] === undefined ? "" : String(f.money ? (initial[f.key] / 100) : initial[f.key])])));
  const router = useRouter();
  const { run, pending, error } = useAction();
  return (
    <form className="grid gap-3 sm:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      const inputs: Record<string, number> = {};
      for (const f of AGGREGATE_FIELDS) { const s = v[f.key].trim(); if (s !== "") inputs[f.key] = f.money ? Math.round(Number(s.replace(/[£,]/g, "")) * 100) : Number(s.replace(/,/g, "")); }
      run(async () => {
        const a = await setProspectAggregateAction({ auditId, inputs });
        if (!a.ok) return a;
        return analyseProspectAction({ auditId, dormantMonths: 12 });
      }, { success: "Analysed", onDone: () => router.refresh() });
    }}>
      {AGGREGATE_FIELDS.map((f) => <Field key={f.key} id={`agg-${f.key}`} label={f.label}><Input id={`agg-${f.key}`} inputMode="decimal" value={v[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} /></Field>)}
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-3">{error}</p>}
      <div className="sm:col-span-3"><Button type="submit" loading={pending} disabled={!v.total}>Save and analyse</Button></div>
    </form>
  );
}

export function ProspectAdminActions({ auditId, canConvert, clients }: { auditId: string; canConvert: boolean; clients: { id: string; name: string }[] }) {
  const [dialog, setDialog] = useState<null | "delete" | "convert">(null);
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [typed, setTyped] = useState("");
  const router = useRouter();
  const { run, pending, error } = useAction();
  return (
    <div className="flex flex-wrap gap-2">
      <Link href={`/customer-intelligence/audit/prospects/${auditId}?present=1`} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><Presentation className="size-4" aria-hidden />Presentation mode</Link>
      <a href={`/api/customer-intelligence/prospects/${auditId}/pdf`} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold text-navy hover:bg-ice"><FileDown className="size-4" aria-hidden />Download PDF</a>
      {canConvert && <Button size="sm" variant="secondary" icon={<UserPlus className="size-4" />} onClick={() => setDialog("convert")}>Convert to customers</Button>}
      <Button size="sm" variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setDialog("delete")}>Delete now</Button>
      {error && <p role="alert" className="w-full text-sm text-[#b42318]">{error}</p>}
      <ConfirmDialog open={dialog === "delete"} title="Delete this prospect audit permanently?" description="The rows, analysis and scenarios are deleted immediately and can't be recovered. A log entry without any of the data is kept." confirmLabel="Delete permanently" confirmVariant="danger" loading={pending}
        confirmDisabled={typed !== "DELETE"} onConfirm={() => run(() => deleteProspectAuditAction({ auditId }), { success: "Deleted", onDone: () => router.push("/customer-intelligence/audit"), refresh: false })} onCancel={() => setDialog(null)}>
        <Field id="pa-del" label='Type "DELETE" to confirm'><Input id="pa-del" value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "convert"} title="Convert into a client's customers?" description="Each record is added once (repeats and existing customers are skipped) and starts UNVERIFIED for email and text: ordinary eligibility review applies before any contact. The kept contact details are then removed from the audit." confirmLabel="Convert" loading={pending}
        confirmDisabled={!clientId} onConfirm={() => run(() => convertProspectAuditAction({ auditId, clientId, confirm: true }), { success: (d) => `${d.created} customers added (unverified), ${d.skipped} skipped`, onDone: () => setDialog(null) })} onCancel={() => setDialog(null)}>
        <Field id="pa-client" label="Client"><Select id="pa-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      </ConfirmDialog>
    </div>
  );
}
