"use client";

import { useState } from "react";
import { AlertOctagon, CheckCircle2, CircleDashed, PauseCircle, PlayCircle, PlugZap, XCircle } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { gatewaySummary, type GatewayState } from "@/lib/sms/gateway-state";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useAction } from "@/components/revenue-intelligence/use-action";
import { recheckPhoneAction } from "@/lib/actions/conversations";
import { runConnectionTestAction, setHandoverDestinationAction, setPauseAction, setProviderLimitsAction } from "@/lib/actions/integrations";
import type { IntegrationCard, IntegrationCentre } from "@/lib/data/integrations";
import { SCENARIO_STATE_LABELS, type ScenarioRow, type ScenarioState } from "@/lib/live/scenario-registry";

const STATE_TONE: Record<ScenarioState, Tone> = {
  not_configured: "rose", configured_disabled: "slate", simulation_only: "violet", ready_for_testing: "sky", live_healthy: "teal", paused: "amber", failed: "rose", awaiting_provider_verification: "amber",
};
const countStates = (rows: ScenarioRow[]) => rows.reduce<Record<string, number>>((a, r) => ({ ...a, [r.state]: (a[r.state] ?? 0) + 1 }), {});

const STATUS: Record<IntegrationCard["status"], { label: string; tone: Tone }> = {
  ready: { label: "Configured, not verified", tone: "sky" }, simulation: { label: "Simulation", tone: "amber" }, off: { label: "Disabled", tone: "slate" },
  not_configured: { label: "Not configured", tone: "rose" }, paused: { label: "Paused", tone: "rose" }, not_ready: { label: "Database not ready", tone: "slate" },
};
const dt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");
const input = "mt-1 block w-full rounded-xl border border-line px-3 py-2 text-sm";

/**
 * "Ready" only means configured. "Live and verified" needs a successful real operation or check in the last
 * 7 days and no failure since; a newer failure shows "Failed". Settings or an active Make scenario alone
 * never show as verified.
 */
function displayStatus(c: IntegrationCard, generatedAt: string): { label: string; tone: Tone } {
  if (c.status !== "ready") return STATUS[c.status];
  const ok = c.lastOk ? Date.parse(c.lastOk.at) : 0, bad = c.lastFail ? Date.parse(c.lastFail.at) : 0;
  if (bad > ok) return { label: "Failed (latest outcome)", tone: "rose" };
  if (ok && Date.parse(generatedAt) - ok < 7 * 24 * 3600_000) return { label: "Live and verified", tone: "teal" };
  return { label: "Configured, not verified", tone: "sky" };
}

function Card({ c, generatedAt }: { c: IntegrationCard; generatedAt: string }) {
  const { run, pending } = useAction();
  const [reason, setReason] = useState("");
  const [askPause, setAskPause] = useState(false);
  const st = displayStatus(c, generatedAt);
  return (
    <li className="flex flex-col rounded-2xl border border-line bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[15px] font-semibold text-navy">{c.title}</h3>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      <p className="mt-1 text-sm text-ink">{c.mode}</p>
      <p className="text-xs text-muted">{c.detail}</p>
      {c.scenario && <p className="mt-1 text-xs text-muted">Scenario: {c.scenario}</p>}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
        <dt className="flex items-center gap-1 text-muted"><CheckCircle2 className="size-3 text-teal-700" aria-hidden />Last success</dt><dd className="break-words">{c.lastOk ? `${dt(c.lastOk.at)} · ${c.lastOk.detail ?? ""}` : "never"}</dd>
        <dt className="flex items-center gap-1 text-muted"><XCircle className="size-3 text-[#b42318]" aria-hidden />Last failure</dt><dd className="break-words">{c.lastFail ? `${dt(c.lastFail.at)} · ${c.lastFail.detail ?? ""}` : "none recorded"}</dd>
      </dl>
      {c.outstanding.length > 0 && (
        <details className="mt-2 text-xs"><summary className="cursor-pointer font-semibold text-navy">Action required ({c.outstanding.length})</summary>
          <ul className="mt-1 list-disc pl-5 text-muted">{c.outstanding.map((o) => <li key={o} className="break-words">{o}</li>)}</ul></details>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-3">
        {c.test && <Button size="sm" variant="secondary" icon={<PlugZap className="size-4" />} loading={pending}
          onClick={() => run(() => runConnectionTestAction({ integration: c.test as "supabase" }), { success: (r) => `${r.ok ? "OK" : "Failed"}: ${r.detail}` })}>Test connection</Button>}
        {c.pauseKey && (c.paused
          ? <Button size="sm" variant="ghost" icon={<PlayCircle className="size-4" />} onClick={() => run(() => setPauseAction({ key: c.pauseKey as "all", paused: false, reason: "" }), { success: "Resumed" })}>Resume</Button>
          : <Button size="sm" variant="ghost" icon={<PauseCircle className="size-4" />} onClick={() => setAskPause(true)}>Pause</Button>)}
      </div>
      <ConfirmDialog open={askPause} title={`Pause ${c.title}?`} description="Live actions for this integration stop immediately. Simulations and reading still work." confirmLabel="Pause" confirmVariant="danger"
        confirmDisabled={reason.trim().length < 3} onCancel={() => setAskPause(false)}
        onConfirm={() => run(() => setPauseAction({ key: c.pauseKey as "all", paused: true, reason }), { success: "Paused", onDone: () => setAskPause(false) })}>
        <label className="block text-sm font-semibold text-navy">Reason<input className={input} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      </ConfirmDialog>
    </li>
  );
}

export function ControlCentre({ data }: { data: IntegrationCentre }) {
  const { run, pending } = useAction();
  const [stopOpen, setStopOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [lim, setLim] = useState({ daily: String(data.limits?.daily_limit ?? ""), period: String(data.limits?.period_limit ?? ""), startDay: String(data.limits?.period_start_day ?? ""),
    countsIncoming: data.limits?.counts_incoming ?? true, note: data.limits?.source_note ?? "" });
  const [dest, setDest] = useState<Record<string, string>>(Object.fromEntries(data.destinations.map((d) => [d.id, d.email ?? ""])));
  return (
    <div className="space-y-8">
      <section aria-labelledby="stop-h" className={`rounded-2xl border p-4 ${data.allPaused ? "border-[#f3b8b2] bg-[#fde8e6]" : "border-line bg-surface shadow-card"}`}>
        <div className="flex flex-wrap items-center gap-3">
          <AlertOctagon className="size-6 text-[#b42318]" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 id="stop-h" className="text-[15px] font-semibold text-navy">Emergency stop</h2>
            <p className="text-sm text-muted">{data.allPaused ? "Everything that sends is paused. Capture of incoming replies continues." : "Pauses every live send at once: replies, campaigns, follow-ups, handovers, Atlas AI and push. Incoming reply capture continues."}</p>
          </div>
          {data.allPaused
            ? <Button variant="secondary" loading={pending} onClick={() => run(() => setPauseAction({ key: "all", paused: false, reason: "" }), { success: "Emergency stop released" })}>Release emergency stop</Button>
            : <Button variant="danger" onClick={() => setStopOpen(true)}>Pause everything</Button>}
        </div>
        <ConfirmDialog open={stopOpen} title="Pause every live send?" description="This takes effect immediately for every person and every scheduled worker." confirmLabel="Pause everything" confirmVariant="danger"
          confirmDisabled={why.trim().length < 3} onCancel={() => setStopOpen(false)} onConfirm={() => run(() => setPauseAction({ key: "all", paused: true, reason: why }), { success: "Everything paused", onDone: () => setStopOpen(false) })}>
          <label className="block text-sm font-semibold text-navy">Reason<input className={input} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
        </ConfirmDialog>
      </section>

      <section aria-labelledby="cards-h">
        <h2 id="cards-h" className="mb-3 text-[15px] font-semibold text-navy">Connections</h2>
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{data.cards.map((c) => <Card key={c.key} c={c} generatedAt={data.generatedAt} />)}</ul>
        <p className="mt-2 flex items-center gap-1 text-xs text-muted"><CircleDashed className="size-3" aria-hidden />A configured variable alone never shows as connected: only a successful check or live operation does. Secret values are never shown.</p>
      </section>

      <section aria-labelledby="scen-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card" data-testid="scenario-registry">
        <h2 id="scen-h" className="text-[15px] font-semibold text-navy">Make scenarios</h2>
        <p className="text-sm text-muted">What this server can tell about each scenario. A scenario id alone never counts as healthy; NRR can&apos;t inspect Make itself, so &quot;Make changes outstanding&quot; comes from the alignment document.</p>
        <ul className="mt-3 flex flex-wrap gap-2 text-xs">{Object.entries(countStates(data.scenarios)).map(([k, n]) => <li key={k}><Badge tone={STATE_TONE[k as ScenarioState]}>{SCENARIO_STATE_LABELS[k as ScenarioState]}: {n}</Badge></li>)}</ul>
        <ul className="mt-3 divide-y divide-line">{data.scenarios.map((r) => (
          <li key={r.def.id} className="grid gap-1 py-2 sm:grid-cols-[7rem_1fr_auto] sm:items-start sm:gap-3">
            <span className="text-sm font-semibold text-navy">{r.def.code}<span className="block text-xs font-normal text-muted">{r.def.id}</span></span>
            <span className="min-w-0 text-sm"><span className="font-medium text-ink">{r.def.name}</span><span className="block text-xs text-muted">{r.def.purpose} {r.why}</span></span>
            <Badge tone={STATE_TONE[r.state]}>{SCENARIO_STATE_LABELS[r.state]}</Badge>
          </li>))}</ul>
      </section>

      <section aria-labelledby="limits-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="limits-h" className="text-[15px] font-semibold text-navy">Textbee plan limits</h2>
        <p className="text-sm text-muted">Enter the allowances shown in the Textbee account. NRR doesn&apos;t assume any plan: until these are set, every live text is blocked.</p>
        {data.usage && <p className="mt-1 text-sm">{data.usage.configured ? `Used today ${data.usage.day_used}/${data.usage.day_limit} · this period ${data.usage.period_used}/${data.usage.period_limit}` : data.usage.reason}</p>}
        <form className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={(e) => { e.preventDefault();
          run(() => setProviderLimitsAction({ daily: Number(lim.daily), period: Number(lim.period), startDay: Number(lim.startDay), countsIncoming: lim.countsIncoming, note: lim.note }), { success: "Plan limits saved" }); }}>
          <label className="text-xs font-semibold text-muted">Messages per day<input className={input} inputMode="numeric" value={lim.daily} onChange={(e) => setLim({ ...lim, daily: e.target.value })} required /></label>
          <label className="text-xs font-semibold text-muted">Per billing period<input className={input} inputMode="numeric" value={lim.period} onChange={(e) => setLim({ ...lim, period: e.target.value })} required /></label>
          <label className="text-xs font-semibold text-muted">Period starts on day<input className={input} inputMode="numeric" value={lim.startDay} onChange={(e) => setLim({ ...lim, startDay: e.target.value })} required /></label>
          <label className="text-xs font-semibold text-muted">Where you read them<input className={input} value={lim.note} onChange={(e) => setLim({ ...lim, note: e.target.value })} required /></label>
          <label className="flex items-center gap-2 self-end text-sm"><input type="checkbox" className="size-4" checked={lim.countsIncoming} onChange={(e) => setLim({ ...lim, countsIncoming: e.target.checked })} />Incoming texts count too</label>
          <div className="sm:col-span-2 lg:col-span-5"><Button type="submit" loading={pending}>Save plan limits</Button></div>
        </form>
      </section>

      <section aria-labelledby="dev-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="dev-h" className="text-[15px] font-semibold text-navy">SMS phone pre-send check</h2>
        <p className="text-sm text-muted">Live texts need a fresh NRR 09C check (within 10 minutes) showing the phone online, able to send, healthy and not in simulation. The 12-hour NRR 09B heartbeat never authorises a send. The phone&apos;s own heartbeat runs every 30 minutes, so if it last reported more than 10 minutes ago, open the Textbee app on the phone and recheck.</p>
        <p className="mt-1 text-sm" role="status">{data.deviceRef ? (data.presend ? `${gatewaySummary(data.presend as GatewayState)}${data.presend.checked_at ? ` (checked ${dt(data.presend.checked_at)})` : ""}` : "Not checked.") : "No SMS phone is configured (NRR_SMS_DEVICE_ID)."}</p>
        <Button className="mt-2" variant="secondary" loading={pending} onClick={() => run(() => recheckPhoneAction(), { success: (r) => (r.ok ? "Phone cleared for 10 minutes" : r.reason ?? "Not available") })}>Recheck phone</Button>
      </section>

      <section aria-labelledby="dest-h" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <h2 id="dest-h" className="text-[15px] font-semibold text-navy">Client handover destinations</h2>
        <p className="text-sm text-muted">Handovers are delivered only to a verified address. Changing an address clears its verification. Verify only after confirming it with the client.</p>
        <ul className="mt-3 divide-y divide-line">{data.destinations.map((d) => (
          <li key={d.id} className="flex flex-wrap items-end gap-2 py-2">
            <span className="w-48 text-sm font-semibold text-navy">{d.name}</span>
            <label className="min-w-56 flex-1 text-xs font-semibold text-muted">Handover email<input className={input} value={dest[d.id] ?? ""} onChange={(e) => setDest({ ...dest, [d.id]: e.target.value })} /></label>
            <Badge tone={d.verified ? "teal" : "slate"}>{d.verified ? "Verified" : d.email ? "Not verified" : "Not set"}</Badge>
            <Button size="sm" variant="ghost" onClick={() => run(() => setHandoverDestinationAction({ clientId: d.id, email: dest[d.id] ?? "", verify: false }), { success: "Saved (unverified)" })}>Save</Button>
            {d.email && d.email === dest[d.id] && !d.verified && <Button size="sm" variant="secondary" onClick={() => run(() => setHandoverDestinationAction({ clientId: d.id, email: d.email!, verify: true }), { success: "Verified" })}>Mark verified</Button>}
          </li>))}</ul>
      </section>

      <section aria-labelledby="hist-h" className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h2 id="hist-h" className="text-[15px] font-semibold text-navy">Workers</h2>
          {data.workers.length === 0 ? <p className="text-sm text-muted">No worker runs.</p> : <ul className="mt-1 space-y-1 text-sm">{data.workers.map((w, i) => <li key={i}>{dt(w.startedAt)} · {w.worker.replace(/_/g, " ")} · <Badge tone={w.status === "succeeded" ? "teal" : w.status === "skipped" ? "slate" : "amber"}>{w.status}</Badge></li>)}</ul>}
          <p className="mt-2 text-xs text-muted">Schedules: {data.jobs.map((j) => `${j.job.replace(/_/g, " ")} ${j.enabled ? "on" : "off"}`).join(" · ") || "none"}</p>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h2 className="text-[15px] font-semibold text-navy">Atlas usage</h2>
          {data.atlasRuns.length === 0 ? <p className="text-sm text-muted">No Atlas AI requests yet (local rules answer without a request).</p>
            : <ul className="mt-1 space-y-1 text-sm">{data.atlasRuns.map((r, i) => <li key={i}>{dt(r.createdAt)} · {r.kind.replace(/_/g, " ")} · {r.status}</li>)}</ul>}
        </div>
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h2 className="text-[15px] font-semibold text-navy">Live replies (7 days)</h2>
          {Object.keys(data.dispatches).length === 0 ? <p className="text-sm text-muted">None.</p> : <ul className="mt-1 space-y-1 text-sm">{Object.entries(data.dispatches).map(([k, v]) => <li key={k}>{k.replace(/_/g, " ")}: {v}</li>)}</ul>}
        </div>
      </section>
    </div>
  );
}
