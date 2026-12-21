"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Copy, Archive, FileText, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { previewSegmentAction, saveSegmentAction, segmentCommandAction, segmentDraftAction, type SegmentPreview } from "@/lib/actions/customer-intelligence";
import { COMPARISONS_FOR, FIELD_BY_KEY, SEGMENT_FIELDS, STARTER_RULES, describeRule, isGroup, validateRule, type Comparison, type Condition, type Group, type Rule } from "@/lib/customer-intelligence/rules";
import { PROTECTION_LABELS, TYPE_LABELS } from "@/lib/customer-intelligence/labels";
import { formatMoney } from "@/lib/revenue/money";
import { useAction } from "@/components/revenue-intelligence/use-action";

type Path = number[];

function update(rule: Group, path: Path, fn: (r: Rule) => Rule | null): Group {
  if (path.length === 0) return fn(rule) as Group;
  const [i, ...rest] = path;
  const rules = [...rule.rules];
  const child = rules[i];
  if (rest.length === 0) {
    const next = fn(child);
    if (next === null) rules.splice(i, 1); else rules[i] = next;
  } else if (isGroup(child)) {
    rules[i] = update(child, rest, fn);
  }
  return { ...rule, rules };
}

/** Editor value for a condition; converts to the stored type (pence, numbers, booleans, lists). */
function ValueInput({ cond, onChange, id }: { cond: Condition; onChange: (v: Condition["value"]) => void; id: string }) {
  const f = FIELD_BY_KEY[cond.field];
  if (!f || cond.cmp === "is_null" || cond.cmp === "not_null") return null;
  if (f.type === "boolean") return <Select id={id} aria-label="Value" value={String(cond.value ?? true)} onChange={(e) => onChange(e.target.value === "true")} className="w-auto"><option value="true">Yes</option><option value="false">No</option></Select>;
  if (cond.cmp === "in") {
    const text = Array.isArray(cond.value) ? cond.value.map((v) => (f.unit === "pence" && typeof v === "number" ? v / 100 : v)).join(", ") : "";
    return <Input id={id} aria-label="Values (comma-separated)" defaultValue={text} placeholder="Comma-separated" className="min-w-0 flex-[1_1_10rem]"
      onBlur={(e) => onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean).map((s) => (f.type === "number" ? Math.round(Number(s) * (f.unit === "pence" ? 100 : 1)) : s)))} />;
  }
  if (f.type === "number") {
    const shown = typeof cond.value === "number" ? (f.unit === "pence" ? cond.value / 100 : cond.value) : "";
    return <Input id={id} aria-label={f.unit === "pence" ? "Value in pounds" : "Value"} inputMode="decimal" defaultValue={String(shown)} className="w-28"
      onBlur={(e) => { const n = Number(e.target.value); onChange(e.target.value.trim() === "" || Number.isNaN(n) ? undefined : Math.round(n * (f.unit === "pence" ? 100 : 1))); }} />;
  }
  const options = f.key === "opportunity_types" ? Object.keys(TYPE_LABELS) : f.options;
  if (options) return <Select id={id} aria-label="Value" value={String(cond.value ?? "")} onChange={(e) => onChange(e.target.value)} className="w-auto"><option value="">Choose…</option>{options.map((o) => <option key={o} value={o}>{TYPE_LABELS[o as keyof typeof TYPE_LABELS] ?? o}</option>)}</Select>;
  return <Input id={id} aria-label="Value" defaultValue={String(cond.value ?? "")} className="min-w-0 flex-[1_1_10rem]" onBlur={(e) => onChange(e.target.value)} />;
}

function GroupEditor({ group, path, onChange, depth }: { group: Group; path: Path; onChange: (path: Path, fn: (r: Rule) => Rule | null) => void; depth: number }) {
  return (
    <div className={`space-y-2 rounded-2xl border p-3 ${depth === 0 ? "border-line" : "border-brand/30 bg-brand-50/40"}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-navy">Match</span>
        <Select aria-label="Group logic" value={group.op} onChange={(e) => onChange(path, (r) => ({ ...(r as Group), op: e.target.value as "and" | "or" }))} className="w-auto">
          <option value="and">all of these (AND)</option><option value="or">any of these (OR)</option>
        </Select>
        {depth > 0 && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remove group" onClick={() => onChange(path, () => null)} />}
      </div>
      {group.rules.map((r, i) => {
        const p = [...path, i];
        if (isGroup(r)) return <GroupEditor key={i} group={r} path={p} onChange={onChange} depth={depth + 1} />;
        const f = FIELD_BY_KEY[r.field];
        const id = `cond-${p.join("-")}`;
        return (
          <div key={`${i}-${r.field}-${r.cmp}`} className="flex flex-wrap items-center gap-2">
            <Select aria-label="Field" value={r.field} className="w-auto max-w-full" onChange={(e) => { const nf = FIELD_BY_KEY[e.target.value]; onChange(p, () => ({ field: nf.key, cmp: COMPARISONS_FOR[nf.type][0].value, value: nf.type === "boolean" ? true : undefined })); }}>
              {SEGMENT_FIELDS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </Select>
            <Select aria-label="Comparison" value={r.cmp} className="w-auto" onChange={(e) => onChange(p, (c) => ({ ...(c as Condition), cmp: e.target.value as Comparison, value: e.target.value === "in" ? [] : (c as Condition).value }))}>
              {COMPARISONS_FOR[f?.type ?? "text"].map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </Select>
            <ValueInput id={id} cond={r} onChange={(v) => onChange(p, (c) => ({ ...(c as Condition), value: v }))} />
            {f?.unit && f.unit !== "pence" && r.cmp !== "is_null" && r.cmp !== "not_null" && <span className="text-xs text-muted">{f.unit}</span>}
            {f?.unit === "pence" && <span className="text-xs text-muted">£</span>}
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remove condition" onClick={() => onChange(p, () => null)} />
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => onChange(path, (r) => ({ ...(r as Group), rules: [...(r as Group).rules, { field: "dormancy_months", cmp: "gte", value: 12 }] }))}>Condition</Button>
        {depth < 3 && <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => onChange(path, (r) => ({ ...(r as Group), rules: [...(r as Group).rules, { op: (r as Group).op === "and" ? "or" : "and", rules: [] }] }))}>Group</Button>}
      </div>
    </div>
  );
}

export function SegmentBuilder({ clientId, initial, canEdit }: { clientId: string; initial: { id: string; name: string; description: string | null; rule: Rule } | null; canEdit: boolean }) {
  const [rule, setRule] = useState<Group>(initial && isGroup(initial.rule) ? initial.rule : { op: "and", rules: initial ? [initial.rule] : [{ field: "dormancy_months", cmp: "gte", value: 12 }] });
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [preview, setPreview] = useState<SegmentPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { run, pending, error } = useAction();
  const seq = useRef(0);
  const invalid = validateRule(rule);

  // Live estimate (debounced); the database works it out over every customer.
  useEffect(() => {
    if (invalid) return;
    const n = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      const res = await previewSegmentAction({ clientId, rule });
      if (n !== seq.current) return;
      setLoading(false);
      if (res.ok) { setPreview(res.data); setPreviewError(null); } else setPreviewError(res.message);
    }, 500);
    return () => clearTimeout(t);
  }, [clientId, rule, invalid]);

  const change = (path: Path, fn: (r: Rule) => Rule | null) => setRule((r) => update(r, path, fn));
  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-5">
      <div className="space-y-4 xl:col-span-3">
        <div className="flex flex-wrap gap-2">
          <span className="text-sm text-muted">Start from:</span>
          {STARTER_RULES.map((s) => <button key={s.name} type="button" className="rounded-full border border-line px-3 py-1 text-xs font-semibold text-navy hover:bg-ice" onClick={() => { setRule(s.rule); if (!name) setName(s.name); if (!description) setDescription(s.description); }}>{s.name}</button>)}
        </div>
        <GroupEditor group={rule} path={[]} onChange={change} depth={0} />
        <p className="text-sm text-ink"><strong>In words:</strong> {describeRule(rule)}.</p>
        <p className="text-xs text-muted">Unknown values never match a comparison (use &quot;is unknown&quot; to find them): a customer without a recorded date isn&apos;t treated as dormant.</p>
        {invalid && <p role="alert" className="text-sm text-[#92400e]">{invalid}</p>}
        {canEdit && (
          <div className="grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-2">
            <Field id="seg-name" label="Segment name" required><Input id="seg-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
            <Field id="seg-desc" label="Description"><Input id="seg-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
            <div className="sm:col-span-2"><Button loading={pending} disabled={Boolean(invalid) || name.trim().length < 2}
              onClick={() => run(() => saveSegmentAction({ clientId, segmentId: initial?.id ?? null, name, description: description || null, rule }), { success: (d) => `Saved with ${d.members} customers` })}>{initial ? "Save changes" : "Save segment"}</Button></div>
            <p className="text-xs text-muted sm:col-span-2">Saved segments recalculate when you ask, and every customer&apos;s eligibility is checked again before any draft or send. A segment can&apos;t override contact restrictions.</p>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      </div>
      <div className="space-y-4 xl:col-span-2" aria-live="polite">
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h3 className="text-sm font-semibold text-navy">Live estimate {loading && <RefreshCw className="ml-1 inline size-3.5 animate-spin text-muted" aria-label="Updating" />}</h3>
          {previewError && <p className="text-sm text-[#b42318]">{previewError}</p>}
          {preview ? (
            <>
              <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                <div><dt className="text-xs text-muted">Matching customers</dt><dd className="text-xl font-semibold tabular-nums text-navy">{preview.matched.toLocaleString("en-GB")}</dd><dd className="text-xs text-muted">of {preview.total_customers.toLocaleString("en-GB")}</dd></div>
                <div><dt className="text-xs text-muted">Blocked by protections</dt><dd className="text-xl font-semibold tabular-nums text-[#92400e]">{preview.blocked.toLocaleString("en-GB")}</dd></div>
                <div><dt className="text-xs text-muted">Email allowed now</dt><dd className="font-semibold tabular-nums text-teal-700">{preview.email_allowed.toLocaleString("en-GB")}</dd></div>
                <div><dt className="text-xs text-muted">Text allowed now</dt><dd className="font-semibold tabular-nums text-teal-700">{preview.sms_allowed.toLocaleString("en-GB")}</dd></div>
              </dl>
              {Object.keys(preview.exclusion_reasons).length > 0 && (
                <div className="mt-3"><p className="text-xs font-semibold text-muted">Why some would be left out</p>
                  <ul className="mt-1 space-y-0.5 text-xs">{Object.entries(preview.exclusion_reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => <li key={k} className="flex justify-between gap-2"><span>{PROTECTION_LABELS[k] ?? k}</span><span className="tabular-nums">{v}</span></li>)}</ul></div>
              )}
            </>
          ) : !previewError && <p className="text-sm text-muted">Working out…</p>}
        </div>
        {preview && preview.sample.length > 0 && (
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
            <h3 className="text-sm font-semibold text-navy">Sample (highest value first)</h3>
            <ul className="mt-2 divide-y divide-line">
              {preview.sample.map((s) => (
                <li key={s.contact_id} className="py-2 text-sm">
                  <div className="flex justify-between gap-2"><Link className="font-semibold text-brand" href={`/customer-databases/contacts/${s.contact_id}`}>{s.name ?? "Unnamed customer"}</Link><span className="text-xs tabular-nums text-muted">{formatMoney(s.value_pence, { whole: true, unknown: "—" })}</span></div>
                  <p className="text-xs text-muted">Included because: {s.matched.map((m) => `${FIELD_BY_KEY[m.field]?.label ?? m.field} = ${Array.isArray(m.actual) ? (m.actual as unknown[]).join(", ") || "none" : String(m.actual ?? "unknown")}`).join("; ") || "group rule"}</p>
                  {s.protections.length > 0 && <p className="text-xs text-[#92400e]">Restrictions: {s.protections.map((p) => PROTECTION_LABELS[p] ?? p).join(", ")}</p>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export function SegmentRowActions({ segment, canEdit }: { segment: { id: string; name: string; archived: boolean }; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState({ channel: "email" as "email" | "sms" | "both", name: "", subject: "", body: "", sms: "" });
  const [notice, setNotice] = useState<string | null>(null);
  const { run, pending } = useAction();
  if (!canEdit) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {!segment.archived && <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={pending} onClick={() => run(() => segmentCommandAction({ segmentId: segment.id, command: "recalculate" }), { success: (r) => `${r.members ?? 0} customers now match` })}>Recalculate</Button>}
      <Button size="sm" variant="ghost" icon={<Copy className="size-4" />} loading={pending} onClick={() => run(() => segmentCommandAction({ segmentId: segment.id, command: "duplicate" }), { success: "Copy created" })}>Duplicate</Button>
      <Button size="sm" variant="ghost" icon={segment.archived ? <RotateCcw className="size-4" /> : <Archive className="size-4" />} loading={pending} onClick={() => run(() => segmentCommandAction({ segmentId: segment.id, command: segment.archived ? "restore" : "archive" }), { success: segment.archived ? "Restored" : "Archived" })}>{segment.archived ? "Restore" : "Archive"}</Button>
      {!segment.archived && <Button size="sm" icon={<FileText className="size-4" />} onClick={() => setOpen(true)}>Create draft</Button>}
      {notice && <p role="status" className="w-full text-xs text-[#92400e]">{notice}</p>}
      <ConfirmDialog open={open} title={`Draft campaign from "${segment.name}"`} description="Membership is recalculated and each customer's contact checks are run now; customers who can't be contacted are left out. The draft is a fixed audience and isn't sent or scheduled." confirmLabel="Create draft" loading={pending}
        confirmDisabled={d.name.trim().length < 2 || (d.channel !== "sms" && !d.body.trim()) || (d.channel !== "email" && !d.sms.trim())}
        onConfirm={() => run(() => segmentDraftAction({ segmentId: segment.id, channel: d.channel, name: d.name, emailSubject: d.subject || null, emailBody: d.channel === "sms" ? null : d.body, smsBody: d.channel === "email" ? null : d.sms }), {
          success: (r) => (r.created ? `Draft created for ${r.included} customers` : "No customers could be included"),
          onDone: (r) => { setNotice(r.excluded ? `${r.excluded} left out: ${Object.entries(r.exclusionReasons).map(([k, v]) => `${PROTECTION_LABELS[k] ?? k} (${v})`).join(", ")}` : null); setOpen(false); },
        })}
        onCancel={() => setOpen(false)}>
        <div className="grid gap-3">
          <Field id={`sd-name-${segment.id}`} label="Campaign name" required><Input id={`sd-name-${segment.id}`} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
          <Field id={`sd-ch-${segment.id}`} label="Channel"><Select id={`sd-ch-${segment.id}`} value={d.channel} onChange={(e) => setD({ ...d, channel: e.target.value as typeof d.channel })}><option value="email">Email</option><option value="sms">Text message</option><option value="both">Email and text</option></Select></Field>
          {d.channel !== "sms" && <><Field id={`sd-sub-${segment.id}`} label="Email subject"><Input id={`sd-sub-${segment.id}`} value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} /></Field>
            <Field id={`sd-body-${segment.id}`} label="Email" required><Textarea id={`sd-body-${segment.id}`} rows={4} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} /></Field></>}
          {d.channel !== "email" && <Field id={`sd-sms-${segment.id}`} label="Text message" required><Textarea id={`sd-sms-${segment.id}`} rows={3} value={d.sms} onChange={(e) => setD({ ...d, sms: e.target.value })} maxLength={1000} /></Field>}
        </div>
      </ConfirmDialog>
    </div>
  );
}

export function RuleSummary({ rule }: { rule: Rule }) {
  return <Badge tone="slate" dot={false} className="max-w-full whitespace-normal text-left">{describeRule(rule)}</Badge>;
}
