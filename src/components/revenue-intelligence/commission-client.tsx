"use client";

import { useState } from "react";
import { Calculator, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { addOperatingCostAction, createAgreementAction, endAgreementAction, recordSettlementAction, syncCommissionAction } from "@/lib/actions/revenue-intelligence";
import { formatMoney, parseGbpToPence, parsePercentToBps } from "@/lib/revenue/money";
import { COST_CATEGORY_LABELS } from "@/lib/revenue/labels";
import { useAction } from "./use-action";

export function SyncCommissionButton({ clientId, month }: { clientId: string; month: string }) {
  const { run, pending } = useAction();
  return (
    <Button size="sm" variant="secondary" icon={<Calculator className="size-4" />} loading={pending}
      onClick={() => run(() => syncCommissionAction({ clientId, month }), { success: (d) => (d.added ? `${d.added} ledger entries added` : "Ledger already up to date") })}>
      Calculate commission and charges
    </Button>
  );
}

export function PrintButton() {
  return <Button size="sm" variant="ghost" icon={<Printer className="size-4" />} onClick={() => window.print()}>Print</Button>;
}

export function SettlementForm({ clientId, today }: { clientId: string; today: string }) {
  const [kind, setKind] = useState<"received" | "credit" | "write_off" | "invoiced" | "correction">("received");
  const [amount, setAmount] = useState("");
  const [on, setOn] = useState(today);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const { run, pending, error, setError } = useAction();
  const parsed = parseGbpToPence(amount, { allowNegative: kind === "correction" || kind === "invoiced" });
  const labels = { received: "Money received from the client", credit: "Credit to the client", write_off: "Write-off", invoiced: "Invoiced (memo only — no invoice is created)", correction: "Correction" };
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      if (!parsed.ok || !parsed.pence) { setError("Enter the amount in pounds."); return; }
      if (kind !== "received" && kind !== "invoiced" && !note) { setError("Give a reason."); return; }
      setConfirm(true);
    }}>
      <Field id="sf-kind" label="Entry" required><Select id="sf-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>{Object.entries(labels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <Field id="sf-amount" label="Amount (£)" required><Input id="sf-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!parsed.ok} /></Field>
      <Field id="sf-on" label="Date" required><Input id="sf-on" type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      <Field id="sf-ref" label="Reference" hint="A receipt reference can be recorded only once."><Input id="sf-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} /></Field>
      <Field id="sf-note" label="Note" className="sm:col-span-2"><Textarea id="sf-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2">{error}</p>}
      <div className="sm:col-span-2"><Button type="submit" loading={pending}>Record entry</Button></div>
      <ConfirmDialog open={confirm} title="Record this ledger entry?" confirmLabel="Record" loading={pending}
        description={`${labels[kind]}: ${parsed.ok && parsed.pence ? formatMoney(parsed.pence) : ""} on ${on}. Ledger entries can't be edited or deleted; mistakes are fixed with a correction. No money is moved and nothing is sent.`}
        onCancel={() => setConfirm(false)}
        onConfirm={() => run(() => recordSettlementAction({ clientId, kind, amountPence: parsed.ok && parsed.pence ? parsed.pence : 0, on, reference: reference || null, note: note || null }), {
          success: "Entry recorded", onDone: () => { setConfirm(false); setAmount(""); setReference(""); setNote(""); },
        })} />
    </form>
  );
}

export function AgreementForm({ clientId, today, suggestedFrom }: { clientId: string; today: string; suggestedFrom: string }) {
  const [from, setFrom] = useState(suggestedFrom);
  const [pct, setPct] = useState("10");
  const [monthly, setMonthly] = useState("0");
  const [setup, setSetup] = useState("0");
  const [basis, setBasis] = useState<"amount_received" | "net_of_vat">("amount_received");
  const [vat, setVat] = useState("20");
  const [excluded, setExcluded] = useState("");
  const [minPay, setMinPay] = useState("0");
  const [windowDays, setWindowDays] = useState("180");
  const [refundPolicy, setRefundPolicy] = useState<"proportional" | "none">("proportional");
  const [terms, setTerms] = useState("30");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const { run, pending, error, setError } = useAction();
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      const bps = parsePercentToBps(pct);
      const vatBps = parsePercentToBps(vat);
      const m = parseGbpToPence(monthly); const s = parseGbpToPence(setup); const mp = parseGbpToPence(minPay);
      if (bps === null) { setError("Commission must be a percentage up to 50%, with at most two decimal places."); return; }
      if (vatBps === null) { setError("Enter the VAT rate as a percentage."); return; }
      if (!m.ok || !s.ok || !mp.ok) { setError("Enter charges in pounds."); return; }
      run(() => createAgreementAction({
        clientId, effectiveFrom: from, effectiveTo: null, commissionBps: bps, monthlyChargePence: m.pence ?? 0, setupChargePence: s.pence ?? 0, commissionBasis: basis,
        vatRateBps: vatBps, excludedServices: excluded.split(",").map((x) => x.trim()).filter(Boolean), minQualifyingPaymentPence: mp.pence ?? 0,
        attributionWindowDays: Number(windowDays), refundPolicy, paymentTermsDays: Number(terms), reference: reference || null, notes: notes || null,
      }), { success: "Agreement version saved" });
    }}>
      <Field id="af-from" label="Starts" required hint="End the current version first if dates would overlap."><Input id="af-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field id="af-pct" label="Commission (%)" required hint="Stored exactly as basis points (10% = 1,000)."><Input id="af-pct" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
      <Field id="af-basis" label="Commission on"><Select id="af-basis" value={basis} onChange={(e) => setBasis(e.target.value as typeof basis)}><option value="amount_received">Amount received</option><option value="net_of_vat">Amount received, excluding VAT</option></Select></Field>
      {basis === "net_of_vat" && <Field id="af-vat" label="VAT rate (%)"><Input id="af-vat" inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} /></Field>}
      <Field id="af-monthly" label="Monthly running charge (£)"><Input id="af-monthly" inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} /></Field>
      <Field id="af-setup" label="Setup charge (£)"><Input id="af-setup" inputMode="decimal" value={setup} onChange={(e) => setSetup(e.target.value)} /></Field>
      <Field id="af-min" label="Minimum qualifying payment (£)"><Input id="af-min" inputMode="decimal" value={minPay} onChange={(e) => setMinPay(e.target.value)} /></Field>
      <Field id="af-window" label="Attribution window (days)"><Input id="af-window" type="number" min={1} max={1825} value={windowDays} onChange={(e) => setWindowDays(e.target.value)} /></Field>
      <Field id="af-refund" label="Refunds"><Select id="af-refund" value={refundPolicy} onChange={(e) => setRefundPolicy(e.target.value as typeof refundPolicy)}><option value="proportional">Reduce commission proportionally</option><option value="none">Don&apos;t adjust commission</option></Select></Field>
      <Field id="af-terms" label="Payment terms (days)"><Input id="af-terms" type="number" min={0} max={180} value={terms} onChange={(e) => setTerms(e.target.value)} /></Field>
      <Field id="af-excluded" label="Excluded services" hint="Comma-separated."><Input id="af-excluded" value={excluded} onChange={(e) => setExcluded(e.target.value)} /></Field>
      <Field id="af-ref" label="Agreement reference"><Input id="af-ref" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} /></Field>
      <Field id="af-notes" label="Terms and notes" className="sm:col-span-2 lg:col-span-3"><Textarea id="af-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2 lg:col-span-3">{error}</p>}
      <div className="sm:col-span-2 lg:col-span-3"><Button type="submit" loading={pending} disabled={from < "2000-01-01" || !today}>Save as a new version</Button></div>
    </form>
  );
}

export function EndAgreementButton({ id, today }: { id: string; today: string }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(today);
  const { run, pending } = useAction();
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Set end date</Button>
      <ConfirmDialog open={open} title="End this agreement version?" confirmLabel="Save end date" loading={pending}
        description="A used agreement can't end before the last date it was applied. Its terms stay fixed; start a new version for new terms."
        onCancel={() => setOpen(false)} onConfirm={() => run(() => endAgreementAction({ id, effectiveTo: to }), { success: "End date saved", onDone: () => setOpen(false) })}>
        <Field id={`end-${id}`} label="Last day" required><Input id={`end-${id}`} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </ConfirmDialog>
    </>
  );
}

export function OperatingCostForm({ clients, today }: { clients: { id: string; name: string }[]; today: string }) {
  const [category, setCategory] = useState<"make" | "brevo" | "sms" | "ai" | "hosting" | "other">("make");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [on, setOn] = useState(today);
  const [estimated, setEstimated] = useState(false);
  const [clientId, setClientId] = useState("");
  const { run, pending, error, setError } = useAction();
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      const p = parseGbpToPence(amount);
      if (!p.ok || p.pence === null) { setError("Enter the amount in pounds."); return; }
      run(() => addOperatingCostAction({ category, description, amountPence: p.pence ?? 0, incurredOn: on, estimated, clientId: clientId || null }), { success: "Cost recorded", onDone: () => { setDescription(""); setAmount(""); } });
    }}>
      <Field id="oc-cat" label="Category" required><Select id="oc-cat" value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>{Object.entries(COST_CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <Field id="oc-desc" label="Description" required><Input id="oc-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} /></Field>
      <Field id="oc-amount" label="Amount (£)" required><Input id="oc-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field id="oc-on" label="Date" required><Input id="oc-on" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      <Field id="oc-client" label="For a client"><Select id="oc-client" value={clientId} onChange={(e) => setClientId(e.target.value)}><option value="">Shared cost</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={estimated} onChange={(e) => setEstimated(e.target.checked)} />This is an estimate</label>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2 lg:col-span-3">{error}</p>}
      <div className="sm:col-span-2 lg:col-span-3"><Button type="submit" loading={pending} disabled={!description}>Record cost</Button></div>
    </form>
  );
}
