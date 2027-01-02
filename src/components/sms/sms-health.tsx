"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Activity, AlertOctagon, AlertTriangle, BatteryCharging, Plus, Smartphone, Wifi } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form-controls";
import { EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { registerSmsDeviceAction, requestAvailabilityCheckAction, updateSmsDeviceAction } from "@/lib/actions/sms";
import type { DeviceHealthView, SmsSwitches } from "@/lib/data/sms";
import { formatDateTime } from "@/lib/format";
import { GATEWAY_LABEL, gatewayState, gatewaySummary, type GatewayStateName } from "@/lib/sms/gateway-state";

const LEVEL: Record<string, { tone: Tone; label: string }> = {
  ok: { tone: "teal", label: "Healthy" },
  warning: { tone: "amber", label: "Warning" },
  critical: { tone: "rose", label: "Critical" },
  unknown: { tone: "slate", label: "Unknown" },
};
const STATE: Record<string, string> = { online: "Online", offline: "Offline", unknown: "Unknown" };

const GATEWAY_TONE: Record<GatewayStateName, Tone> = { ready: "teal", restricted: "amber", offline: "rose", unknown: "slate" };

export function SmsHealth({ devices, switches, isAdmin }: { devices: DeviceHealthView[]; switches: SmsSwitches; isAdmin: boolean }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [ref, setRef] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(p: Promise<{ ok: boolean; message?: string }>, success: string) {
    setBusy(true);
    const r = await p;
    setBusy(false);
    if (!r.ok) { toast({ tone: "error", title: "Not done", description: r.message }); return; }
    toast({ tone: "success", title: success });
    router.refresh();
  }

  /** Runs NRR 09C once (nothing is sent) and says what it found. */
  async function checkNow(deviceId: string) {
    setBusy(true);
    const r = await requestAvailabilityCheckAction(deviceId);
    setBusy(false);
    if (!r.ok) { toast({ tone: "error", title: "Check not completed", description: r.message }); return; }
    toast({ tone: r.data.ready ? "success" : "error", title: r.data.ready ? "Phone ready" : "Phone not ready", description: r.data.summary });
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Sending switches" description="Live sending needs all three server switches and an authorised, healthy phone." icon={<Activity className="size-[18px]" />} />
        <CardBody className="flex flex-wrap gap-2 text-sm">
          <Badge tone={switches.enabled ? "teal" : "slate"}>SMS features {switches.enabled ? "on" : "off"}</Badge>
          <Badge tone={switches.makeEnabled ? "teal" : "slate"}>Make NRR 07 {switches.makeEnabled ? "connected" : "not called"}</Badge>
          <Badge tone={switches.sendEnabled ? "rose" : "slate"}>Live sending {switches.sendEnabled ? "ON" : "off"}</Badge>
          <Badge tone={switches.deviceConfigured ? "sky" : "slate"}>Device id {switches.deviceConfigured ? "set" : "not set"}</Badge>
          <p className="w-full text-xs text-muted">Health is checked every 12 hours. Before any live batch, a check from the last 10 minutes is required. Quiet hours: {switches.quietStartHour}:00–{switches.quietEndHour}:00 UK time. Paused campaigns never resume automatically.</p>
        </CardBody>
      </Card>

      {devices.length === 0 ? (
        <Card><EmptyState icon={<Smartphone className="size-6" />} title="No SMS phone registered" description="Register the Textbee Android gateway below. Until a health check arrives its state is unknown." /></Card>
      ) : devices.map((d) => {
        const a = d.assessment;
        const lv = LEVEL[a.level];
        return (
          <Card key={d.id}>
            <CardHeader
              title={d.label}
              description={`Textbee device ${d.deviceRef}`}
              icon={<Smartphone className="size-[18px]" />}
              action={<Badge tone={lv.tone}>{lv.label}</Badge>}
            />
            <CardBody className="space-y-4 text-sm">
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Item label="Status" value={STATE[a.state]} />
                <Item label="Battery" value={d.latest?.battery_percent != null ? `${d.latest.battery_percent}%${d.latest.charging ? " · charging" : ""}` : "Unknown"} icon={<BatteryCharging className="size-3.5" aria-hidden />} />
                <Item label="Connection" value={a.stale ? "Unknown" : d.latest?.connectivity ?? "Unknown"} icon={<Wifi className="size-3.5" aria-hidden />} />
                <Item label="Sending available" value={a.sendingAvailable ? "Yes" : a.state === "unknown" ? "Unknown" : "No"} />
                <Item label="Last heartbeat" value={a.lastHeartbeatAt ? formatDateTime(a.lastHeartbeatAt) : "Never"} />
                <Item label="Authorised" value={d.authorised ? "Yes" : "No"} />
                <Item label="Paused" value={d.paused ? d.pausedReason ?? "Yes" : "No"} />
                <Item label="Sent today / limit" value={`${d.usedToday} / ${d.dailyLimit}`} />
              </dl>
              <div className="rounded-xl border border-line p-3 text-sm" role="status">
                <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">Ready to send?</span>
                  <Badge tone={GATEWAY_TONE[gatewayState(d.gateway)]}>{GATEWAY_LABEL[gatewayState(d.gateway)]}</Badge></p>
                <p className="mt-1 text-muted">{gatewayState(d.gateway) === "ready" ? gatewaySummary(d.gateway) : d.gateway?.reason ?? "Not checked."}</p>
                <p className="mt-1 text-xs text-muted">
                  Last pre-send check: {d.gateway?.checked_at ? formatDateTime(d.gateway.checked_at) : "none"}
                  {d.gateway?.evidence_at ? ` · phone last seen ${formatDateTime(d.gateway.evidence_at)}` : ""}.
                  {" "}Texts go only when the phone is connected and ready: seen within its heartbeat interval plus 15 minutes, in a check from the last 10 minutes. The 12-hourly health check doesn&apos;t count.
                </p>
              </div>
              {a.critical.map((w) => <p key={w} className="flex gap-2 text-[#912018]"><AlertOctagon className="mt-0.5 size-4 shrink-0" aria-hidden />{w}</p>)}
              {a.warnings.map((w) => <p key={w} className="flex gap-2 text-amber-800"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{w}</p>)}
              {a.recommendPause && !d.paused && <p className="rounded-xl bg-[#fdeeee] p-3 text-[#912018]">Recommendation: pause SMS sending until this is resolved.</p>}
              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" loading={busy} onClick={() => run(updateSmsDeviceAction(d.id, { authorised: !d.authorised }), d.authorised ? "Device de-authorised" : "Device authorised")}>
                    {d.authorised ? "De-authorise" : "Authorise for sending"}
                  </Button>
                  <Button size="sm" variant="secondary" loading={busy} onClick={() => checkNow(d.id)}>Check availability now</Button>
                  <DeviceLimit id={d.id} limit={d.dailyLimit} onSave={(n) => run(updateSmsDeviceAction(d.id, { dailyLimit: n }), "Daily limit saved")} busy={busy} />
                  <Button size="sm" variant={d.paused ? "secondary" : "danger"} loading={busy} onClick={() => run(updateSmsDeviceAction(d.id, { paused: !d.paused }), d.paused ? "Device unpaused" : "Device paused")}>
                    {d.paused ? "Unpause device" : "Pause device"}
                  </Button>
                </div>
              )}
              {d.history.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-xs font-semibold text-brand">Recent checks and recovery history ({d.history.length})</summary>
                  <ul className="mt-2 divide-y divide-line text-xs">
                    {d.history.map((h) => (
                      <li key={h.observedAt} className="flex flex-wrap justify-between gap-2 py-1.5">
                        <span>{formatDateTime(h.observedAt)}</span>
                        <span className="text-muted">{STATE[h.state]} · {LEVEL[h.level].label} · {h.summary}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </CardBody>
          </Card>
        );
      })}

      {isAdmin && (
        <Card>
          <CardHeader title="Register a phone" icon={<Plus className="size-[18px]" />} />
          <CardBody>
            <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={async (e) => { e.preventDefault(); await run(registerSmsDeviceAction({ deviceRef: ref, label }), "Phone registered (not yet authorised)"); setRef(""); setLabel(""); }}>
              <Field id={`${id}-r`} label="Textbee device id"><Input id={`${id}-r`} value={ref} onChange={(e) => setRef(e.target.value)} autoComplete="off" required /></Field>
              <Field id={`${id}-l`} label="Name"><Input id={`${id}-l`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required /></Field>
              <Button type="submit" loading={busy}>Register</Button>
            </form>
          </CardBody>
        </Card>
      )}
    </div>
  );
}

function Item({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl bg-canvas px-3 py-2">
      <dt className="flex items-center gap-1 text-[11px] font-semibold text-muted">{icon}{label}</dt>
      <dd className="truncate font-semibold text-navy">{value}</dd>
    </div>
  );
}

function DeviceLimit({ id, limit, onSave, busy }: { id: string; limit: number; onSave: (n: number) => void; busy: boolean }) {
  const [n, setN] = useState(limit);
  return (
    <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); onSave(n); }}>
      <label htmlFor={`limit-${id}`} className="text-xs text-muted">Daily limit</label>
      <Input id={`limit-${id}`} type="number" min={1} max={2000} value={n} onChange={(e) => setN(Math.max(1, Math.min(2000, Math.trunc(Number(e.target.value) || 1))))} className="w-24" />
      <Button size="sm" variant="ghost" type="submit" disabled={busy || n === limit}>Save</Button>
    </form>
  );
}
