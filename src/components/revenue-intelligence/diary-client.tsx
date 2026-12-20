"use client";

import Papa from "papaparse";
import { useState } from "react";
import { CalendarPlus, FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import {
  cancelSlotAction, claimSlotAction, createSlotsAction, markReleasedAction, queueReleaseAction, reopenSlotAction, updateClaimAction, waitlistAddAction,
} from "@/lib/actions/revenue-intelligence";
import { parseGbpToPence } from "@/lib/revenue/money";
import { parseUkDate } from "@/lib/contacts/normalise";
import { CustomerPicker } from "./quotation-client";
import { useAction } from "./use-action";
import { humanise } from "./shared";

const minutesBetween = (a: string, b: string) => {
  const [ah, am] = a.split(":").map(Number);
  const [bh, bm] = b.split(":").map(Number);
  return bh * 60 + bm - (ah * 60 + am);
};

/** Add availability: one slot, several places, or a repeating series. */
export function NewSlotForm({ clients, today }: { clients: { id: string; name: string }[]; today: string }) {
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [service, setService] = useState("");
  const [date, setDate] = useState(today);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("11:00");
  const [places, setPlaces] = useState("1");
  const [engineer, setEngineer] = useState("");
  const [area, setArea] = useState("");
  const [postcode, setPostcode] = useState("");
  const [notice, setNotice] = useState("24");
  const [hold, setHold] = useState("120");
  const [value, setValue] = useState("");
  const [repeat, setRepeat] = useState<"none" | "daily" | "weekly" | "fortnightly">("none");
  const [occurrences, setOccurrences] = useState("4");
  const [notes, setNotes] = useState("");
  const { run, pending, error, setError } = useAction();
  const duration = minutesBetween(start, end);
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => {
      e.preventDefault();
      const v = parseGbpToPence(value);
      if (!v.ok) { setError("Enter the estimated value in pounds, or leave it blank."); return; }
      if (duration <= 0) { setError("The end time must be after the start time."); return; }
      run(() => createSlotsAction({
        clientId, repeat, occurrences: repeat === "none" ? 1 : Number(occurrences),
        slot: {
          service_category: service, slot_date: date, start_time: start, end_time: end, duration_minutes: duration, slots_total: Number(places),
          engineer: engineer || undefined, service_area: area.split(/[,\s]+/).filter(Boolean), postcode: postcode || undefined,
          min_notice_hours: Number(notice), hold_minutes: Number(hold), estimated_value_pence: v.pence, notes: notes || undefined,
        },
      }), { success: (d) => `${d.ids.length} availability slot${d.ids.length === 1 ? "" : "s"} added` });
    }}>
      <Field id="ns-client" label="Client" required><Select id="ns-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field id="ns-service" label="Service" required><Input id="ns-service" value={service} onChange={(e) => setService(e.target.value)} placeholder="e.g. Boiler service" required maxLength={120} /></Field>
      <Field id="ns-date" label="Date" required><Input id="ns-date" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
      <Field id="ns-places" label="Places" required hint="How many customers can be booked."><Input id="ns-places" type="number" min={1} max={100} value={places} onChange={(e) => setPlaces(e.target.value)} /></Field>
      <Field id="ns-start" label="Start" required><Input id="ns-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      <Field id="ns-end" label="End" required hint={duration > 0 ? `${duration} minutes` : "Must be after the start"}><Input id="ns-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      <Field id="ns-engineer" label="Engineer"><Input id="ns-engineer" value={engineer} onChange={(e) => setEngineer(e.target.value)} maxLength={120} /></Field>
      <Field id="ns-area" label="Areas covered" hint="Postcode areas or districts, e.g. LS6 LS7. No distances are calculated."><Input id="ns-area" value={area} onChange={(e) => setArea(e.target.value)} /></Field>
      <Field id="ns-postcode" label="Base postcode"><Input id="ns-postcode" value={postcode} onChange={(e) => setPostcode(e.target.value.toUpperCase())} maxLength={10} /></Field>
      <Field id="ns-notice" label="Minimum notice (hours)"><Input id="ns-notice" type="number" min={0} max={720} value={notice} onChange={(e) => setNotice(e.target.value)} /></Field>
      <Field id="ns-hold" label="Hold length (minutes)" hint="A hold is never a booking."><Input id="ns-hold" type="number" min={5} max={10080} value={hold} onChange={(e) => setHold(e.target.value)} /></Field>
      <Field id="ns-value" label="Estimated value per job (£)" hint="An estimate, never revenue."><Input id="ns-value" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
      <Field id="ns-repeat" label="Repeat"><Select id="ns-repeat" value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}><option value="none">Doesn&apos;t repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option></Select></Field>
      {repeat !== "none" && <Field id="ns-occ" label="Number of times" hint="Up to 26."><Input id="ns-occ" type="number" min={2} max={26} value={occurrences} onChange={(e) => setOccurrences(e.target.value)} /></Field>}
      <Field id="ns-notes" label="Notes" className="sm:col-span-2"><Textarea id="ns-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
      {error && <p role="alert" className="text-sm text-[#b42318] sm:col-span-2 lg:col-span-4">{error}</p>}
      <div className="sm:col-span-2 lg:col-span-4"><Button type="submit" icon={<CalendarPlus className="size-4" />} loading={pending} disabled={!clientId || !service}>Add availability</Button></div>
    </form>
  );
}

/** CSV import of availability: date, start, end, service, places, engineer, areas, notes. Each row goes through the same checks as manual entry. */
export function SlotCsvImport({ clients, today }: { clients: { id: string; name: string }[]; today: string }) {
  const [clientId, setClientId] = useState(clients[0]?.id ?? "");
  const [rows, setRows] = useState<{ ok: boolean; line: number; slot?: Record<string, unknown>; problem?: string }[]>([]);
  const [progress, setProgress] = useState<{ done: number; failed: { line: number; message: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);

  function onFile(file: File | undefined) {
    setRows([]); setProgress(null);
    if (!file) return;
    file.text().then((text) => {
      const res = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim().toLowerCase() });
      const farFuture = new Date("2199-12-31T00:00:00Z");
      setRows((res.data ?? []).slice(0, 200).map((r, i) => {
        const line = i + 2;
        const d = parseUkDate(r.date ?? "", farFuture);
        const start = (r.start ?? r["start time"] ?? "").trim().slice(0, 5);
        const end = (r.end ?? r["end time"] ?? "").trim().slice(0, 5);
        const service = (r.service ?? r["service category"] ?? "").trim();
        if (!d.ok || !d.value) return { ok: false, line, problem: "Date not recognised" };
        if (d.value < today) return { ok: false, line, problem: "Date is in the past" };
        if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || minutesBetween(start, end) <= 0) return { ok: false, line, problem: "Start and end must be times like 09:00, with the end later" };
        if (!service) return { ok: false, line, problem: "Service missing" };
        const places = Number.parseInt(r.places ?? r.slots ?? "1", 10);
        return {
          ok: true, line,
          slot: {
            service_category: service.slice(0, 120), slot_date: d.value, start_time: start, end_time: end, duration_minutes: minutesBetween(start, end),
            slots_total: Number.isFinite(places) && places >= 1 && places <= 100 ? places : 1, engineer: (r.engineer ?? "").trim().slice(0, 120) || undefined,
            service_area: (r.areas ?? r.area ?? "").split(/[,\s]+/).filter(Boolean).slice(0, 100), min_notice_hours: 24, hold_minutes: 120,
            notes: (r.notes ?? "").trim().slice(0, 2000) || undefined,
          },
        };
      }));
    }).catch(() => setRows([]));
  }

  async function importAll() {
    setBusy(true);
    const failed: { line: number; message: string }[] = [];
    let done = 0;
    for (const r of rows.filter((x) => x.ok)) {
      const res = await createSlotsAction({ clientId, slot: r.slot, repeat: "none", occurrences: 1 });
      if (res.ok) done++; else failed.push({ line: r.line, message: res.message });
      setProgress({ done, failed: [...failed] });
    }
    setBusy(false);
  }

  const good = rows.filter((r) => r.ok).length;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Columns: <code>date</code>, <code>start</code>, <code>end</code>, <code>service</code>, and optionally <code>places</code>, <code>engineer</code>, <code>areas</code>, <code>notes</code>. Up to 200 rows; UK dates.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="sc-client" label="Client" required><Select id="sc-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field id="sc-file" label="CSV file" required>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-line-strong bg-canvas px-3 py-2.5 text-sm font-semibold text-navy hover:bg-ice">
            <FileUp className="size-4" aria-hidden />Choose a file<input id="sc-file" type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
        </Field>
      </div>
      {rows.length > 0 && (
        <>
          <p className="flex flex-wrap gap-2"><Badge tone="teal">{good} ready</Badge>{rows.length - good > 0 && <Badge tone="rose">{rows.length - good} with problems</Badge>}</p>
          <ul className="max-h-40 overflow-y-auto text-xs text-[#b42318]">{rows.filter((r) => !r.ok).map((r) => <li key={r.line}>Row {r.line}: {r.problem}</li>)}</ul>
          <Button onClick={() => void importAll()} loading={busy} disabled={good === 0 || !clientId}>Add {good} availability slots</Button>
        </>
      )}
      {progress && (
        <div className="text-sm" aria-live="polite">
          <p>{progress.done} added{progress.failed.length ? `, ${progress.failed.length} not added` : ""}.</p>
          <ul className="text-xs text-[#b42318]">{progress.failed.map((f) => <li key={f.line}>Row {f.line}: {f.message}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

export interface ShortlistEntry { contactId: string; firstName: string | null; score: number; reasons: string[]; location: string; channels: { email: boolean; sms: boolean }; excludedReason: string | null }

/** Matching shortlist with staged releases, holds and the waiting list. */
export function SlotWorkspace({ slot, shortlist, claims, releases, canEdit }: {
  slot: { id: string; clientId: string; status: string; total: number; held: number; confirmed: number };
  shortlist: ShortlistEntry[];
  claims: { id: string; name: string; kind: string; status: string; expiresAt: string | null; contactId: string }[];
  releases: { id: string; releaseNo: number; size: number; status: string; releasedAt: string | null }[];
  canEdit: boolean;
}) {
  const eligible = shortlist.filter((s) => !s.excludedReason);
  const excluded = shortlist.filter((s) => s.excludedReason);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [multiplier, setMultiplier] = useState("3");
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reopenNote, setReopenNote] = useState("");
  const { run, pending, error } = useAction();
  const remaining = Math.max(0, slot.total - slot.held - slot.confirmed);
  const open = slot.status === "open";
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-navy">Appointments ({slot.confirmed} booked, {slot.held} on hold, {remaining} free)</h2>
        {claims.length === 0 ? <p className="text-sm text-muted">No holds or bookings yet.</p> : (
          <ul className="divide-y divide-line rounded-2xl border border-line">
            {claims.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span><span className="font-semibold text-navy">{c.name}</span> <Badge tone={c.status === "confirmed" ? "teal" : c.status === "held" ? "amber" : "slate"}>{c.status === "held" ? "On hold (not a booking)" : c.status === "confirmed" ? "Booked" : c.status.replace("_", " ")}</Badge>
                  {c.status === "held" && c.expiresAt && <span className="ml-1 text-xs text-muted">until {new Date(c.expiresAt).toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })}</span>}
                </span>
                {canEdit && (
                  <span className="flex flex-wrap gap-1.5">
                    {c.status === "held" && <>
                      <Button size="sm" variant="success" loading={pending} onClick={() => run(() => claimSlotAction({ slotId: slot.id, contactId: c.contactId, kind: "booking", note: "Confirmed with the customer" }), { success: "Booking confirmed" })}>Confirm booking</Button>
                      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => updateClaimAction({ claimId: c.id, slotId: slot.id, status: "released", note: null }), { success: "Hold released" })}>Release</Button>
                    </>}
                    {c.status === "confirmed" && <>
                      <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => updateClaimAction({ claimId: c.id, slotId: slot.id, status: "completed", note: null }), { success: "Marked as completed" })}>Completed</Button>
                      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => updateClaimAction({ claimId: c.id, slotId: slot.id, status: "no_show", note: null }), { success: "Marked as no-show" })}>No-show</Button>
                      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => updateClaimAction({ claimId: c.id, slotId: slot.id, status: "cancelled", note: "Cancelled" }), { success: "Booking cancelled" })}>Cancel</Button>
                    </>}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEdit && open && remaining > 0 && (
          <div className="grid gap-2 rounded-2xl border border-line p-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
            <CustomerPicker clientId={slot.clientId} value={customer} onChange={setCustomer} id="sw-customer" label="Hold or book for a customer" />
            <Button size="sm" variant="secondary" disabled={!customer} loading={pending} onClick={() => customer && run(() => claimSlotAction({ slotId: slot.id, contactId: customer.id, kind: "hold", note: null }), { success: "Place held", onDone: () => setCustomer(null) })}>Hold</Button>
            <Button size="sm" disabled={!customer} loading={pending} onClick={() => customer && run(() => claimSlotAction({ slotId: slot.id, contactId: customer.id, kind: "booking", note: "Confirmed with the customer" }), { success: "Booked", onDone: () => setCustomer(null) })}>Book (confirmed)</Button>
            <Button size="sm" variant="ghost" disabled={!customer} loading={pending} onClick={() => customer && run(() => waitlistAddAction({ slotId: slot.id, contactId: customer.id }), { success: "Added to the waiting list", onDone: () => setCustomer(null) })}>Waiting list</Button>
            <p className="text-xs text-muted sm:col-span-4">Book only once the customer has confirmed with a person. Interest from a message is never a booking.</p>
          </div>
        )}
        {canEdit && slot.status === "filled" && (
          <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-line p-3">
            <p className="w-full text-sm text-muted">This slot is full: releases have stopped and won&apos;t restart on their own. If a place has been freed, you can re-open it.</p>
            <Input aria-label="Reason for re-opening" placeholder="Reason" value={reopenNote} onChange={(e) => setReopenNote(e.target.value)} className="min-w-0 flex-1" />
            <Button size="sm" variant="secondary" disabled={!reopenNote} loading={pending} onClick={() => run(() => reopenSlotAction({ slotId: slot.id, note: reopenNote }), { success: "Re-opened" })}>Re-open</Button>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-navy">Suggested customers ({eligible.length})</h2>
        <p className="text-sm text-muted">Ranked from recorded facts. Locations come from postcode areas only — no distances are invented; a missing postcode is shown for manual review. Staged groups are capped at free places × the multiplier.</p>
        {eligible.length === 0 ? <p className="text-sm text-muted">No eligible customers found for this slot.</p> : (
          <ul className="divide-y divide-line rounded-2xl border border-line">
            {eligible.map((s) => (
              <li key={s.contactId} className="flex items-start gap-3 px-3 py-2 text-sm">
                {canEdit && open && <input type="checkbox" className="mt-1" aria-label={`Choose ${s.firstName ?? "customer"}`} checked={picked.has(s.contactId)} onChange={() => toggle(s.contactId)} />}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-navy">{s.firstName ?? "Customer"}</span><Badge tone="blue" dot={false}>Score {s.score}</Badge><Badge tone={s.location.includes("manual review") ? "amber" : "slate"}>{s.location}</Badge>
                    {s.channels.email && <Badge tone="teal" dot={false}>Email</Badge>}{s.channels.sms && <Badge tone="teal" dot={false}>Text</Badge>}</div>
                  <p className="text-xs text-muted">{s.reasons.join(" · ")}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
        {canEdit && open && eligible.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs font-semibold text-muted">Group size multiplier
              <select value={multiplier} onChange={(e) => setMultiplier(e.target.value)} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm">{[1, 2, 3, 4, 5].map((m) => <option key={m} value={m}>{m}× free places</option>)}</select>
            </label>
            <Button size="sm" disabled={picked.size === 0} loading={pending} onClick={() => run(() => queueReleaseAction({ slotId: slot.id, contactIds: [...picked], multiplier: Number(multiplier) }), {
              success: (d) => `${d.queued} queued for the next group${d.skipped ? `, ${d.skipped} skipped` : ""}`, onDone: () => setPicked(new Set()),
            })}>Queue group ({picked.size})</Button>
          </div>
        )}
        {excluded.length > 0 && (
          <details className="rounded-2xl border border-line p-3 text-sm">
            <summary className="cursor-pointer font-semibold text-navy">Excluded ({excluded.length})</summary>
            <ul className="mt-2 space-y-1 text-xs text-muted">{excluded.map((s) => <li key={s.contactId}>{s.firstName ?? "Customer"}: {humanise(s.excludedReason ?? "")}</li>)}</ul>
          </details>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-navy">Staged groups</h2>
        {releases.length === 0 ? <p className="text-sm text-muted">No groups queued.</p> : (
          <ul className="divide-y divide-line rounded-2xl border border-line">
            {releases.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>Group {r.releaseNo} · {r.size} customers <Badge tone={r.status === "released" ? "teal" : r.status === "cancelled" ? "slate" : "amber"}>{r.status === "pending" ? "Waiting" : r.status === "released" ? "Released" : "Cancelled"}</Badge></span>
                {canEdit && r.status === "pending" && open && (
                  <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => markReleasedAction({ releaseId: r.id, slotId: slot.id }), { success: "Marked as released" })}>Mark as released</Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">Marking a group as released records it; messages go out only through an approved campaign. When the slot fills, waiting groups are cancelled automatically.</p>
      </section>

      {canEdit && (slot.status === "open" || slot.status === "filled") && (
        <section>
          <Button variant="danger" size="sm" onClick={() => setCancelOpen(true)}>Cancel this availability</Button>
          <ConfirmDialog open={cancelOpen} title="Cancel this availability?" confirmLabel="Cancel availability" confirmVariant="danger" loading={pending} confirmDisabled={!reason}
            description="Holds are released and waiting groups are cancelled. Confirmed bookings must be moved or cancelled first."
            onCancel={() => setCancelOpen(false)} onConfirm={() => run(() => cancelSlotAction({ slotId: slot.id, reason }), { success: "Availability cancelled", onDone: () => setCancelOpen(false) })}>
            <Field id="cancel-reason" label="Reason" required><Input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
          </ConfirmDialog>
        </section>
      )}
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
    </div>
  );
}
