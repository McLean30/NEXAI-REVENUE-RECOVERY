"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Circle, CircleDot, Loader2, Lock, MailCheck, RefreshCw, Send, ShieldCheck, XCircle } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { formatDateTime, formatNumber } from "@/lib/format";
import {
  approveCampaignSendAction, getCampaignDeliveryAction, refreshCampaignStatusAction, revokeCampaignApprovalAction,
} from "@/lib/actions/campaign-delivery";
import type { DeliveryStep, DeliveryView } from "@/lib/campaigns/delivery";

/** Must match LIVE_DRAFT_CONFIRMATION / SEND_CONFIRMATION in src/lib/campaigns/delivery.ts. */
const LIVE_DRAFT_CONFIRMATION = "create-live-brevo-draft";
const SEND_CONFIRMATION = "send-approved-campaign";
const CLIENT_TIMEOUT_MS = 65_000;

const STEP_ICON: Record<DeliveryStep["state"], ReactNode> = {
  done: <CheckCircle2 className="size-4 text-teal-700" aria-hidden />,
  current: <CircleDot className="size-4 text-brand" aria-hidden />,
  blocked: <Lock className="size-4 text-[#b4540a]" aria-hidden />,
  todo: <Circle className="size-4 text-muted" aria-hidden />,
};
const SEND_LABEL: Record<string, [string, Tone]> = {
  sending: ["Sending…", "amber"], sent: ["Sent", "teal"], failed: ["Not sent (Brevo refused)", "rose"], uncertain: ["Send not confirmed: check Brevo", "rose"],
};

type Panel = "none" | "draft" | "approve" | "send";

/**
 * Live client campaign: Draft → Review → Sync audience → Create Brevo draft →
 * Final approval → Send → Track results. Owner/admin only for every action;
 * everyone else sees the status. Nothing is sent without the final approval,
 * the typed recipient count and the server's sending switch.
 */
export function LiveCampaignDelivery({ campaignId, editing, dirty }: { campaignId: string; editing: boolean; dirty: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [view, setView] = useState<DeliveryView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>("none");
  const [busy, setBusy] = useState<null | "draft" | "approve" | "revoke" | "refresh" | "send">(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [checks, setChecks] = useState({ content: false, audience: false, sender: false, replyTo: false });
  const [ackExisting, setAckExisting] = useState(false);
  const [typed, setTyped] = useState("");
  const inFlight = useRef(false);
  const [, startTransition] = useTransition();
  const ids = { typed: useId(), ack: useId() };

  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    getCampaignDeliveryAction(campaignId).then((r) => {
      if (cancelled) return;
      if (r.ok) { setView(r.data); setLoadError(null); } else { setView(null); setLoadError(r.message); }
    }).catch(() => { if (!cancelled) setLoadError("The delivery status couldn't be loaded. Check your connection and refresh."); });
    return () => { cancelled = true; };
  }, [campaignId, reload]);

  const after = async () => { setReload((n) => n + 1); startTransition(() => router.refresh()); };
  const resetPanel = () => { setPanel("none"); setChecks({ content: false, audience: false, sender: false, replyTo: false }); setTyped(""); setAckExisting(false); };

  async function post(path: string, body: unknown): Promise<Record<string, unknown> | null> {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS), cache: "no-store" });
    try { return (await res.json()) as Record<string, unknown>; } catch { return null; }
  }

  async function run(kind: NonNullable<typeof busy>, task: () => Promise<void>) {
    if (inFlight.current) return; // ignore repeated clicks
    inFlight.current = true;
    setBusy(kind);
    setProblems([]);
    try { await task(); } finally { inFlight.current = false; setBusy(null); }
  }

  const createDraft = () => run("draft", async () => {
    try {
      const r = await post("/api/campaigns/live-draft", {
        campaign_id: campaignId, confirmation: LIVE_DRAFT_CONFIRMATION, acknowledge_existing: ackExisting,
        confirmations: { content_reviewed: checks.content, audience_reviewed: checks.audience, sender_confirmed: checks.sender },
      });
      if (r?.ok && r.outcome === "created") {
        toast({ tone: r.verified ? "success" : "info", title: `Brevo draft ${String(r.brevoCampaignId)} created (not sent)`,
          description: r.verified ? "Verified in Brevo: sender, Reply-To, list and subject match." : "Created, but not verified in Brevo yet. Check Brevo status before approving." });
        setProblems((r.problems as string[]) ?? []);
        resetPanel();
      } else if (r?.ok && r.outcome === "blocked") {
        toast({ tone: "error", title: "NRR 03 blocked the draft", description: "Nothing was created in Brevo." });
        setProblems((r.reasons as string[]) ?? []);
      } else {
        toast({ tone: "error", title: r?.draftMayExist ? "Outcome uncertain: check Brevo" : "No Brevo draft created", description: String(r?.message ?? "The request failed.") });
        setProblems((r?.detail as string[]) ?? []);
      }
    } catch {
      toast({ tone: "error", title: "Outcome uncertain: check Brevo", description: "The request didn't complete. A draft may exist in Brevo; check it before trying again." });
    }
    await after();
  });

  const approve = () => run("approve", async () => {
    if (!view?.approvalFingerprint) return;
    const r = await approveCampaignSendAction({ campaignId, fingerprint: view.approvalFingerprint, reviewed: { content: checks.content, audience: checks.audience, sender: checks.sender, replyTo: checks.replyTo } });
    if (r.ok) { toast({ tone: "success", title: "Approved for sending", description: "Any change to the campaign, audience or sender withdraws this approval." }); resetPanel(); }
    else { toast({ tone: "error", title: "Not approved", description: r.message }); setProblems(r.detail ?? []); }
    await after();
  });

  const revoke = () => run("revoke", async () => {
    const r = await revokeCampaignApprovalAction(campaignId);
    toast(r.ok ? { tone: "success", title: "Approval withdrawn" } : { tone: "error", title: "Couldn't withdraw", description: r.message });
    await after();
  });

  const refresh = () => run("refresh", async () => {
    const r = await refreshCampaignStatusAction(campaignId);
    if (r.ok) toast({ tone: "success", title: `Brevo status: ${r.data.brevoStatus}`, description: r.data.sendStatus ? `Send recorded as ${r.data.sendStatus}.` : undefined });
    else { toast({ tone: "error", title: "Brevo not checked", description: r.message }); setProblems(r.detail ?? []); }
    await after();
  });

  const send = () => run("send", async () => {
    if (!view?.approvalFingerprint || !view.draft?.recipients) return;
    try {
      const r = await post("/api/campaigns/send", { campaign_id: campaignId, confirmation: SEND_CONFIRMATION, approval_fingerprint: view.approvalFingerprint, confirm_recipients: Number(typed) });
      if (r?.ok) { toast({ tone: "success", title: "Campaign sent by Brevo", description: `${formatNumber(Number(r.recipients))} recipients. Replies appear in Replies & Leads.` }); resetPanel(); }
      else { toast({ tone: "error", title: r?.outcome === "uncertain" ? "Send not confirmed" : "Not sent", description: String(r?.message ?? "The request failed.") }); setProblems((r?.detail as string[]) ?? []); }
    } catch {
      toast({ tone: "error", title: "Send not confirmed", description: "The request didn't complete. Use Check Brevo status before doing anything else." });
    }
    await after();
  });

  if (loadError) {
    return (
      <Card data-testid="live-delivery"><CardHeader title="Live campaign: prepare and send" icon={<MailCheck className="size-[18px]" />} />
        <CardBody><p className="text-sm text-muted">{loadError}</p></CardBody></Card>
    );
  }
  if (!view) return <Card data-testid="live-delivery"><CardBody><p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Loading delivery status…</p></CardBody></Card>;

  const v = view;
  const locked = editing || dirty;
  const sendState = v.send ? SEND_LABEL[v.send.status] : null;
  const canCreate = v.canManage && !locked && v.steps.find((s) => s.key === "brevo")?.state === "current" && v.send?.status !== "sent";
  const canApprove = v.canManage && !locked && !!v.approvalFingerprint && !v.approval?.current && v.send?.status !== "sent";
  const canSend = v.canManage && !locked && !!v.approvalFingerprint && !!v.approval?.current && v.sendingEnabled && !v.send?.status?.match(/sending|sent|uncertain/);
  const allChecked = checks.content && checks.audience && checks.sender && (panel !== "approve" || checks.replyTo);
  const check = (k: keyof typeof checks, label: string) => (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 accent-[var(--color-brand)]" checked={checks[k]} onChange={(e) => setChecks((c) => ({ ...c, [k]: e.target.checked }))} />
      <span>{label}</span>
    </label>
  );

  return (
    <Card id="live-delivery" className="scroll-mt-24" data-testid="live-delivery">
      <CardHeader
        title="Live campaign: prepare and send"
        description="Draft → Review → Sync audience → Brevo draft → Final approval → Send → Track results"
        icon={<MailCheck className="size-[18px]" />}
        action={sendState ? <Badge tone={sendState[1]}>{sendState[0]}</Badge> : v.approval?.current ? <Badge tone="teal">Approved</Badge> : <Badge tone="slate">Not sent</Badge>}
      />
      <CardBody className="space-y-5">
        <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="delivery-steps">
          {v.steps.map((s, i) => (
            <li key={s.key} className="flex gap-2 rounded-xl border border-line px-3 py-2" data-state={s.state} data-testid={`step-${s.key}`}>
              <span className="mt-0.5">{STEP_ICON[s.state]}</span>
              <span className="min-w-0"><span className="block text-sm font-semibold text-navy">{i + 1}. {s.label}</span><span className="block text-xs text-muted">{s.detail}</span></span>
            </li>
          ))}
        </ol>

        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2" data-testid="delivery-facts">
          <div><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Sender</dt>
            <dd className="mt-0.5 [overflow-wrap:anywhere]">{v.sender ? `${v.sender.name} <${v.sender.email}>` : <span className="text-[#b4540a]">Not set: client page → Campaign sender</span>}</dd></div>
          <div><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Reply-To (routes replies to this campaign)</dt>
            <dd className="mt-0.5 [overflow-wrap:anywhere]" data-testid="delivery-reply-to">{v.replyTo ?? <span className="text-[#b4540a]">{v.replyToProblem ?? "Set (shown to owners and admins)"}</span>}</dd></div>
          <div><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Audience (campaign&rsquo;s own Brevo list)</dt>
            <dd className="mt-0.5" data-testid="delivery-audience">{v.audience
              ? <>{formatNumber(v.audience.recipients)} recipients · list {v.audience.listId} (&ldquo;{v.audience.listName}&rdquo;) · synced {formatDateTime(v.audience.syncedAt)}
                  {v.audience.problem && <span className="mt-1 block text-[#b4540a]">{v.audience.problem}</span>}</>
              : <span className="text-[#b4540a]">Not synced yet: use the audience panel above.</span>}</dd></div>
          <div><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Left out</dt>
            <dd className="mt-0.5" data-testid="delivery-exclusions">{v.audience
              ? `${formatNumber(v.audience.excluded.suppressed)} suppressed · ${formatNumber(v.audience.excluded.ineligible)} not eligible · ${formatNumber(v.audience.excluded.unverified)} not reviewed · ${formatNumber(v.audience.excluded.excluded)} excluded · ${formatNumber(v.audience.excluded.leftOutOverlap)} in other campaigns`
              : "—"}</dd></div>
          <div><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Brevo draft</dt>
            <dd className="mt-0.5" data-testid="delivery-draft">{v.draft
              ? <>{v.draft.live ? "Live" : "Test-mode"} draft {v.draft.brevoCampaignId} · {v.draft.brevoStatus ?? "draft"}{v.draft.live && (v.draft.verifiedAt ? " · verified in Brevo" : " · not verified yet")}
                  {v.contentChangedSinceDraft && <span className="mt-1 block text-[#b4540a]">Content changed after this draft was created.</span>}</>
              : "None yet"}</dd></div>
          <div><dt className="text-xs font-semibold tracking-wide text-muted uppercase">Approval and send</dt>
            <dd className="mt-0.5" data-testid="delivery-send">
              {v.approval ? <span className="block">{v.approval.current ? "Approved" : "Approval no longer matches"} {formatDateTime(v.approval.approvedAt)}</span> : <span className="block">Not approved</span>}
              {v.send?.sentAt && <span className="block">Sent {formatDateTime(v.send.sentAt)} to {formatNumber(v.draft?.recipients ?? 0)} recipients</span>}
              {v.send?.status === "sending" && v.send.requestedAt && <span className="block">Send requested {formatDateTime(v.send.requestedAt)}</span>}
            </dd></div>
        </dl>

        {v.brevoError && (
          <p className="flex gap-2 rounded-xl bg-[#fdeeee] px-3 py-2 text-sm text-[#7f1d16]" data-testid="delivery-error">
            <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Brevo: {v.brevoError.message ?? v.brevoError.code}{v.brevoError.at ? ` (${formatDateTime(v.brevoError.at)})` : ""}</span>
          </p>
        )}
        {problems.length > 0 && (
          <ul className="list-disc space-y-0.5 rounded-xl bg-[#fff6e5] py-2 pr-3 pl-7 text-sm text-[#6b3a00]" data-testid="delivery-problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        )}
        {v.send?.status === "sent" && v.stats && (
          <p className="text-sm" data-testid="delivery-stats">
            Brevo results{v.checkedAt ? ` (checked ${formatDateTime(v.checkedAt)})` : ""}: {["sent", "delivered", "uniqueViews", "uniqueClicks", "unsubscriptions", "hardBounces", "complaints"]
              .filter((k) => v.stats![k] != null).map((k) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()} ${formatNumber(Number(v.stats![k]))}`).join(" · ")}. Replies appear in Replies &amp; Leads.
          </p>
        )}

        {!v.canManage ? (
          <p className="text-xs text-muted">Only an owner or admin can create the live Brevo draft, approve or send.</p>
        ) : locked ? (
          <p className="text-xs text-muted">Save your changes first: live steps use the saved campaign.</p>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="delivery-actions">
            {canCreate && <Button variant="secondary" onClick={() => { resetPanel(); setPanel("draft"); }} icon={<MailCheck className="size-4" aria-hidden />}>{v.draft?.live ? "Create live Brevo draft again" : "Create live Brevo draft"}</Button>}
            {canApprove && <Button onClick={() => { resetPanel(); setPanel("approve"); }} icon={<ShieldCheck className="size-4" aria-hidden />}>Review and approve</Button>}
            {v.approval?.current && v.send?.status !== "sent" && <Button variant="secondary" loading={busy === "revoke"} onClick={revoke}>Withdraw approval</Button>}
            {v.approval?.current && v.send?.status !== "sent" && (
              <Button variant="danger" disabled={!canSend} onClick={() => { resetPanel(); setPanel("send"); }} icon={<Send className="size-4" aria-hidden />}>Send campaign…</Button>
            )}
            {v.draft?.live && <Button variant="ghost" loading={busy === "refresh"} onClick={refresh} icon={<RefreshCw className="size-4" aria-hidden />}>Check Brevo status</Button>}
          </div>
        )}
        {v.canManage && v.approval?.current && !v.sendingEnabled && v.send?.status !== "sent" && (
          <p className="flex gap-2 text-xs text-muted" data-testid="sending-disabled"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />Sending is switched off on this server. The owner turns it on (NRR_CAMPAIGN_SENDING_ENABLED) only when a real send is authorised.</p>
        )}

        {panel === "draft" && (
          <div className="space-y-3 rounded-xl border border-brand/30 bg-ice/40 p-4" data-testid="live-draft-confirm">
            <p className="text-sm font-semibold text-navy">Create ONE unsent Brevo draft for {v.clientName}</p>
            <p className="text-sm">NRR 03 builds it from {v.sender?.email} to Brevo list {v.audience?.listId} ({formatNumber(v.audience?.recipients ?? 0)} reviewed recipients) with Reply-To {v.replyTo}. Nothing is sent or scheduled.</p>
            {check("content", "I have reviewed the subject and content.")}
            {check("audience", "I have reviewed the audience and the people left out.")}
            {check("sender", `${v.sender?.email} is ${v.clientName}'s own verified sender.`)}
            {v.draft && (
              <label className="flex items-start gap-2 text-sm" htmlFor={ids.ack}>
                <input id={ids.ack} type="checkbox" className="mt-0.5 accent-[var(--color-brand)]" checked={ackExisting} onChange={(e) => setAckExisting(e.target.checked)} />
                <span>Brevo draft {v.draft.brevoCampaignId} already exists. Create a new one (delete the old draft in Brevo).</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === "draft"} disabled={!allChecked || (!!v.draft && !ackExisting)} onClick={createDraft}>Create unsent Brevo draft</Button>
              <Button variant="secondary" onClick={resetPanel}>Cancel</Button>
            </div>
          </div>
        )}

        {panel === "approve" && (
          <div className="space-y-3 rounded-xl border border-brand/30 bg-ice/40 p-4" data-testid="approve-confirm">
            <p className="text-sm font-semibold text-navy">Final approval: &ldquo;{v.campaignName}&rdquo;</p>
            <p className="text-sm">Subject &ldquo;{v.subject}&rdquo; · {formatNumber(v.draft?.recipients ?? 0)} recipients on Brevo list {v.draft?.listId} · from {v.draft?.senderEmail} · Reply-To {v.draft?.replyTo}.</p>
            {check("content", "The content and subject are final.")}
            {check("audience", `Sending to these ${formatNumber(v.draft?.recipients ?? 0)} reviewed, eligible, non-suppressed customers is authorised.`)}
            {check("sender", "The sender is the client's own verified address.")}
            {check("replyTo", "Replies should come back to NRR through this Reply-To.")}
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === "approve"} disabled={!allChecked} onClick={approve} icon={<ShieldCheck className="size-4" aria-hidden />}>Approve for sending</Button>
              <Button variant="secondary" onClick={resetPanel}>Cancel</Button>
            </div>
          </div>
        )}

        {panel === "send" && (
          <div className="space-y-3 rounded-xl border border-[#f3c1bd] bg-[#fdeeee] p-4" data-testid="send-confirm">
            <p className="flex items-center gap-2 text-sm font-bold text-[#7f1d16]"><AlertTriangle className="size-4" aria-hidden />This sends real emails to {formatNumber(v.draft?.recipients ?? 0)} customers of {v.clientName}. It can&rsquo;t be undone.</p>
            <label htmlFor={ids.typed} className="block text-sm">Type the number of recipients (<strong>{v.draft?.recipients}</strong>) to confirm.</label>
            <Input id={ids.typed} inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 7))} className="max-w-40" />
            <div className="flex flex-wrap gap-2">
              <Button variant="danger" loading={busy === "send"} disabled={!canSend || Number(typed) !== v.draft?.recipients} onClick={send} icon={<Send className="size-4" aria-hidden />}>Send now</Button>
              <Button variant="secondary" onClick={resetPanel}>Cancel</Button>
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
