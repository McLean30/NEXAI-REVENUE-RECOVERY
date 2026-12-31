"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Bot, Check, ChevronDown, ClipboardCheck, Handshake, Sparkles, StickyNote } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAction } from "@/components/revenue-intelligence/use-action";
import {
  addNoteAction, clearReviewAction, confirmHandoverAction, deliverHandoverAction, correctClassificationAction, handoverEventAction, markConversationAction, prepareHandoverAction,
  recordFactAction, reminderAction, runAssistAction, setTemplateAction, suggestHandoverAction, updateConversationAction,
} from "@/lib/actions/conversations";
import type { AssistOutput } from "@/lib/conversations/assist";
import { CLASSIFICATIONS, CLASSIFICATION_LABELS, isClassification } from "@/lib/conversations/classification";
import type { LiveState, Thread } from "@/lib/data/conversations";
import { Composer } from "./composer";

const card = "rounded-2xl border border-line bg-surface p-4 shadow-card";
const input = "block w-full rounded-xl border border-line px-3 py-2 text-sm";
const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

/** The interactive side of a thread: actions, reply, Atlas, qualification, handover, notes. */
export function ThreadWorkspace({ thread, canEdit, isAdmin, now, live }: { thread: Thread; canEdit: boolean; isAdmin: boolean; now: string; live?: LiveState | null }) {
  const [inject, setInject] = useState<{ text: string; nonce: number } | null>(null);
  return (
    <div className="space-y-4">
      <div id="reply" className={card}><Composer thread={thread} canEdit={canEdit} inject={inject} live={live} /></div>
      <div id="assist" className={card}><AssistPanel thread={thread} canEdit={canEdit} atlasMake={!!live?.atlasMake} onUse={(text) => setInject({ text, nonce: Date.now() })} /></div>
      <div id="qualify" className={card}><QualificationPanel thread={thread} canEdit={canEdit} /></div>
      <div id="handover" className={card}><HandoverPanel thread={thread} canEdit={canEdit} now={now} handoverLive={!!live?.handover} /></div>
      <div id="notes" className={card}><NotesPanel thread={thread} canEdit={canEdit} isAdmin={isAdmin} now={now} /></div>
    </div>
  );
}

const section = "group rounded-2xl border border-line bg-surface shadow-card";
const summary = "flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-[15px] font-semibold text-navy [&::-webkit-details-marker]:hidden";

/** A compact secondary panel (customer details, Atlas, qualification, handover, notes): one tap to open. */
function Secondary({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <details id={id} className={section}>
      <summary className={summary}>
        <span className="min-w-0"><span className="block">{title}</span>{hint && <span className="block truncate text-xs font-normal text-muted">{hint}</span>}</span>
        <ChevronDown aria-hidden className="size-5 shrink-0 text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-line p-4">{children}</div>
    </details>
  );
}

/**
 * The inbox thread: the customer's messages first, the reply composer directly below them,
 * then compact secondary panels. On wide screens the panels sit in a right-hand column; it is
 * one render positioned by the grid (no duplicated panels or state).
 */
export function ThreadInbox({ thread, canEdit, isAdmin, now, live, messages, details }: {
  thread: Thread; canEdit: boolean; isAdmin: boolean; now: string; live?: LiveState | null; messages: ReactNode; details: ReactNode;
}) {
  const [inject, setInject] = useState<{ text: string; nonce: number } | null>(null);
  const qualified = thread.qualificationStatus?.replace(/_/g, " ");
  return (
    <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_24rem] 2xl:items-start">
      <div className="min-w-0 space-y-4">
        {messages}
        <div id="reply" className={card}><Composer thread={thread} canEdit={canEdit} inject={inject} live={live} /></div>
      </div>
      <aside aria-label="Customer, qualification, handover and notes" className="min-w-0 space-y-2 2xl:col-start-2 2xl:row-start-1">
        <Secondary id="customer" title="Customer and actions" hint={[thread.customer.email, thread.customer.mobile].filter(Boolean).join(" · ") || undefined}>{details}</Secondary>
        <Secondary id="assist" title="Atlas assistance" hint="Suggested reply and missing facts (you approve every word)">
          <AssistPanel thread={thread} canEdit={canEdit} atlasMake={!!live?.atlasMake} onUse={(text) => { setInject({ text, nonce: Date.now() }); document.getElementById("reply")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} />
        </Secondary>
        <Secondary id="qualify" title="Qualification" hint={qualified ? `Status: ${qualified}` : undefined}><QualificationPanel thread={thread} canEdit={canEdit} /></Secondary>
        <Secondary id="handover" title={`Handover to ${thread.clientName}`} hint={`Status: ${thread.handoverStatus.replace(/_/g, " ")}`}>
          <HandoverPanel thread={thread} canEdit={canEdit} now={now} handoverLive={!!live?.handover} />
        </Secondary>
        <Secondary id="notes" title="Internal notes and reminders" hint={thread.notes.length ? `${thread.notes.length} note${thread.notes.length === 1 ? "" : "s"}` : undefined}>
          <NotesPanel thread={thread} canEdit={canEdit} isAdmin={isAdmin} now={now} />
        </Secondary>
      </aside>
    </div>
  );
}

// -------------------------------------------------------------------- thread actions
export function ThreadActions({ thread, canEdit, isAdmin }: { thread: Thread; canEdit: boolean; isAdmin: boolean }) {
  const { run, pending } = useAction();
  const [note, setNote] = useState("");
  const patch = (p: Record<string, unknown>, msg: string) => run(() => updateConversationAction({ id: thread.id, patch: p }), { success: msg });
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => markConversationAction({ id: thread.id, read: thread.unread }), { success: thread.unread ? "Marked read" : "Marked unread" })}>
        {thread.unread ? "Mark read" : "Mark unread"}
      </Button>
      {canEdit && (
        <>
          <label className="text-xs font-semibold text-muted">Owner
            <select className={`${input} mt-1 w-44`} value={thread.ownerId ?? ""} onChange={(e) => patch({ owner_id: e.target.value || null }, "Owner updated")}>
              <option value="">Unassigned</option>{thread.staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
            </select></label>
          <label className="text-xs font-semibold text-muted">Priority
            <select className={`${input} mt-1 w-32`} value={thread.priority} onChange={(e) => patch({ priority: e.target.value }, "Priority updated")}>
              {["urgent", "high", "normal", "low"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </select></label>
          <label className="text-xs font-semibold text-muted">Status
            <select className={`${input} mt-1 w-32`} value={thread.status} onChange={(e) => patch({ status: e.target.value }, "Status updated")}>
              <option value="open">Open</option><option value="snoozed">Snoozed</option><option value="closed">Closed</option>
            </select></label>
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); const v = (new FormData(e.currentTarget).get("next") as string) ?? ""; patch({ next_action: v }, "Next action saved"); }}>
            <label className="text-xs font-semibold text-muted">Next action<input name="next" className={`${input} mt-1 w-56`} defaultValue={thread.nextAction ?? ""} maxLength={300} /></label>
            <Button size="sm" variant="ghost" type="submit">Save</Button>
          </form>
        </>
      )}
      {isAdmin && thread.needsReview && (
        <form className="flex w-full flex-wrap items-end gap-2 rounded-xl bg-[#fde8e6] p-3" onSubmit={(e) => { e.preventDefault(); run(() => clearReviewAction({ id: thread.id, note }), { success: "Review cleared" }); }}>
          <label className="min-w-0 flex-1 text-xs font-semibold text-[#9f1c13]">How was it handled? (owner/admin)
            <input className={`${input} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} minLength={3} required /></label>
          <Button size="sm" variant="danger" type="submit" loading={pending}>Clear review</Button>
        </form>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- Atlas
function AssistPanel({ thread, canEdit, onUse, atlasMake }: { thread: Thread; canEdit: boolean; onUse: (text: string) => void; atlasMake: boolean }) {
  const { run, pending } = useAction();
  const [out, setOut] = useState<AssistOutput | null>((thread.lastAssist?.output as AssistOutput) ?? null);
  const [reason, setReason] = useState("");
  const [cls, setCls] = useState<string>(thread.lead?.classification ?? "");
  const stale = !!out && thread.lastAssist?.basedOnMessageId !== null && thread.messages.filter((m) => m.direction === "inbound").at(-1)?.id !== thread.lastAssist?.basedOnMessageId;
  const ask = (mode: "local" | "mock_agent" | "make") => run(() => runAssistAction({ conversationId: thread.id, mode }), { onDone: setOut, refresh: false });
  return (
    <section aria-labelledby="atlas-h" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="atlas-h" className="flex items-center gap-2 text-[15px] font-semibold text-navy"><Bot className="size-4" aria-hidden />Atlas assistance</h2>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" loading={pending} icon={<Sparkles className="size-4" />} onClick={() => ask("local")}>Ask (local rules)</Button>
          <Button size="sm" variant="ghost" loading={pending} onClick={() => ask("mock_agent")}>Ask (mock agent)</Button>
          {atlasMake && <Button size="sm" variant="secondary" loading={pending} onClick={() => ask("make")}>Ask Atlas AI (NRR 10)</Button>}
        </div>
      </div>
      <p className="text-xs text-muted">Advice only. Atlas uses this client&apos;s published knowledge and this conversation; it never sends, books, changes opt-outs or money. Check everything.</p>
      {!out ? <p className="text-sm text-muted">No assistance yet for this conversation.</p> : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={out.source === "local_rules" ? "slate" : "violet"}>Source: {out.source === "local_rules" ? "local rules" : out.source === "make_agent" ? "Atlas AI (NRR 10)" : "mock agent"}</Badge>
            <Badge tone={out.buying_intent === "high" ? "teal" : "slate"}>Intent: {out.buying_intent}</Badge>
            <Badge tone={out.urgency === "emergency" ? "rose" : out.urgency === "urgent" ? "amber" : "slate"}>Urgency: {out.urgency}</Badge>
            {out.handover_ready ? <Badge tone="teal">Ready to hand over</Badge> : <Badge tone="slate">Not ready to hand over</Badge>}
            {stale && <Badge tone="amber">A newer message has arrived: ask again</Badge>}
          </div>
          <p className="font-semibold text-navy">{out.summary}</p>
          {out.warnings.length > 0 && <ul role="alert" className="list-disc rounded-xl bg-amber-50 p-3 pl-7 text-amber-900">{out.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          <details><summary className="cursor-pointer font-semibold text-navy">Evidence ({out.evidence.length})</summary>
            <ul className="mt-1 space-y-1">{out.evidence.map((e, i) => <li key={i} className="rounded-lg bg-ice/60 px-2 py-1 text-xs">&ldquo;{e.quote}&rdquo;</li>)}</ul></details>
          <div className="rounded-xl border border-line p-3">
            <p><span className="font-semibold text-navy">Suggested classification:</span> {out.classification.label} <span className="text-muted">(NRR 04: {out.classification.nrr04}; confidence {out.classification.confidence})</span></p>
            {out.classification.human_only && <p className="text-xs text-[#9f1c13]">Safety, complaint and opt-out cases are always handled by a person.</p>}
            {canEdit && thread.lead && (
              <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (!isClassification(cls)) return;
                run(() => correctClassificationAction({ replyId: thread.lead!.id, conversationId: thread.id, to: cls, reason: reason || "Accepted Atlas suggestion", fromSuggestion: cls === out.classification.suggested && !reason }), { success: "Classification updated" }); }}>
                <label className="text-xs font-semibold text-muted">Classification
                  <select className={`${input} mt-1 w-52`} value={cls} onChange={(e) => setCls(e.target.value)}>
                    {CLASSIFICATIONS.map((c) => <option key={c} value={c}>{CLASSIFICATION_LABELS[c]}{c === out.classification.suggested ? " (suggested)" : ""}</option>)}
                  </select></label>
                <label className="min-w-40 flex-1 text-xs font-semibold text-muted">Reason (needed to override)<input className={`${input} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></label>
                <Button size="sm" variant="secondary" type="submit" disabled={cls === (thread.lead.classification ?? "")}>Save</Button>
              </form>
            )}
            {thread.classificationHistory.length > 0 && <p className="mt-2 text-xs text-muted">History: {thread.classificationHistory.map((h) => `${h.from ?? "none"} → ${h.to} (${h.reason})`).join("; ")}</p>}
          </div>
          {out.missing_facts.length > 0 && <p><span className="font-semibold text-navy">Missing:</span> {out.missing_facts.join(", ")}</p>}
          {out.next_question && <p><span className="font-semibold text-navy">Next question:</span> {out.next_question}</p>}
          {out.objections.length > 0 && <p><span className="font-semibold text-navy">Objections:</span> {out.objections.join(", ")}</p>}
          <p><span className="font-semibold text-navy">Next step:</span> {out.next_step}</p>
          {out.suggested_reply ? (
            <div className="rounded-xl bg-ice/60 p-3">
              <p className="mb-1 text-xs font-semibold text-navy">Suggested reply ({out.reply_channel === "sms" ? "SMS" : "email"})</p>
              <p className="whitespace-pre-wrap">{out.suggested_reply}</p>
              {canEdit && <Button className="mt-2" size="sm" variant="secondary" onClick={() => onUse(out.suggested_reply!)}>Use in reply (you still edit and approve)</Button>}
            </div>
          ) : <p className="text-muted">No reply suggested.</p>}
          {out.suggested_facts.some((f) => !thread.facts.some((x) => x.key === f.key)) && canEdit && (
            <div>
              <p className="text-xs font-semibold text-navy">Details the customer gave (not verified)</p>
              <ul className="mt-1 space-y-1">{out.suggested_facts.filter((f) => !thread.facts.some((x) => x.key === f.key)).map((f) => (
                <li key={f.key} className="flex flex-wrap items-center gap-2 text-xs"><span className="font-semibold">{f.key.replace(/_/g, " ")}:</span> {f.value}
                  <Button size="sm" variant="ghost" onClick={() => run(() => recordFactAction({ conversationId: thread.id, key: f.key, value: f.value, valueDate: f.valueDate ?? null, source: "customer_statement", messageId: isUuid(f.messageId) ? f.messageId : null }), { success: "Recorded as the customer's statement" })}>Record</Button></li>))}</ul>
            </div>
          )}
          {out.sources.length > 0 && <p className="text-xs text-muted">Sources: {out.sources.map((s) => s.title).join(", ")}</p>}
          {out.uncertainty.length > 0 && <ul className="list-disc pl-5 text-xs text-muted">{out.uncertainty.map((u) => <li key={u}>{u}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

// -------------------------------------------------------------------- qualification
function QualificationPanel({ thread, canEdit }: { thread: Thread; canEdit: boolean }) {
  const { run, pending } = useAction();
  const tpl = thread.templates.find((t) => t.id === thread.templateId) ?? null;
  const fact = (key: string, source: "customer_statement" | "operator_verified") => thread.facts.find((f) => f.key === key && f.source === source);
  return (
    <section aria-labelledby="qual-h" className="space-y-3">
      <h2 id="qual-h" className="flex items-center gap-2 text-[15px] font-semibold text-navy"><ClipboardCheck className="size-4" aria-hidden />Qualification</h2>
      <label className="block text-xs font-semibold text-muted">Checklist
        <select className={`${input} mt-1`} value={thread.templateId ?? ""} disabled={!canEdit || pending}
          onChange={(e) => e.target.value && run(() => setTemplateAction({ conversationId: thread.id, templateId: e.target.value }), { success: "Checklist set" })}>
          <option value="">Choose a checklist…</option>{thread.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
      {tpl && (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {tpl.fields.map((f) => {
            const said = fact(f.key, "customer_statement"); const verified = fact(f.key, "operator_verified");
            return (
              <li key={f.key} className="p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-navy">{f.label}</span>{f.required && <span className="text-xs text-muted">required</span>}
                  {verified ? <Badge tone="teal">Verified</Badge> : said ? <Badge tone="amber">Customer said</Badge> : <Badge tone="slate">Missing</Badge>}
                </div>
                {said && <p className="text-xs text-muted">Customer said: {said.value}</p>}
                {verified && <p className="text-xs text-teal-800">Verified: {verified.value}</p>}
                {canEdit && (
                  <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => {
                    e.preventDefault(); const fd = new FormData(e.currentTarget); const v = String(fd.get("v") ?? ""); const src = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "verified" ? "operator_verified" : "customer_statement";
                    run(() => recordFactAction({ conversationId: thread.id, key: f.key, value: v, valueDate: null, source: src }), { success: "Saved" });
                  }}>
                    <input name="v" aria-label={`${f.label} value`} className={`${input} min-w-0 flex-1`} defaultValue={verified?.value ?? said?.value ?? ""} maxLength={500} />
                    <Button size="sm" variant="ghost" type="submit" value="said">Customer said</Button>
                    <Button size="sm" variant="secondary" type="submit" value="verified" icon={<Check className="size-4" />}>Verified</Button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {thread.readiness && (
        <div className={`rounded-xl p-3 text-sm ${thread.readiness.ready ? "bg-teal-50 text-teal-900" : "bg-ice/60"}`} role="status">
          {thread.readiness.ready ? "Ready to hand over." : "Not ready to hand over."}
          {thread.readiness.missing.length > 0 && <p className="text-xs">Missing: {thread.readiness.missing.join(", ")}</p>}
          {thread.readiness.blockers.length > 0 && <p className="text-xs">Blocked: {thread.readiness.blockers.join("; ")}</p>}
        </div>
      )}
    </section>
  );
}

// -------------------------------------------------------------------- handover
function HandoverPanel({ thread, canEdit, now, handoverLive }: { thread: Thread; canEdit: boolean; now: string; handoverLive: boolean }) {
  const { run, pending } = useAction();
  const h = thread.handover;
  const [summary, setSummary] = useState(h?.summary ?? "");
  const [details, setDetails] = useState<Record<string, string>>(h?.details ?? {});
  const [caveats, setCaveats] = useState(h?.caveats ?? "");
  const [callback, setCallback] = useState(h?.callbackRequested ?? false);
  const [confirm, setConfirm] = useState(false);
  const [jobDesc, setJobDesc] = useState("");
  const [jobValue, setJobValue] = useState("");
  const active = h && h.status !== "draft" && h.status !== "cancelled";
  const overdue = h?.clientUpdateDueAt && h.clientUpdateDueAt < now && ["dispatched", "acknowledged", "assigned"].includes(h.status);
  return (
    <section aria-labelledby="hand-h" className="space-y-3">
      <h2 id="hand-h" className="flex items-center gap-2 text-[15px] font-semibold text-navy"><Handshake className="size-4" aria-hidden />Handover to {thread.clientName}</h2>
      {active ? (
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap gap-2"><Badge tone="teal">{h.status.replace(/_/g, " ")}</Badge><Badge tone="slate">Dispatch: simulated ({h.dispatchAttempts})</Badge>
            {overdue && <Badge tone="amber">Client update overdue</Badge>}</div>
          <p className="whitespace-pre-wrap rounded-xl bg-ice/60 p-3">{h.summary}</p>
          <p className="text-xs text-muted">Sent to (simulated): {h.destinationEmail} · confirmed {dt(h.confirmedAt)}{h.clientUpdateDueAt ? ` · client update due ${dt(h.clientUpdateDueAt)}` : ""}</p>
          {h.jobId && <p className="text-sm">Job: <Link className="font-semibold text-brand underline" href={`/revenue-intelligence/jobs/${h.jobId}`}>open the job</Link> (revenue counts only once a payment is verified)</p>}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {["dispatched"].includes(h.status) && <Button size="sm" variant="secondary" onClick={() => run(() => handoverEventAction({ handoverId: h.id, conversationId: thread.id, event: "acknowledged" }), { success: "Recorded" })}>Client acknowledged</Button>}
              {!h.jobId && (
                <form className="flex w-full flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const pence = jobValue ? Math.round(Number(jobValue) * 100) : null;
                  run(() => handoverEventAction({ handoverId: h.id, conversationId: thread.id, event: "job_created", payload: { description: jobDesc, ...(pence !== null && Number.isFinite(pence) ? { estimated_value_pence: String(pence) } : {}) } }), { success: "Job created" }); }}>
                  <label className="min-w-40 flex-1 text-xs font-semibold text-muted">Job description<input className={`${input} mt-1`} value={jobDesc} onChange={(e) => setJobDesc(e.target.value)} maxLength={500} /></label>
                  <label className="w-32 text-xs font-semibold text-muted">Estimate (£)<input className={`${input} mt-1`} inputMode="decimal" value={jobValue} onChange={(e) => setJobValue(e.target.value)} /></label>
                  <Button size="sm" type="submit" loading={pending}>Record job</Button>
                </form>
              )}
              {handoverLive && <Button size="sm" onClick={() => run(() => deliverHandoverAction({ handoverId: h.id, conversationId: thread.id }), { success: (d) => d.status === "accepted" ? "Delivered to the client's verified address" : `Delivery ${d.status}: ${d.reason ?? ""}` })}>Deliver to client</Button>}
              <Button size="sm" variant="ghost" onClick={() => run(() => handoverEventAction({ handoverId: h.id, conversationId: thread.id, event: "completed", payload: { note: "Completed" } }), { success: "Recorded" })}>Completed</Button>
              <Button size="sm" variant="ghost" onClick={() => run(() => handoverEventAction({ handoverId: h.id, conversationId: thread.id, event: "lost", payload: { note: "Client reported lost" } }), { success: "Recorded" })}>Lost</Button>
            </div>
          )}
          {h.events.length > 0 && <ol className="list-decimal pl-5 text-xs text-muted">{h.events.map((e, i) => <li key={i}>{e.event.replace(/_/g, " ")} · {dt(e.at)}</li>)}</ol>}
        </div>
      ) : !canEdit ? <p className="text-sm text-muted">Not handed over.</p> : (
        <div className="space-y-2 text-sm">
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => suggestHandoverAction({ conversationId: thread.id }), {
            refresh: false, onDone: (d) => { setSummary(d.summary); setDetails(d.details); setCaveats(d.caveats.join(" ")); setCallback(d.callbackRequested); } })}>Fill from the conversation</Button>
          <label className="block text-xs font-semibold text-muted">Client-facing summary (edit freely; no internal notes)
            <textarea className={`${input} mt-1 min-h-24`} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={2000} /></label>
          {Object.keys(details).length > 0 && (
            <ul className="space-y-1 rounded-xl border border-line p-2 text-xs">{Object.entries(details).map(([k, v]) => (
              <li key={k} className="flex items-center gap-2"><span className="w-28 shrink-0 font-semibold">{k.replace(/_/g, " ")}</span><span className="min-w-0 flex-1 break-words">{v}</span>
                <button type="button" className="text-muted underline" onClick={() => { const n = { ...details }; delete n[k]; setDetails(n); }}>Remove</button></li>))}</ul>
          )}
          <label className="block text-xs font-semibold text-muted">Caveats<input className={`${input} mt-1`} value={caveats} onChange={(e) => setCaveats(e.target.value)} maxLength={1000} /></label>
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={callback} onChange={(e) => setCallback(e.target.checked)} />Customer asked for a call back</label>
          <p className="text-xs text-muted">Goes only to {thread.clientName}&apos;s approved address. Dispatch is simulated: nothing is sent.</p>
          <Button size="sm" variant="secondary" disabled={summary.trim().length < 10} loading={pending}
            onClick={() => run(() => prepareHandoverAction({ conversationId: thread.id, summary, details, callback, caveats }), { success: "Handover saved for review" })}>Save handover for review</Button>
          {h?.status === "draft" && (
            <div className="rounded-xl border border-line p-3">
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5 size-4" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
                <span>I&apos;ve checked the summary and details are correct and the minimum needed, and the customer is happy to be contacted by {thread.clientName}.</span></label>
              {!thread.readiness?.ready && <p className="mt-1 text-xs text-[#9f1c13]">Not ready: {[...(thread.readiness?.missing ?? []), ...(thread.readiness?.blockers ?? [])].join("; ")}</p>}
              <Button className="mt-2" size="sm" disabled={!confirm || !thread.readiness?.ready} loading={pending}
                onClick={() => run(() => confirmHandoverAction({ handoverId: h.id, conversationId: thread.id, confirm: true }), { success: "Handed over (simulated)" })}>Hand over (simulated)</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// -------------------------------------------------------------------- notes and reminders
function NotesPanel({ thread, canEdit, isAdmin, now }: { thread: Thread; canEdit: boolean; isAdmin: boolean; now: string }) {
  const { run, pending } = useAction();
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const [rem, setRem] = useState("");
  void isAdmin;
  return (
    <section aria-labelledby="notes-h" className="space-y-3">
      <h2 id="notes-h" className="flex items-center gap-2 text-[15px] font-semibold text-navy"><StickyNote className="size-4" aria-hidden />Internal notes and reminders</h2>
      <p className="text-xs text-muted">Notes are internal: they are never added to a reply or a handover.</p>
      <ul className="space-y-2">{thread.notes.map((n) => <li key={n.id} className="rounded-xl bg-amber-50/70 p-2 text-sm"><p className="whitespace-pre-wrap">{n.body}</p><p className="text-xs text-muted">{dt(n.createdAt)}</p></li>)}</ul>
      {canEdit && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(() => addNoteAction({ id: thread.id, body: note }), { success: "Note added", onDone: () => setNote("") }); }}>
          <label className="sr-only" htmlFor="note-in">New note</label>
          <input id="note-in" className={`${input} min-w-0 flex-1`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder="Add an internal note" />
          <Button size="sm" type="submit" variant="secondary" disabled={!note.trim()} loading={pending}>Add</Button>
        </form>
      )}
      <ul className="space-y-1">{thread.reminders.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
          <span className={r.doneAt ? "text-muted line-through" : r.dueAt < now ? "font-semibold text-[#9f1c13]" : ""}>{dt(r.dueAt)} · {r.note}</span>
          {canEdit && !r.doneAt && <Button size="sm" variant="ghost" onClick={() => run(() => reminderAction({ id: thread.id, reminderId: r.id, dueAt: null, note: r.note, done: true }), { success: "Done" })}>Done</Button>}
        </li>))}</ul>
      {canEdit && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (!due) return;
          run(() => reminderAction({ id: thread.id, reminderId: null, dueAt: new Date(due).toISOString(), note: rem || "Follow up", done: false }), { success: "Reminder set", onDone: () => { setDue(""); setRem(""); } }); }}>
          <label className="text-xs font-semibold text-muted">Remind me<input type="datetime-local" className={`${input} mt-1`} value={due} onChange={(e) => setDue(e.target.value)} required /></label>
          <label className="min-w-32 flex-1 text-xs font-semibold text-muted">About<input className={`${input} mt-1`} value={rem} onChange={(e) => setRem(e.target.value)} maxLength={300} placeholder="Call back" /></label>
          <Button size="sm" type="submit" variant="secondary">Set reminder</Button>
        </form>
      )}
    </section>
  );
}
