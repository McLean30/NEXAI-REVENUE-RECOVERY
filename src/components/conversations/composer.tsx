"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Send, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { gatewaySummary, needsFreshCheck } from "@/lib/sms/gateway-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { approveReplyAction, discardDraftAction, personalisedDraftAction, recheckPhoneAction, saveDraftAction, sendReplyLiveAction, simulateReplyAction, type DraftState } from "@/lib/actions/conversations";
import type { LiveState, ReplyDraft, Thread } from "@/lib/data/conversations";
import { analyseSms } from "@/lib/sms/segments";
import { useRouter } from "next/navigation";

type Channel = "email" | "sms";
const key = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/**
 * Reply composer. Drafts autosave (versioned: a second tab can't silently
 * overwrite). Recipient, sender and thread come from the record and can't be
 * typed. Any edit withdraws approval. The final button is "Simulate reply":
 * real sending is switched off and nothing leaves the system.
 */
export function Composer({ thread, canEdit, inject, live }: { thread: Thread; canEdit: boolean; inject: { text: string; nonce: number } | null; live?: LiveState | null }) {
  const router = useRouter();
  const { toast } = useToast();
  const initial: ReplyDraft | null = thread.draft;
  const lastInbound = [...thread.messages].reverse().find((m) => m.direction === "inbound");
  const [channel, setChannel] = useState<Channel>(initial?.channel ?? (lastInbound?.channel ?? "email"));
  const [subject, setSubject] = useState(initial?.subject ?? (thread.subject ? (thread.subject.startsWith("Re:") ? thread.subject : `Re: ${thread.subject}`) : "Re: your enquiry"));
  const [body, setBody] = useState(initial?.body ?? "");
  const [draft, setDraft] = useState<DraftState | null>(initial ? { id: initial.id, version: initial.version, status: initial.status, channel: initial.channel, toAddress: initial.toAddress, senderIdentity: initial.senderIdentity, updatedAt: initial.updatedAt } : null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingChannel, setPendingChannel] = useState<Channel | null>(null);
  const [source, setSource] = useState<"operator" | "atlas_suggestion">(initial?.source === "atlas_suggestion" ? "atlas_suggestion" : "operator");
  const sendKey = useRef<string | null>(null);
  const dirty = useRef(false);
  // Saves run one at a time against the latest saved version. Autosave timers and the
  // Save button used to start overlapping saves from a stale version (0 for a new draft),
  // so the second save was refused as a conflict with the first, from the same tab.
  // A conflict with another tab or device is still refused by the server.
  const latest = useRef({ draft, body, subject, source, channel });
  latest.current = { draft, body, subject, source, channel };
  const inflight = useRef<Promise<DraftState | null> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const perm = thread.permission[channel];

  // An Atlas suggestion arrives as a new nonce: adopt it during render, then autosave.
  const [seenNonce, setSeenNonce] = useState(inject?.nonce ?? 0);
  if (inject && inject.nonce !== seenNonce) { setSeenNonce(inject.nonce); setBody(inject.text); setSource("atlas_suggestion"); }
  useEffect(() => {
    if (!seenNonce) return;
    dirty.current = true; schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seenNonce]);

  async function save(confirmChannelChange = false, ch?: Channel): Promise<DraftState | null> {
    if (!canEdit) return null;
    while (inflight.current) await inflight.current.catch(() => null);
    const run = (async () => {
      const cur = latest.current;
      const useChannel = ch ?? cur.channel;
      setSaving("saving"); setError(null);
      const sent = { body: cur.body, subject: cur.subject };
      const r = await saveDraftAction({ conversationId: thread.id, expectedVersion: cur.draft?.version ?? 0, channel: useChannel, subject: useChannel === "email" ? sent.subject : null, body: sent.body, source: cur.source, confirmChannelChange });
      if (!r.ok) { setSaving("error"); setError(r.message); return null; }
      // Edits made while this save was in flight are still unsaved.
      dirty.current = latest.current.body !== sent.body || latest.current.subject !== sent.subject;
      latest.current = { ...latest.current, draft: r.data };
      setDraft(r.data); setSaving(dirty.current ? "idle" : "saved"); sendKey.current = null;
      return r.data;
    })();
    inflight.current = run;
    try { return await run; } finally { if (inflight.current === run) inflight.current = null; }
  }
  /** Greeting, verified first name and sign-off around the person's own words (checked; never sent until approved). */
  async function personalise() {
    setBusy(true); setError(null);
    const r = await personalisedDraftAction({ conversationId: thread.id, channel, core: body });
    setBusy(false);
    if (!r.ok) { setError(r.message); return; }
    if (r.data.status !== "draft_for_review") { setError(`Not personalised: ${r.data.reason ?? "needs review"}`); return; }
    setBody(r.data.draft); dirty.current = true; setSaving("idle"); schedule();
    toast({ tone: "success", title: r.data.provider === "nrr14" ? "Personalised with NRR 14: check every word" : "Personalised from the customer's verified record" });
  }
  function schedule() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { if (dirty.current) void save().then(() => { if (dirty.current) schedule(); }); }, 1200);
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function changeChannel(next: Channel) {
    if (next === channel) return;
    if (draft) setPendingChannel(next); else { setChannel(next); }
  }
  async function confirmChannel() {
    const next = pendingChannel!; setPendingChannel(null); setChannel(next);
    const d = await save(true, next);
    if (d) toast({ tone: "success", title: `Switched to ${next === "sms" ? "SMS" : "email"}. Permissions checked again.` });
  }

  async function approve() {
    setBusy(true);
    if (timer.current) clearTimeout(timer.current);
    const d = dirty.current || !latest.current.draft ? await save() : (inflight.current ? await save() : latest.current.draft);
    if (!d) { setBusy(false); return; }
    const r = await approveReplyAction({ draftId: d.id, version: d.version, conversationId: thread.id });
    setBusy(false);
    if (!r.ok) { setError(r.message); toast({ tone: "error", title: r.message }); return; }
    setDraft(r.data); sendKey.current = key(); toast({ tone: "success", title: `Approved version ${r.data.version}.` });
  }
  async function simulate() {
    if (!draft || draft.status !== "approved") return;
    if (!sendKey.current) sendKey.current = key();
    setBusy(true);
    const r = await simulateReplyAction({ draftId: draft.id, version: draft.version, conversationId: thread.id, idempotencyKey: sendKey.current });
    setBusy(false);
    if (!r.ok) { setError(r.message); toast({ tone: "error", title: r.message }); router.refresh(); return; }
    toast({ tone: "success", title: r.data.duplicate ? "Already recorded." : "Reply simulated. Nothing was sent." });
    setDraft(null); setBody(""); setSaving("idle"); sendKey.current = null; router.refresh();
  }
  async function sendLive() {
    if (!draft || draft.status !== "approved") return;
    if (!sendKey.current) sendKey.current = key();
    setBusy(true);
    const r = await sendReplyLiveAction({ draftId: draft.id, version: draft.version, conversationId: thread.id, channel, idempotencyKey: sendKey.current });
    setBusy(false);
    if (!r.ok) { setError(r.message); toast({ tone: "error", title: r.message }); router.refresh(); return; }
    const s = r.data.status;
    const title = s === "accepted" ? "Sent. The provider accepted it (delivery is confirmed separately)." : s === "blocked" ? `Not sent: ${r.data.reason}` : s === "uncertain" ? "Outcome uncertain: it will NOT be resent. An owner must check and reconcile it." : s === "failed" ? `Not sent: ${r.data.reason}` : `Status: ${s}`;
    toast({ tone: s === "accepted" ? "success" : "error", title });
    if (s !== "blocked") { setDraft(null); setBody(""); setSaving("idle"); }
    sendKey.current = null; router.refresh();
  }
  const [phone, setPhone] = useState(live?.presend ?? null);
  async function recheck() {
    setBusy(true);
    const r = await recheckPhoneAction();
    setBusy(false);
    if (!r.ok) { toast({ tone: "error", title: r.message }); return; }
    setPhone((r.data.state as typeof phone) ?? { ok: r.data.ok, reason: r.data.reason });
    toast({ tone: r.data.ok ? "success" : "error", title: r.data.ok ? "Phone connected and ready (this check is good for 10 minutes)." : gatewaySummary(r.data.state ?? { ok: false, reason: r.data.reason }) });
  }
  async function discard() {
    if (!draft) { setBody(""); return; }
    const r = await discardDraftAction({ draftId: draft.id, conversationId: thread.id });
    if (!r.ok) { toast({ tone: "error", title: r.message }); return; }
    setDraft(null); setBody(""); setSaving("idle"); router.refresh();
  }

  const sms = channel === "sms" ? analyseSms(body) : null;
  const approved = draft?.status === "approved" && !dirty.current;
  const to = draft?.channel === channel ? draft.toAddress : channel === "email" ? thread.customer.email : thread.customer.mobile;
  if (!canEdit) return <p className="text-sm text-muted">Your access to this client is read-only.</p>;
  return (
    <section aria-labelledby="reply-h" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="reply-h" className="text-[15px] font-semibold text-navy">Reply</h2>
        <fieldset className="flex gap-1 rounded-xl border border-line p-1" aria-label="Channel">
          {(["email", "sms"] as Channel[]).map((c) => (
            <label key={c} className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm font-semibold ${channel === c ? "bg-navy text-white" : "text-muted"}`}>
              <input type="radio" className="sr-only" name="channel" value={c} checked={channel === c} onChange={() => changeChannel(c)} />{c === "email" ? "Email" : "SMS"}
            </label>
          ))}
        </fieldset>
      </div>
      <dl className="grid gap-x-4 gap-y-1 rounded-xl bg-ice/60 p-3 text-xs sm:grid-cols-2">
        <div><dt className="inline font-semibold text-navy">To: </dt><dd className="inline break-all">{to ?? "No address on record"} <span className="text-muted">(from the customer record)</span></dd></div>
        <div><dt className="inline font-semibold text-navy">From: </dt><dd className="inline break-all">{draft?.channel === channel ? draft.senderIdentity : channel === "email" ? "The client's reply mailbox" : "The client's texting device"}</dd></div>
        <div><dt className="inline font-semibold text-navy">Client: </dt><dd className="inline">{thread.clientName}</dd></div>
        <div><dt className="inline font-semibold text-navy">Campaign: </dt><dd className="inline">{thread.originCampaign?.name ?? thread.originSmsCampaign?.name ?? thread.lead?.campaignName ?? "—"}</dd></div>
        {channel === "email" && <div className="sm:col-span-2"><dt className="inline font-semibold text-navy">Thread: </dt><dd className="inline">replies in the same email thread{lastInbound?.emailMessageId ? "" : " (original message id not captured yet)"}</dd></div>}
      </dl>
      {channel === "email" && live?.email.available && lastInbound?.channel === "email" && !lastInbound.providerMessageId && (
        <p role="note" className="rounded-xl bg-canvas p-3 text-sm text-muted" data-testid="original-missing">
          This customer&apos;s email was captured without a Microsoft 365 message id (before immutable ids, or the id was missing), so a live reply can&apos;t be threaded to it
          and won&apos;t be sent. NRR never sends a new email instead. Use &quot;Simulate reply&quot; and answer from Outlook, or wait for the customer&apos;s next email.</p>
      )}
      {!perm.ok && <ul role="alert" className="list-disc rounded-xl bg-[#fde8e6] p-3 pl-7 text-sm text-[#9f1c13]">{perm.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {channel === "email" && (
        <label className="block text-sm font-semibold text-navy">Subject
          <input className="mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm font-normal" value={subject} maxLength={200}
            onChange={(e) => { setSubject(e.target.value); dirty.current = true; setSaving("idle"); schedule(); }} />
        </label>
      )}
      <label className="block text-sm font-semibold text-navy">Message
        <textarea className="mt-1 block min-h-40 w-full rounded-xl border border-line px-3 py-2 text-sm font-normal leading-relaxed" value={body} maxLength={channel === "sms" ? 918 : 5000}
          onChange={(e) => { setBody(e.target.value); dirty.current = true; setSaving("idle"); schedule(); }} aria-describedby="draft-status" />
      </label>
      <p id="draft-status" className="flex flex-wrap gap-x-3 text-xs text-muted" role="status">
        <span>{saving === "saving" ? "Saving…" : saving === "saved" ? `Draft saved (version ${draft?.version})` : saving === "error" ? "Not saved" : draft ? `Draft version ${draft.version}` : "Not saved yet"}</span>
        {source === "atlas_suggestion" && <span>Started from an Atlas suggestion: check every word.</span>}
        {sms && <span>{sms.characters} characters · {sms.segments} part{sms.segments === 1 ? "" : "s"} ({sms.encoding})</span>}
        {draft?.status === "approved" && <span className="font-semibold text-teal-700">Approved version {draft.version}</span>}
      </p>
      {error && <p role="alert" className="text-sm text-[#b42318]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void save()} disabled={busy}>Save draft</Button>
        <Button variant="secondary" icon={<Sparkles className="size-4" />} disabled={busy || !body.trim()} onClick={personalise} data-testid="personalise">Personalise</Button>
        <Button variant="secondary" icon={<CheckCircle2 className="size-4" />} loading={busy && !approved} disabled={busy || !body.trim() || approved} onClick={approve}>Approve this version</Button>
        {live?.[channel].available && <Button icon={<Send className="size-4" />} loading={busy && approved} disabled={busy || !approved || !perm.ok || (channel === "sms" && !phone?.ok && !needsFreshCheck(phone))} onClick={sendLive}>Send reply</Button>}
        <Button variant={live?.[channel].available ? "secondary" : "primary"} icon={<Send className="size-4" />} loading={busy && approved} disabled={busy || !approved || !perm.ok} onClick={simulate}>Simulate reply</Button>
        <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={discard} disabled={busy}>Discard</Button>
      </div>
      {channel === "sms" && (phone || live?.sms.available) && (
        <div className={`rounded-xl p-3 text-sm ${phone?.ok ? "bg-teal-50 text-teal-900" : "bg-amber-50 text-amber-900"}`} role="status">
          <p>{phone ? gatewaySummary(phone) : "No pre-send check yet."}</p>
          {!phone?.ok && needsFreshCheck(phone) && <p className="mt-1 text-xs">Sending checks the phone (NRR 09C) first, and sends only if it&apos;s connected and ready.</p>}
          <Button className="mt-2" size="sm" variant="secondary" loading={busy} onClick={recheck}>Recheck phone (NRR 09C)</Button>
        </div>
      )}
      {live?.[channel].available
        ? <p className="text-xs text-muted">&quot;Send reply&quot; sends this exact approved version by {channel === "email" ? "Microsoft 365 in the same email thread" : "SMS through Textbee"}. Everything is checked again immediately before sending; an uncertain result is never resent automatically.</p>
        : <details className="text-xs text-muted"><summary className="cursor-pointer">Real sending is switched off. &quot;Simulate reply&quot; records the reply as simulated; nothing is emailed or texted.</summary>
            {live && <ul className="mt-1 list-disc pl-5">{live[channel].reasons.map((r) => <li key={r}>{r}</li>)}</ul>}</details>}
      <p className="text-xs text-muted">A new customer message or any edit withdraws approval.</p>
      <ConfirmDialog open={pendingChannel !== null} title={`Switch this reply to ${pendingChannel === "sms" ? "SMS" : "email"}?`}
        description="The recipient changes to the customer's recorded address for that channel, and permission to contact them on it is checked again. Any approval is withdrawn."
        confirmLabel="Switch channel" onConfirm={confirmChannel} onCancel={() => setPendingChannel(null)} />
    </section>
  );
}
