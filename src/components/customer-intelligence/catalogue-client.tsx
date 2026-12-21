"use client";

import { useState } from "react";
import { CheckCircle2, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import {
  addTemplatesAction, approveAction, deleteCrossSellRuleAction, deleteServiceAction, saveCrossSellRuleAction, saveIntelSettingsAction, saveServiceAction,
} from "@/lib/actions/customer-intelligence";
import { FACTOR_LABELS, MONTHS, TRADES } from "@/lib/customer-intelligence/labels";
import { formatMoney, parseGbpToPence } from "@/lib/revenue/money";
import { useAction } from "@/components/revenue-intelligence/use-action";
import type { CrossSellRuleRow, IntelSettings, ServiceRow } from "@/lib/data/customer-intelligence";

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const intOrNull = (s: string) => (s.trim() === "" ? null : Number.parseInt(s, 10));
const money = (p: number | null) => (p === null ? "" : (p / 100).toString());

function Months({ value, onChange, idPrefix }: { value: number[]; onChange: (v: number[]) => void; idPrefix: string }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold text-navy">Seasons (months)</legend>
      <div className="flex flex-wrap gap-1.5">
        {MONTHS.map((m, i) => {
          const on = value.includes(i + 1);
          return (
            <label key={m} htmlFor={`${idPrefix}-${i}`} className={`cursor-pointer rounded-lg border px-2 py-1 text-xs font-semibold ${on ? "border-brand bg-brand-50 text-brand" : "border-line text-muted"}`}>
              <input id={`${idPrefix}-${i}`} type="checkbox" className="sr-only" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== i + 1) : [...value, i + 1])} />{m}
            </label>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-muted">Leave empty for all year. Seasons are only used where the customer&apos;s own history supports them.</p>
    </fieldset>
  );
}

export function ServiceEditor({ clientId, service, services, onDone }: { clientId: string; service: ServiceRow | null; services: ServiceRow[]; onDone: () => void }) {
  const [f, setF] = useState({
    name: service?.name ?? "", category: service?.category ?? "", description: service?.description ?? "", terms: (service?.matchTerms ?? []).join(", "),
    interval: service?.repeatIntervalMonths?.toString() ?? "", window: (service?.reminderWindowDays ?? 30).toString(), min: money(service?.priceMinPence ?? null),
    max: money(service?.priceMaxPence ?? null), delay: (service?.minReactivationDelayDays ?? 0).toString(), seasons: service?.seasons ?? [], areas: (service?.serviceAreas ?? []).join(", "),
    qualification: service?.qualification ?? "", related: service?.relatedServiceIds ?? [], incompatible: service?.incompatibleServiceIds ?? [], active: service?.active ?? false,
  });
  const { run, pending, error, setError } = useAction();
  const others = services.filter((s) => s.id !== service?.id);
  const id = service?.id ?? "new";
  return (
    <form className="grid gap-3 rounded-2xl border border-line bg-ice/40 p-4 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      const lo = parseGbpToPence(f.min);
      const hi = parseGbpToPence(f.max);
      if (!lo.ok || !hi.ok) { setError("Enter prices in pounds, or leave them blank."); return; }
      run(() => saveServiceAction({
        id: service?.id ?? null, clientId, name: f.name, category: f.category, description: f.description || null, matchTerms: list(f.terms), repeatIntervalMonths: intOrNull(f.interval),
        reminderWindowDays: Number.parseInt(f.window || "0", 10), priceMinPence: lo.pence, priceMaxPence: hi.pence, relatedServiceIds: f.related, incompatibleServiceIds: f.incompatible,
        minReactivationDelayDays: Number.parseInt(f.delay || "0", 10), seasons: f.seasons, serviceAreas: list(f.areas), qualification: f.qualification || null, active: f.active,
      }), { success: "Service saved", onDone });
    }}>
      <Field id={`${id}-name`} label="Name" required><Input id={`${id}-name`} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} required /></Field>
      <Field id={`${id}-cat`} label="Category" required><Input id={`${id}-cat`} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} maxLength={60} required /></Field>
      <Field id={`${id}-desc`} label="Description" className="sm:col-span-2"><Textarea id={`${id}-desc`} rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={1000} /></Field>
      <Field id={`${id}-terms`} label="Recognised as" hint="Comma-separated words found in job or customer records, e.g. boiler service, annual service." className="sm:col-span-2"><Input id={`${id}-terms`} value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} /></Field>
      <Field id={`${id}-interval`} label="Repeat interval (months)" hint="Leave blank when the service doesn't repeat. Confirm the interval with the client."><Input id={`${id}-interval`} inputMode="numeric" value={f.interval} onChange={(e) => setF({ ...f, interval: e.target.value })} /></Field>
      <Field id={`${id}-window`} label="Remind this many days before"><Input id={`${id}-window`} inputMode="numeric" value={f.window} onChange={(e) => setF({ ...f, window: e.target.value })} /></Field>
      <Field id={`${id}-min`} label="Typical price from (£)"><Input id={`${id}-min`} inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></Field>
      <Field id={`${id}-max`} label="Typical price to (£)"><Input id={`${id}-max`} inputMode="decimal" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} /></Field>
      <Field id={`${id}-delay`} label="Minimum days after the service before reactivation"><Input id={`${id}-delay`} inputMode="numeric" value={f.delay} onChange={(e) => setF({ ...f, delay: e.target.value })} /></Field>
      <Field id={`${id}-areas`} label="Service areas (postcode areas)" hint="Comma-separated, e.g. G1, G12. Blank = everywhere."><Input id={`${id}-areas`} value={f.areas} onChange={(e) => setF({ ...f, areas: e.target.value })} /></Field>
      <div className="sm:col-span-2"><Months value={f.seasons} onChange={(seasons) => setF({ ...f, seasons })} idPrefix={`${id}-m`} /></div>
      <Field id={`${id}-qual`} label="Qualification needed" className="sm:col-span-2"><Input id={`${id}-qual`} value={f.qualification} onChange={(e) => setF({ ...f, qualification: e.target.value })} maxLength={500} placeholder="e.g. Gas Safe registered engineer" /></Field>
      {others.length > 0 && (<>
        <Field id={`${id}-rel`} label="Related services"><select id={`${id}-rel`} multiple className="min-h-24 w-full rounded-xl border border-line p-2 text-sm" value={f.related} onChange={(e) => setF({ ...f, related: [...e.target.selectedOptions].map((o) => o.value) })}>{others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field id={`${id}-inc`} label="Incompatible services" hint="Cross-selling rules between these are refused."><select id={`${id}-inc`} multiple className="min-h-24 w-full rounded-xl border border-line p-2 text-sm" value={f.incompatible} onChange={(e) => setF({ ...f, incompatible: [...e.target.selectedOptions].map((o) => o.value) })}>{others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      </>)}
      <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active (the client offers this service)</label>
      <p className="text-xs text-muted sm:col-span-2">Only services that are both active and approved by an owner or admin are used by the scanner. Changing the name, interval, prices or seasons needs approval again.</p>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2"><Button type="submit" loading={pending}>Save service</Button><Button variant="ghost" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

export function CatalogueManager({ clientId, services, canEdit, isAdmin }: { clientId: string; services: ServiceRow[]; canEdit: boolean; isAdmin: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [trade, setTrade] = useState<"heating" | "plumbing" | "electrical">("heating");
  const { run, pending, error } = useAction();
  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="flex flex-wrap items-end gap-2">
          <Button icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>Add service</Button>
          <Select aria-label="Trade templates" value={trade} onChange={(e) => setTrade(e.target.value as typeof trade)} className="w-auto">{TRADES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select>
          <Button variant="secondary" loading={pending} onClick={() => run(() => addTemplatesAction({ clientId, trade }), { success: (n) => (n ? `${n} template services added as drafts` : "All of these templates are already in the catalogue") })}>Add starter templates</Button>
          <p className="w-full text-xs text-muted">Templates are added inactive and unapproved. Edit them to match what this client actually offers: no interval or price is assumed to apply to every business.</p>
        </div>
      )}
      {editing === "new" && <ServiceEditor clientId={clientId} service={null} services={services} onDone={() => setEditing(null)} />}
      {services.length === 0 ? <p className="text-sm text-muted">No services yet.</p> : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {services.map((s) => (
            <li key={s.id} className="p-4">
              {editing === s.id ? <ServiceEditor clientId={clientId} service={s} services={services} onDone={() => setEditing(null)} /> : (
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-[1_1_18rem]">
                    <p className="font-semibold text-navy">{s.name} <span className="text-xs font-normal text-muted">· {s.category}</span></p>
                    <p className="text-xs text-muted">
                      {s.repeatIntervalMonths ? `Every ${s.repeatIntervalMonths} months, reminder ${s.reminderWindowDays} days before` : "Doesn't repeat"}
                      {s.priceMinPence !== null || s.priceMaxPence !== null ? ` · ${formatMoney(s.priceMinPence, { whole: true, unknown: "?" })}–${formatMoney(s.priceMaxPence, { whole: true, unknown: "?" })}` : " · no price range"}
                      {s.seasons.length > 0 && ` · ${s.seasons.map((m) => MONTHS[m - 1]).join(", ")}`}
                      {s.serviceAreas.length > 0 && ` · ${s.serviceAreas.join(", ")}`}
                    </p>
                    {s.matchTerms.length > 0 && <p className="text-xs text-muted">Recognised as: {s.matchTerms.join(", ")}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={s.active ? "teal" : "slate"}>{s.active ? "Active" : "Inactive"}</Badge>
                    <Badge tone={s.approvedAt ? "teal" : "amber"}>{s.approvedAt ? "Approved" : "Awaiting approval"}</Badge>
                    {isAdmin && <Button size="sm" variant={s.approvedAt ? "ghost" : "success"} icon={s.approvedAt ? undefined : <CheckCircle2 className="size-4" />} loading={pending} onClick={() => run(() => approveAction({ kind: "service", id: s.id, approve: !s.approvedAt }), { success: s.approvedAt ? "Approval withdrawn" : "Service approved" })}>{s.approvedAt ? "Withdraw approval" : "Approve"}</Button>}
                    {canEdit && <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setEditing(s.id)}>Edit</Button>}
                    {canEdit && !s.approvedAt && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label={`Remove ${s.name}`} loading={pending} onClick={() => run(() => deleteServiceAction({ id: s.id }), { success: "Service removed" })} />}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}

function RuleEditor({ clientId, services, rule, onDone }: { clientId: string; services: ServiceRow[]; rule: CrossSellRuleRow | null; onDone: () => void }) {
  const [f, setF] = useState({
    source: rule?.sourceServiceId ?? services[0]?.id ?? "", target: rule?.targetServiceId ?? services[1]?.id ?? "", evidence: rule?.requiredEvidence ?? "either",
    minM: (rule?.minMonths ?? 3).toString(), maxM: rule?.maxMonths?.toString() ?? "", owned: rule?.excludeIfOwned ?? true, seasons: rule?.seasons ?? [],
    areas: (rule?.serviceAreas ?? []).join(", "), gap: (rule?.minDaysBetween ?? 180).toString(), weight: (rule?.weight ?? 50).toString(), rationale: rule?.rationale ?? "", active: rule?.active ?? true,
  });
  const { run, pending, error } = useAction();
  const id = rule?.id ?? "new-rule";
  return (
    <form className="grid gap-3 rounded-2xl border border-line bg-ice/40 p-4 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      run(() => saveCrossSellRuleAction({
        id: rule?.id ?? null, clientId, sourceServiceId: f.source, targetServiceId: f.target, requiredEvidence: f.evidence, minMonths: Number.parseInt(f.minM || "0", 10),
        maxMonths: intOrNull(f.maxM), excludeIfOwned: f.owned, seasons: f.seasons, serviceAreas: list(f.areas), minDaysBetween: Number.parseInt(f.gap || "0", 10),
        weight: Number.parseInt(f.weight || "50", 10), rationale: f.rationale, active: f.active,
      }), { success: "Rule saved — it needs approval before use", onDone });
    }}>
      <Field id={`${id}-src`} label="Customer had"><Select id={`${id}-src`} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field id={`${id}-tgt`} label="Suggest"><Select id={`${id}-tgt`} value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field id={`${id}-ev`} label="Evidence needed"><Select id={`${id}-ev`} value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value as typeof f.evidence })}><option value="completed_job">A completed job</option><option value="customer_record">The customer record</option><option value="either">Either</option></Select></Field>
      <Field id={`${id}-w`} label="Weight (1–100)"><Input id={`${id}-w`} inputMode="numeric" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} /></Field>
      <Field id={`${id}-min`} label="From (months after)"><Input id={`${id}-min`} inputMode="numeric" value={f.minM} onChange={(e) => setF({ ...f, minM: e.target.value })} /></Field>
      <Field id={`${id}-max`} label="Until (months after)" hint="Blank = no limit"><Input id={`${id}-max`} inputMode="numeric" value={f.maxM} onChange={(e) => setF({ ...f, maxM: e.target.value })} /></Field>
      <Field id={`${id}-gap`} label="Days between cross-selling approaches"><Input id={`${id}-gap`} inputMode="numeric" value={f.gap} onChange={(e) => setF({ ...f, gap: e.target.value })} /></Field>
      <Field id={`${id}-areas`} label="Only in these postcode areas" hint="Blank = everywhere"><Input id={`${id}-areas`} value={f.areas} onChange={(e) => setF({ ...f, areas: e.target.value })} /></Field>
      <div className="sm:col-span-2"><Months value={f.seasons} onChange={(seasons) => setF({ ...f, seasons })} idPrefix={`${id}-m`} /></div>
      <Field id={`${id}-why`} label="Why (shown with every suggestion)" required className="sm:col-span-2"><Textarea id={`${id}-why`} rows={2} value={f.rationale} onChange={(e) => setF({ ...f, rationale: e.target.value })} maxLength={500} placeholder="e.g. A new boiler lasts longer in a clean system." /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.owned} onChange={(e) => setF({ ...f, owned: e.target.checked })} /> Skip customers who already bought it</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2"><Button type="submit" loading={pending} disabled={f.source === f.target || f.rationale.trim().length < 5}>Save rule</Button><Button variant="ghost" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

export function RulesManager({ clientId, services, rules, isAdmin }: { clientId: string; services: ServiceRow[]; rules: CrossSellRuleRow[]; isAdmin: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const { run, pending, error } = useAction();
  const name = (id: string) => services.find((s) => s.id === id)?.name ?? "Unknown";
  return (
    <div className="space-y-4">
      {isAdmin ? (services.length >= 2 && <Button icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>Add rule</Button>) : <p className="text-sm text-muted">Only owners and admins can change cross-selling rules.</p>}
      {editing === "new" && <RuleEditor clientId={clientId} services={services} rule={null} onDone={() => setEditing(null)} />}
      {rules.length === 0 ? <p className="text-sm text-muted">No rules yet.</p> : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {rules.map((r) => (
            <li key={r.id} className="p-4">
              {editing === r.id ? <RuleEditor clientId={clientId} services={services} rule={r} onDone={() => setEditing(null)} /> : (
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-[1_1_18rem]"><p className="font-semibold text-navy">{name(r.sourceServiceId)} → {name(r.targetServiceId)}</p><p className="text-xs text-muted">{r.rationale}</p>
                    <p className="text-xs text-muted">{r.minMonths}–{r.maxMonths ?? "any"} months after · {r.requiredEvidence.replace("_", " ")} · weight {r.weight} · {r.minDaysBetween} days between approaches{r.seasons.length ? ` · ${r.seasons.map((m) => MONTHS[m - 1]).join(", ")}` : ""}</p></div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={r.active ? "teal" : "slate"}>{r.active ? "Active" : "Inactive"}</Badge>
                    <Badge tone={r.approvedAt ? "teal" : "amber"}>{r.approvedAt ? "Approved" : "Awaiting approval"}</Badge>
                    {isAdmin && <Button size="sm" variant={r.approvedAt ? "ghost" : "success"} loading={pending} onClick={() => run(() => approveAction({ kind: "cross_sell_rule", id: r.id, approve: !r.approvedAt }), { success: r.approvedAt ? "Approval withdrawn" : "Rule approved" })}>{r.approvedAt ? "Withdraw approval" : "Approve"}</Button>}
                    {isAdmin && <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setEditing(r.id)}>Edit</Button>}
                    {isAdmin && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} aria-label="Remove rule" loading={pending} onClick={() => run(() => deleteCrossSellRuleAction({ id: r.id }), { success: "Rule removed" })} />}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}

export function SettingsForm({ clientId, settings, canEdit, isAdmin }: { clientId: string; settings: IntelSettings; canEdit: boolean; isAdmin: boolean }) {
  const [s, setS] = useState({
    ...settings, high: (settings.high_value_pence / 100).toString(),
    m30: settings.max_contacts_30_days?.toString() ?? "", m90: settings.max_contacts_90_days?.toString() ?? "",
  });
  const { run, pending, error, setError } = useAction();
  const n = (k: keyof IntelSettings, label: string, hint?: string) => (
    <Field id={`set-${k}`} label={label} hint={hint}><Input id={`set-${k}`} inputMode="numeric" disabled={!canEdit} value={String(s[k] ?? "")} onChange={(e) => setS({ ...s, [k]: Number.parseInt(e.target.value || "0", 10) })} /></Field>
  );
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      const high = parseGbpToPence(s.high);
      if (!high.ok || !high.pence) { setError("Enter the high-value threshold in pounds."); return; }
      run(() => saveIntelSettingsAction({ clientId, settings: {
        emerging_dormant_months: s.emerging_dormant_months, long_dormant_months: s.long_dormant_months, high_value_pence: high.pence!, service_due_window_days: s.service_due_window_days,
        email_cooldown_days: s.email_cooldown_days, sms_cooldown_days: s.sms_cooldown_days, cross_channel_cooldown_days: s.cross_channel_cooldown_days,
        max_contacts_30_days: intOrNull(s.m30), max_contacts_90_days: intOrNull(s.m90), score_weights: s.score_weights, daily_scan_enabled: s.daily_scan_enabled,
      } }), { success: "Settings saved. Run a scan to apply them." });
    }}>
      {n("emerging_dormant_months", "Recently dormant after (months)")}
      {n("long_dormant_months", "Long-term dormant after (months)")}
      <Field id="set-high" label="High value from (£)" hint="Historical spend"><Input id="set-high" inputMode="decimal" disabled={!canEdit} value={s.high} onChange={(e) => setS({ ...s, high: e.target.value })} /></Field>
      {n("email_cooldown_days", "Days between emails", "Per customer")}
      {n("sms_cooldown_days", "Days between texts", "Per customer")}
      {n("cross_channel_cooldown_days", "Days between any two contacts", "Email or text")}
      <Field id="set-m30" label="Most contacts in 30 days" hint="Blank = no limit. Enforced at the text-message send boundary too."><Input id="set-m30" inputMode="numeric" disabled={!canEdit} value={s.m30} onChange={(e) => setS({ ...s, m30: e.target.value })} /></Field>
      <Field id="set-m90" label="Most contacts in 90 days"><Input id="set-m90" inputMode="numeric" disabled={!canEdit} value={s.m90} onChange={(e) => setS({ ...s, m90: e.target.value })} /></Field>
      <fieldset className="sm:col-span-2 lg:col-span-3">
        <legend className="mb-1 text-sm font-semibold text-navy">Priority weights (0–100)</legend>
        <p className="mb-2 text-xs text-muted">Each opportunity&apos;s priority is the weighted average of the factors that apply to it, from 0 to 100. It ranks work; it isn&apos;t a probability.</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {Object.keys(FACTOR_LABELS).map((k) => (
            <label key={k} className="flex flex-col gap-1 text-xs font-semibold text-muted">{FACTOR_LABELS[k]}
              <Input inputMode="numeric" disabled={!canEdit} value={String(s.score_weights[k] ?? 0)} onChange={(e) => setS({ ...s, score_weights: { ...s.score_weights, [k]: Math.max(0, Math.min(100, Number.parseInt(e.target.value || "0", 10))) } })} />
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex items-start gap-2 text-sm sm:col-span-2 lg:col-span-3">
        <input type="checkbox" className="mt-1" disabled={!isAdmin} checked={s.daily_scan_enabled} onChange={(e) => setS({ ...s, daily_scan_enabled: e.target.checked })} />
        <span>Include this client in the daily 08:00 scan (UK time). <span className="text-muted">Owners and admins only. The daily scan itself is switched off for the whole system until it is enabled separately; scans never contact customers.</span></span>
      </label>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2 lg:col-span-3">{error}</p>}
      {canEdit && <div className="sm:col-span-2 lg:col-span-3"><Button type="submit" loading={pending}>Save settings</Button></div>}
    </form>
  );
}
