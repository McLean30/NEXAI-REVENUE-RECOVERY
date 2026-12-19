"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { OctagonX, PauseCircle, SlidersHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, Input } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { saveClientSmsSettingsAction, updateSmsControlsAction } from "@/lib/actions/sms";
import type { ClientSmsSettingsView, SmsControlsView } from "@/lib/data/sms";
import { formatDateTime } from "@/lib/format";

type Act = Promise<{ ok: true; data?: unknown } | { ok: false; code: string; message: string }>;

function useRun() {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  async function run(p: Act, success: string) {
    setBusy(true);
    const r = await p;
    setBusy(false);
    if (!r.ok) { toast({ tone: "error", title: "Not saved", description: r.message }); return false; }
    toast({ tone: "success", title: success });
    router.refresh();
    return true;
  }
  return { busy, run };
}

/** Global sending pause and emergency shutdown (owner/admin). */
export function SmsControlsCard({ controls: c }: { controls: SmsControlsView }) {
  const id = useId();
  const { busy, run } = useRun();
  const [pauseReason, setPauseReason] = useState(c.pausedReason ?? "");
  const [shutReason, setShutReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const base = { sendingPaused: c.sendingPaused, pausedReason: c.pausedReason ?? undefined, emergencyShutdown: c.emergencyShutdown, shutdownReason: c.shutdownReason ?? undefined };
  return (
    <Card>
      <CardHeader title="Sending controls" description="Apply to every client and every phone immediately." icon={<SlidersHorizontal className="size-[18px]" />}
        action={<span className="flex gap-1.5">{c.emergencyShutdown ? <Badge tone="rose">Emergency shutdown</Badge> : c.sendingPaused ? <Badge tone="amber">Paused</Badge> : <Badge tone="teal">Normal</Badge>}</span>} />
      <CardBody className="grid gap-6 text-sm lg:grid-cols-2">
        <div className="space-y-3">
          <h3 className="flex items-center gap-1.5 font-semibold text-navy"><PauseCircle className="size-4" aria-hidden />Pause live sending</h3>
          <p className="text-xs text-muted">Stops new live batches. Simulations still work. Nothing resumes automatically.</p>
          {c.sendingPaused ? (
            <>
              <p className="text-amber-800">Paused: {c.pausedReason}</p>
              <Button variant="secondary" loading={busy} onClick={() => run(updateSmsControlsAction({ ...base, sendingPaused: false, pausedReason: undefined }), "Sending resumed")}>Resume sending</Button>
            </>
          ) : (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void run(updateSmsControlsAction({ ...base, sendingPaused: true, pausedReason: pauseReason }), "Sending paused"); }}>
              <Field id={`${id}-pr`} label="Reason" required><Input id={`${id}-pr`} value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} maxLength={300} /></Field>
              <Button type="submit" variant="secondary" loading={busy} disabled={!pauseReason.trim()}>Pause sending</Button>
            </form>
          )}
        </div>
        <div className="space-y-3">
          <h3 className="flex items-center gap-1.5 font-semibold text-[#912018]"><OctagonX className="size-4" aria-hidden />Emergency shutdown</h3>
          <p className="text-xs text-muted">Stops ALL SMS batch preparation, including simulations, until an owner or admin lifts it.</p>
          {c.emergencyShutdown ? (
            <>
              <p className="text-[#912018]">On since {c.shutdownAt ? formatDateTime(c.shutdownAt) : "—"}: {c.shutdownReason}</p>
              <Button variant="secondary" loading={busy} onClick={() => run(updateSmsControlsAction({ ...base, emergencyShutdown: false, shutdownReason: undefined }), "Emergency shutdown lifted")}>Lift shutdown</Button>
            </>
          ) : (
            <>
              <Field id={`${id}-sr`} label="Reason" required><Input id={`${id}-sr`} value={shutReason} onChange={(e) => setShutReason(e.target.value)} maxLength={300} /></Field>
              <Button variant="danger" disabled={!shutReason.trim()} onClick={() => setConfirm(true)}>Emergency shutdown…</Button>
              <ConfirmDialog open={confirm} title="Stop all SMS now?" description="No SMS batch can be prepared for any client until this is lifted." confirmLabel="Shut down SMS" confirmVariant="danger" loading={busy}
                onCancel={() => setConfirm(false)} onConfirm={async () => { if (await run(updateSmsControlsAction({ ...base, emergencyShutdown: true, shutdownReason: shutReason }), "Emergency shutdown on")) setConfirm(false); }} />
            </>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

/** Per-client SMS settings (owner/admin). */
export function ClientSmsSettingsCard({ clients }: { clients: ClientSmsSettingsView[] }) {
  return (
    <Card>
      <CardHeader title="Client SMS settings" description="Live sending needs SMS switched on for the client. Limits apply together with each phone's own daily limit." icon={<SlidersHorizontal className="size-[18px]" />} />
      <CardBody>
        {clients.length === 0 ? <p className="text-sm text-muted">No clients yet.</p> : (
          <ul className="divide-y divide-line">{clients.map((c) => <ClientRow key={c.clientId} c={c} />)}</ul>
        )}
      </CardBody>
    </Card>
  );
}

function ClientRow({ c }: { c: ClientSmsSettingsView }) {
  const id = useId();
  const { busy, run } = useRun();
  const [v, setV] = useState({ smsEnabled: c.smsEnabled, dailyLimit: c.dailyLimit, batchSize: c.batchSize, quietStartHour: c.quietStartHour, quietEndHour: c.quietEndHour });
  const num = (k: keyof typeof v, min: number, max: number) => (e: React.ChangeEvent<HTMLInputElement>) => setV((x) => ({ ...x, [k]: Math.max(min, Math.min(max, Math.trunc(Number(e.target.value) || 0))) }));
  return (
    <li className="py-3">
      <form className="grid grid-cols-2 items-end gap-3 text-sm sm:grid-cols-6" onSubmit={(e) => { e.preventDefault(); void run(saveClientSmsSettingsAction({ clientId: c.clientId, ...v }), `Saved for ${c.clientName}`); }}>
        <div className="col-span-2 sm:col-span-6 flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-navy">{c.clientName}</span>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={v.smsEnabled} onChange={(e) => setV((x) => ({ ...x, smsEnabled: e.target.checked }))} /> SMS on for this client</label>
        </div>
        <Field id={`${id}-d`} label="Daily limit"><Input id={`${id}-d`} type="number" min={1} max={1000} value={v.dailyLimit} onChange={num("dailyLimit", 1, 1000)} /></Field>
        <Field id={`${id}-b`} label="Max batch"><Input id={`${id}-b`} type="number" min={1} max={100} value={v.batchSize} onChange={num("batchSize", 1, 100)} /></Field>
        <Field id={`${id}-qs`} label="Quiet from (h)"><Input id={`${id}-qs`} type="number" min={0} max={23} value={v.quietStartHour} onChange={num("quietStartHour", 0, 23)} /></Field>
        <Field id={`${id}-qe`} label="Quiet until (h)"><Input id={`${id}-qe`} type="number" min={0} max={23} value={v.quietEndHour} onChange={num("quietEndHour", 0, 23)} /></Field>
        <div className="col-span-2"><Button type="submit" size="sm" variant="secondary" loading={busy}>Save</Button>{c.isDefault && <span className="ml-2 text-xs text-muted">Defaults (not saved yet)</span>}</div>
      </form>
    </li>
  );
}
