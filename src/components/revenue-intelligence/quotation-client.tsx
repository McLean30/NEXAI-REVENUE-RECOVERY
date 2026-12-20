"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Megaphone, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import {
  addQuotationNoteAction, createQuotationAction, createRecoveryCampaignAction, moveQuotationsAction, priceReviewAction, rescoreQuotationsAction,
  searchCustomersAction, setQuotationCustomerAction,
} from "@/lib/actions/revenue-intelligence";
import { formatMoney, parseGbpToPence } from "@/lib/revenue/money";
import { QUOTATION_NEXT, QUOTATION_STAGE_LABELS, scoreBand } from "@/lib/revenue/labels";
import type { QuotationRow } from "@/lib/data/revenue-intelligence";
import { useAction } from "./use-action";

const fmtDate = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

/** Quotation table with selection and bulk actions. Totals shown above the table come from the database. */
export function QuotationTable({ rows, canEdit, today }: { rows: QuotationRow[]; canEdit: boolean; today: string }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moveTo, setMoveTo] = useState("");
  const [note, setNote] = useState("");
  const [campaignOpen, setCampaignOpen] = useState(false);
  const { run, pending } = useAction();
  const chosen = rows.filter((r) => selected.has(r.id));
  const clientIds = [...new Set(chosen.map((r) => r.clientId))];
  const commonNext = useMemo(() => {
    if (chosen.length === 0) return [];
    return chosen.map((r) => QUOTATION_NEXT[r.stage] ?? []).reduce((a, b) => a.filter((x) => b.includes(x)));
  }, [chosen]);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <div className="space-y-3">
      {canEdit && (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-line bg-canvas p-3" aria-live="polite">
          <span className="mr-auto text-sm text-muted">{chosen.length === 0 ? "Select quotations for bulk actions." : `${chosen.length} selected`}</span>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            Move to
            <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} disabled={chosen.length === 0} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink">
              <option value="">Choose a stage</option>
              {commonNext.map((s) => <option key={s} value={s}>{QUOTATION_STAGE_LABELS[s]}</option>)}
            </select>
          </label>
          <input aria-label="Note for the move" placeholder="Note (needed to reopen)" value={note} onChange={(e) => setNote(e.target.value)} className="min-w-0 flex-[1_1_10rem] rounded-xl border border-line bg-surface px-3 py-2 text-sm" />
          <Button size="sm" variant="secondary" disabled={!moveTo || chosen.length === 0} loading={pending}
            onClick={() => run(() => moveQuotationsAction({ ids: chosen.map((r) => r.id), to: moveTo, note: note || null }), {
              success: (d) => `${d.moved} moved${d.refused.length ? `, ${d.refused.length} not moved (${d.refused[0].reason})` : ""}`,
              onDone: () => { setSelected(new Set()); setMoveTo(""); setNote(""); },
            })}>Move</Button>
          <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} disabled={clientIds.length !== 1} loading={pending}
            onClick={() => run(() => rescoreQuotationsAction({ clientId: clientIds[0], ids: chosen.map((r) => r.id) }), { success: "Scores and eligibility recalculated" })}>Rescore</Button>
          <Button size="sm" icon={<Megaphone className="size-4" />} disabled={clientIds.length !== 1} onClick={() => setCampaignOpen(true)}>Recovery campaign</Button>
          {clientIds.length > 1 && <p className="w-full text-xs text-[#b45309]">Rescoring and campaigns work on one client at a time.</p>}
        </div>
      )}

      <div className="hidden overflow-x-auto rounded-2xl border border-line md:block">
        <table className="w-full min-w-[56rem] text-sm">
          <thead className="bg-canvas text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              {canEdit && <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set() : new Set(rows.map((r) => r.id)))} /></th>}
              <th className="px-3 py-2">Quotation</th>
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2 text-right">Value</th>
              <th className="px-3 py-2">Stage</th>
              <th className="px-3 py-2">Score</th>
              <th className="px-3 py-2">Eligibility</th>
              <th className="px-3 py-2">Expires</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => {
              const band = scoreBand(r.score);
              const expired = r.expiresOn !== null && r.expiresOn < today;
              return (
                <tr key={r.id} className="hover:bg-brand-50/50">
                  {canEdit && <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${r.reference}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} /></td>}
                  <td className="px-3 py-2">
                    <Link href={`/revenue-intelligence/quotations/${r.id}`} className="font-semibold text-brand hover:underline">{r.reference}</Link>
                    <div className="max-w-[16rem] truncate text-xs text-muted">{r.clientName}{r.serviceCategory ? ` · ${r.serviceCategory}` : ""}</div>
                  </td>
                  <td className="px-3 py-2">{r.customerName ?? <Badge tone={r.matchStatus === "ambiguous" ? "amber" : "slate"}>{r.matchStatus === "ambiguous" ? "Ambiguous match" : "Not matched"}</Badge>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatMoney(r.revisedAmountPence ?? r.amountPence, { whole: true, unknown: "Unknown" })}
                    {r.revisedAmountPence !== null && <div className="text-xs text-muted">revised</div>}
                  </td>
                  <td className="px-3 py-2"><Badge tone="navy" dot={false}>{QUOTATION_STAGE_LABELS[r.stage]}</Badge></td>
                  <td className="px-3 py-2">{r.score === null ? <span className="text-muted">—</span> : <span className="tabular-nums"><strong>{r.score}</strong> <Badge tone={band.tone} dot={false}>{band.label}</Badge></span>}</td>
                  <td className="px-3 py-2">{eligibilityBadge(r)}</td>
                  <td className="px-3 py-2">{expired ? <Badge tone="rose">{fmtDate(r.expiresOn)}</Badge> : fmtDate(r.expiresOn)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="flex gap-3 rounded-2xl border border-line bg-surface p-3">
            {canEdit && <input type="checkbox" className="mt-1" aria-label={`Select ${r.reference}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />}
            <Link href={`/revenue-intelligence/quotations/${r.id}`} className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-brand">{r.reference}</span>
                <span className="tabular-nums text-sm font-semibold">{formatMoney(r.revisedAmountPence ?? r.amountPence, { whole: true, unknown: "Unknown" })}</span>
              </div>
              <div className="truncate text-xs text-muted">{r.customerName ?? "Customer not matched"} · {r.clientName}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Badge tone="navy" dot={false}>{QUOTATION_STAGE_LABELS[r.stage]}</Badge>
                {r.score !== null && <Badge tone={scoreBand(r.score).tone} dot={false}>Score {r.score}</Badge>}
                {eligibilityBadge(r)}
              </div>
            </Link>
          </li>
        ))}
      </ul>

      {campaignOpen && clientIds.length === 1 && (
        <RecoveryCampaignDialog clientId={clientIds[0]} ids={chosen.map((r) => r.id)} onClose={() => setCampaignOpen(false)} onCreated={() => setSelected(new Set())} />
      )}
    </div>
  );
}

function eligibilityBadge(r: QuotationRow) {
  if (!r.eligibility) return <Badge tone="slate">Not checked</Badge>;
  if (r.eligibility.eligible) return <Badge tone="teal">Eligible{r.eligibility.channels.email && r.eligibility.channels.sms ? " · email & text" : r.eligibility.channels.sms ? " · text" : " · email"}</Badge>;
  if (r.eligibility.blocked) return <Badge tone="rose">Excluded</Badge>;
  return <Badge tone="amber">Needs review</Badge>;
}

function RecoveryCampaignDialog({ clientId, ids, onClose, onCreated }: { clientId: string; ids: string[]; onClose: () => void; onCreated: () => void }) {
  const [channel, setChannel] = useState<"email" | "sms" | "both">("email");
  const [name, setName] = useState("Quotation follow-up");
  const [subject, setSubject] = useState("Following up on your quotation");
  const [body, setBody] = useState("Hello {{ contact.FIRSTNAME }},\n\nWe sent you a quotation recently and wanted to check whether you had any questions about it. If anything has changed or you'd like us to take another look, just reply to this email.\n\nThank you");
  const [sms, setSms] = useState("Hi, it's about the quotation we sent recently. Any questions, or would you like us to take another look? Reply STOP to opt out.");
  const [result, setResult] = useState<{ included: number; excluded: number; emailId: string | null; smsId: string | null } | null>(null);
  const { run, pending } = useAction();
  if (result) {
    return (
      <ConfirmDialog open title="Recovery campaign drafted" confirmLabel="Done" onConfirm={onClose} onCancel={onClose}
        description={`${result.included} eligible customers were added to a new audience; ${result.excluded} quotations were left out after the eligibility checks. Nothing has been sent: review and approve the draft in Campaign Studio.`}>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          {result.emailId && <Link className="font-semibold text-brand hover:underline" href="/campaign-studio">Open the email draft in Campaign Studio</Link>}
          {result.smsId && <Link className="font-semibold text-brand hover:underline" href={`/campaign-studio/sms/${result.smsId}`}>Open the text campaign</Link>}
        </div>
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog open title="Create a recovery campaign" confirmLabel="Create draft" icon={<Send className="size-5" />} loading={pending}
      description="Only quotations that pass the safety and consent checks are included. The campaign is a draft: it goes through the normal approval (and simulation) in Campaign Studio, and replies stop further follow-ups. No discount is added."
      onCancel={onClose}
      onConfirm={() => run(() => createRecoveryCampaignAction({
        clientId, ids, channel, name, subject: channel === "sms" ? null : subject, emailBody: channel === "sms" ? null : body, smsBody: channel === "email" ? null : sms,
      }), {
        onDone: (d) => { setResult({ included: d.included, excluded: d.excluded.length, emailId: d.emailCampaignId, smsId: d.smsCampaignId }); onCreated(); },
        success: (d) => (d.created ? "Draft created" : "No quotations were eligible"),
      })}>
      <div className="mt-3 grid gap-3">
        <Field id="rc-channel" label="Channel" required>
          <Select id="rc-channel" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
            <option value="email">Email</option><option value="sms">Text message</option><option value="both">Email and text</option>
          </Select>
        </Field>
        <Field id="rc-name" label="Campaign name" required><Input id="rc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></Field>
        {channel !== "sms" && (
          <>
            <Field id="rc-subject" label="Email subject" required><Input id="rc-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} /></Field>
            <Field id="rc-body" label="Email message" required hint="Personalisation: {{ contact.FIRSTNAME }}. Don't quote a price unless it has been reviewed."><Textarea id="rc-body" rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          </>
        )}
        {channel !== "email" && (
          <Field id="rc-sms" label="Text message" required hint={`${sms.length} characters. Keep the opt-out wording.`}><Textarea id="rc-sms" rows={3} value={sms} onChange={(e) => setSms(e.target.value)} maxLength={1000} /></Field>
        )}
      </div>
    </ConfirmDialog>
  );
}

/** Manual quotation entry. */
export function NewQuotationForm({ clients }: { clients: { id: string; name: string }[] }) {
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState("");
  const [issuedOn, setIssuedOn] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [service, setService] = useState("");
  const [description, setDescription] = useState("");
  const [vat, setVat] = useState<"inc_vat" | "ex_vat" | "no_vat" | "unknown">("unknown");
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const { run, pending, error, setError } = useAction();
  const parsed = parseGbpToPence(amount);
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      if (!parsed.ok) { setError("Enter the amount in pounds, e.g. 1250 or £1,250.00, or leave it blank if unknown."); return; }
      run(() => createQuotationAction({ clientId, reference, contactId: customer?.id ?? null, amountPence: parsed.pence, issuedOn: issuedOn || null, expiresOn: expiresOn || null, serviceCategory: service || null, description: description || null, vatTreatment: vat }), {
        success: "Quotation added", onDone: () => { setReference(""); setAmount(""); setDescription(""); setCustomer(null); },
      });
    }}>
      <Field id="nq-client" label="Client" required>
        <Select id="nq-client" value={clientId} onChange={(e) => { setClientId(e.target.value); setCustomer(null); }}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
      </Field>
      <Field id="nq-ref" label="Quotation reference" required><Input id="nq-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} required /></Field>
      <Field id="nq-amount" label="Quoted amount (£)" hint="Leave blank if unknown — it is never treated as £0."><Input id="nq-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!parsed.ok} /></Field>
      <Field id="nq-vat" label="VAT">
        <Select id="nq-vat" value={vat} onChange={(e) => setVat(e.target.value as typeof vat)}><option value="unknown">Not known</option><option value="inc_vat">Includes VAT</option><option value="ex_vat">Excludes VAT</option><option value="no_vat">No VAT</option></Select>
      </Field>
      <Field id="nq-issued" label="Date issued"><Input id="nq-issued" type="date" value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} /></Field>
      <Field id="nq-expires" label="Expiry date"><Input id="nq-expires" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} /></Field>
      <Field id="nq-service" label="Service category"><Input id="nq-service" value={service} onChange={(e) => setService(e.target.value)} maxLength={120} /></Field>
      <CustomerPicker clientId={clientId} value={customer} onChange={setCustomer} id="nq-customer" />
      <Field id="nq-desc" label="Description" className="sm:col-span-2"><Textarea id="nq-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2">{error}</p>}
      <div className="sm:col-span-2"><Button type="submit" loading={pending} disabled={!clientId || !reference}>Add quotation</Button></div>
    </form>
  );
}

/** Search customers of ONE client (never across clients). */
export function CustomerPicker({ clientId, value, onChange, id, label = "Customer" }: { clientId: string; value: { id: string; name: string } | null; onChange: (v: { id: string; name: string } | null) => void; id: string; label?: string }) {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<{ id: string; name: string; email: string | null; postcode: string | null }[]>([]);
  const [busy, setBusy] = useState(false);
  async function search() {
    if (!clientId) return;
    setBusy(true);
    const r = await searchCustomersAction({ clientId, term });
    setBusy(false);
    setResults(r.ok ? r.data : []);
  }
  if (value) {
    return (
      <Field id={id} label={label}>
        <div className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 text-sm">
          <span className="truncate">{value.name}</span>
          <button type="button" className="text-sm font-semibold text-brand" onClick={() => onChange(null)}>Change</button>
        </div>
      </Field>
    );
  }
  return (
    <Field id={id} label={label} hint="Search this client's customers by name, email or reference.">
      <div className="flex gap-2">
        <Input id={id} value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }} />
        <Button type="button" variant="secondary" size="sm" loading={busy} onClick={() => void search()}>Search</Button>
      </div>
      {results.length > 0 && (
        <ul className="mt-1 max-h-48 overflow-y-auto rounded-xl border border-line bg-surface text-sm">
          {results.map((r) => (
            <li key={r.id}><button type="button" className="block w-full px-3 py-2 text-left hover:bg-ice" onClick={() => { onChange({ id: r.id, name: r.name }); setResults([]); }}>
              {r.name} <span className="text-xs text-muted">{[r.email, r.postcode].filter(Boolean).join(" · ")}</span>
            </button></li>
          ))}
        </ul>
      )}
    </Field>
  );
}

/** Actions on one quotation. */
export function QuotationActions({ q, canEdit }: { q: { id: string; clientId: string; stage: string; priceReviewRequired: boolean; priceReviewedAt: string | null; contactId: string | null; candidates: { id: string; name: string; email: string | null }[] }; canEdit: boolean }) {
  const [moveTo, setMoveTo] = useState("");
  const [moveNote, setMoveNote] = useState("");
  const [revised, setRevised] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [note, setNote] = useState("");
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const { run, pending, error, setError } = useAction();
  if (!canEdit) return <p className="text-sm text-muted">Your role is read-only.</p>;
  const next = QUOTATION_NEXT[q.stage] ?? [];
  const revisedParsed = parseGbpToPence(revised);
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-navy">Move stage</h3>
        {next.length === 0 ? <p className="text-sm text-muted">This is a final stage.</p> : (
          <div className="flex flex-wrap gap-2">
            <Select aria-label="New stage" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className="max-w-xs">
              <option value="">Choose a stage</option>
              {next.map((s) => <option key={s} value={s}>{QUOTATION_STAGE_LABELS[s]}</option>)}
            </Select>
            <Input aria-label="Note" placeholder="Note" value={moveNote} onChange={(e) => setMoveNote(e.target.value)} className="min-w-0 flex-[1_1_12rem]" />
            <Button size="sm" disabled={!moveTo} loading={pending} onClick={() => run(() => moveQuotationsAction({ ids: [q.id], to: moveTo, note: moveNote || null }), {
              success: (d) => (d.moved ? "Stage updated" : `Not moved: ${d.refused[0]?.reason ?? "not allowed"}`), onDone: () => { setMoveTo(""); setMoveNote(""); },
            })}>Move</Button>
          </div>
        )}
      </section>

      {(q.priceReviewRequired || q.stage === "price_review_required" || q.stage === "expired") && (
        <section className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50/60 p-3">
          <h3 className="text-sm font-semibold text-navy">Price review</h3>
          <p className="text-sm text-muted">{q.priceReviewedAt ? "Reviewed. A new revised price needs another review." : "The price must be checked before it's mentioned to the customer. An expired price is never presented as still valid."}</p>
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr_auto]">
            <Input aria-label="Revised amount (£)" placeholder="Revised £ (optional)" inputMode="decimal" value={revised} onChange={(e) => setRevised(e.target.value)} aria-invalid={!revisedParsed.ok} />
            <Input aria-label="What was checked" placeholder="What was checked and decided" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} />
            <Button size="sm" variant="success" loading={pending} disabled={!reviewNote} onClick={() => {
              if (!revisedParsed.ok) { setError("Enter the revised amount in pounds."); return; }
              run(() => priceReviewAction({ id: q.id, revisedAmountPence: revisedParsed.pence, note: reviewNote }), { success: "Price review recorded", onDone: () => { setRevised(""); setReviewNote(""); } });
            }}>Record review</Button>
          </div>
        </section>
      )}

      {!q.contactId && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-navy">Link the customer</h3>
          {q.candidates.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <span className="w-full text-sm text-muted">Several customers matched. Choose the right one (customers are never combined automatically):</span>
              {q.candidates.map((c) => (
                <Button key={c.id} size="sm" variant="secondary" loading={pending} onClick={() => run(() => setQuotationCustomerAction({ id: q.id, contactId: c.id }), { success: "Customer linked" })}>
                  {c.name}{c.email ? ` (${c.email})` : ""}
                </Button>
              ))}
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
            <CustomerPicker clientId={q.clientId} value={customer} onChange={setCustomer} id="qa-customer" label="Find a customer" />
            <Button size="sm" disabled={!customer} loading={pending} onClick={() => customer && run(() => setQuotationCustomerAction({ id: q.id, contactId: customer.id }), { success: "Customer linked" })}>Link</Button>
          </div>
        </section>
      )}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-navy">Add a note</h3>
        <Textarea aria-label="Note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        <Button size="sm" variant="secondary" disabled={!note} loading={pending} onClick={() => run(() => addQuotationNoteAction({ id: q.id, clientId: q.clientId, note }), { success: "Note added", onDone: () => setNote("") })}>Save note</Button>
      </section>

      <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} loading={pending} onClick={() => run(() => rescoreQuotationsAction({ clientId: q.clientId, ids: [q.id] }), { success: "Score and eligibility recalculated" })}>Recalculate score and eligibility</Button>
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}
