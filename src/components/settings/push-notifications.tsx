"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { BellOff, BellRing, CircleAlert, Info, Send, Share, Smartphone, SquarePlus, Trash2 } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/form-controls";
import { useToast } from "@/components/ui/toast";
import { deviceLabel, getPushSupport, pushApi, sha256Hex, urlBase64ToUint8Array, type PushSupport } from "@/lib/push/client";
import { NOTIFICATION_TYPES, NOTIFICATION_TYPE_LABELS, type NotificationPreferences } from "@/lib/push/types";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Device {
  id: string; label: string; enabled: boolean; failure_count: number; disabled_reason: string | null;
  last_success_at: string | null; created_at: string; endpoint_hash: string;
}
type Fail = { ok: false; code: string; message: string; missing?: string[] };
type Permission = NotificationPermission | "unavailable";
type Result = { tone: "success" | "error" | "info"; title: string; text: string } | null;

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

const SUPPORT_MESSAGES: Record<Exclude<PushSupport, { supported: true }>["reason"], string> = {
  insecure: "Push notifications need a secure (HTTPS) connection.",
  no_service_worker: "This browser doesn't support the background features push notifications need.",
  ios_needs_install: "On iPhone and iPad, notifications only work in the Nexai app added to your Home Screen (iOS 16.4 or later). Install it using the steps below, open it from the Home Screen, then return here.",
  unsupported: "This browser doesn't support Web Push notifications. Try Chrome, Edge, Firefox or Safari (macOS 13+), or the installed app on Android or iPhone.",
};

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  return existing ?? navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
}

/** Settings → Phone Notifications. Permission is requested ONLY when "Enable Phone Notifications" is pressed. */
export function PushNotificationsSettings({ live, canEdit }: { live: boolean; canEdit: boolean }) {
  const { toast } = useToast();
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [permission, setPermission] = useState<Permission>("unavailable");
  const [thisHash, setThisHash] = useState<string | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Result>(null);
  const [android, setAndroid] = useState(false);
  const ids = { target: useId() };

  const thisDevice = devices?.find((d) => d.endpoint_hash === thisHash) ?? null;

  const refresh = useCallback(async () => {
    const r = await pushApi<{ ok: true; configured: boolean; devices: Device[] }>("/api/push/devices", { action: "list" });
    if (r.ok) {
      setDevices(r.devices);
      setConfigured(r.configured && Boolean(VAPID_PUBLIC_KEY));
    } else setResult({ tone: "error", title: "Devices couldn't be loaded", text: r.message });
  }, []);

  // Reads state only: no permission prompt here.
  useEffect(() => {
    if (!live) return;
    (async () => {
      await Promise.resolve();
      const s = getPushSupport();
      setSupport(s);
      setAndroid(/Android/.test(navigator.userAgent));
      if ("Notification" in window) setPermission(Notification.permission);
      if (s.supported) {
        const reg = await navigator.serviceWorker.getRegistration("/");
        const sub = await reg?.pushManager.getSubscription();
        setThisHash(sub ? await sha256Hex(sub.endpoint) : null);
      }
      await refresh();
      const p = await pushApi<{ ok: true; preferences: NotificationPreferences }>("/api/push/preferences", { action: "get" });
      if (p.ok) setPrefs(p.preferences);
    })();
  }, [live, refresh]);

  // Default test target: this device, else the first enabled one.
  const selected = target && devices?.some((d) => d.id === target) ? target : (thisDevice ?? devices?.find((d) => d.enabled) ?? devices?.[0])?.id ?? "";

  async function enable() {
    setResult(null);
    if (!support?.supported) return;
    if (!VAPID_PUBLIC_KEY) {
      setResult({ tone: "error", title: "Not configured", text: "Push notifications aren't configured on the server yet (VAPID keys)." });
      return;
    }
    setBusy("enable");
    try {
      // Asked only now, because the owner pressed the button.
      const answer = await Notification.requestPermission();
      setPermission(answer);
      if (answer !== "granted") {
        setResult({
          tone: "error", title: "Permission not given",
          text: answer === "denied"
            ? "Notifications are blocked for this site. Android: tap the icon left of the address (or open the installed app's info) → Permissions → Notifications → Allow. iPhone: Settings → Notifications → Nexai NRR. Then try again."
            : "You closed the permission request. Press Enable again when you're ready.",
        });
        return;
      }
      const reg = await registration();
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription())
        ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) }));
      const r = await pushApi<{ ok: true; device: { id: string } }>("/api/push/subscribe", { subscription: sub.toJSON(), device_label: deviceLabel() });
      if (!r.ok) {
        setResult({ tone: "error", title: "This device couldn't be registered", text: r.message });
        return;
      }
      setThisHash(await sha256Hex(sub.endpoint));
      setTarget(r.device.id);
      await refresh();
      setResult({ tone: "success", title: "Notifications enabled on this device", text: "Send a test notification to check it arrives." });
    } catch {
      setResult({ tone: "error", title: "Notifications couldn't be enabled", text: "The browser refused to create a push subscription. Check that notifications are allowed and try again." });
    } finally {
      setBusy(null);
    }
  }

  async function disableHere() {
    setResult(null);
    setBusy("disable");
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        const r = await pushApi<{ ok: true }>("/api/push/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe().catch(() => undefined);
        if (!r.ok) setResult({ tone: "error", title: "Removed from this browser only", text: `${r.message} The device may still be listed below; remove it there.` });
        else setResult({ tone: "info", title: "Notifications disabled on this device", text: "This device won't receive alerts. Your other devices are unchanged." });
      }
      setThisHash(null);
      setTarget("");
      await refresh();
    } finally {
      setBusy(null);
    }
  }

  async function sendTest() {
    setResult(null);
    if (!selected) return;
    setBusy("test");
    const r = await pushApi<{ ok: true; message: string }>("/api/push/test", { subscription_id: selected });
    setBusy(null);
    if (r.ok) {
      setResult({
        tone: "success", title: "Test notification sent",
        text: `${r.message} It should appear within a few seconds. Acceptance by the push service doesn't by itself prove it was displayed: if nothing appears, check the device's notification settings and Focus / Do Not Disturb.`,
      });
    } else {
      const f = r as Fail;
      setResult({ tone: "error", title: "Test notification not sent", text: f.missing?.length ? `${f.message} Missing: ${f.missing.join(", ")}.` : f.message });
    }
    await refresh();
  }

  async function deviceAction(id: string, action: "enable" | "disable" | "remove") {
    setBusy(`${action}:${id}`);
    const r = action === "remove"
      ? await pushApi<{ ok: true }>("/api/push/unsubscribe", { subscription_id: id })
      : await pushApi<{ ok: true }>("/api/push/devices", { action, subscription_id: id });
    setBusy(null);
    if (!r.ok) toast({ tone: "error", title: "Not saved", description: r.message });
    if (action === "remove" && id === thisDevice?.id) setThisHash(null);
    if (action === "remove" && id === target) setTarget("");
    await refresh();
  }

  async function setPref(key: keyof NotificationPreferences, value: boolean) {
    if (!prefs) return;
    const previous = prefs;
    setPrefs({ ...prefs, [key]: value });
    const r = await pushApi<{ ok: true; preferences: NotificationPreferences }>("/api/push/preferences", { action: "set", preferences: { [key]: value } });
    if (r.ok) setPrefs(r.preferences);
    else {
      setPrefs(previous);
      toast({ tone: "error", title: "Preference not saved", description: r.message });
    }
  }

  const permissionBadge: Record<Permission, { tone: Tone; label: string }> = {
    granted: { tone: "teal", label: "Allowed" }, denied: { tone: "rose", label: "Blocked" },
    default: { tone: "slate", label: "Not asked yet" }, unavailable: { tone: "slate", label: "Not available" },
  };
  const subscribedHere = Boolean(thisDevice);

  return (
    <Card id="push-notifications" className="scroll-mt-24" data-testid="push-settings">
      <CardHeader title="Phone Notifications" description="An alert on your phone the moment a customer replies to a campaign, even when the app is closed" icon={<BellRing className="size-[18px]" />} />
      <CardBody className="space-y-6">
        {!live ? (
          <p className="flex gap-2 rounded-xl bg-canvas p-3 text-sm text-muted"><Info className="mt-0.5 size-4 shrink-0" aria-hidden />Push notifications are available in the live dashboard only.</p>
        ) : (
          <>
            {support && !support.supported && (
              <p role="status" className="flex gap-2 rounded-xl border border-[#f1d9a6] bg-[#fff8ea] p-3 text-sm text-[#6b3d00]" data-testid="push-unsupported">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{SUPPORT_MESSAGES[support.reason]}
              </p>
            )}
            {!configured && (
              <p role="status" className="flex gap-2 rounded-xl border border-[#f1d9a6] bg-[#fff8ea] p-3 text-sm text-[#6b3d00]" data-testid="push-not-configured">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />Push notifications aren&rsquo;t configured on the server yet (VAPID keys). Enabling is disabled until they are.
              </p>
            )}

            <dl className="grid gap-3 sm:grid-cols-2" data-testid="push-status">
              <div className="rounded-xl border border-line p-3">
                <dt className="text-xs font-semibold tracking-wide text-muted uppercase">Notification permission</dt>
                <dd className="mt-1"><Badge tone={permissionBadge[permission].tone}>{permissionBadge[permission].label}</Badge></dd>
              </div>
              <div className="rounded-xl border border-line p-3">
                <dt className="text-xs font-semibold tracking-wide text-muted uppercase">This device</dt>
                <dd className="mt-1">
                  {subscribedHere
                    ? <Badge tone={thisDevice!.enabled ? "teal" : "amber"}>{thisDevice!.enabled ? "Subscribed" : "Subscribed · turned off"}</Badge>
                    : <Badge tone="slate">Not subscribed</Badge>}
                </dd>
              </div>
            </dl>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {!subscribedHere ? (
                <Button onClick={enable} loading={busy === "enable"} disabled={!canEdit || !support?.supported || !configured || busy !== null}
                  icon={<BellRing className="size-4" aria-hidden />}>Enable Phone Notifications</Button>
              ) : (
                <Button variant="secondary" onClick={disableHere} loading={busy === "disable"} disabled={busy !== null}
                  icon={<BellOff className="size-4" aria-hidden />}>Disable Phone Notifications on This Device</Button>
              )}
            </div>

            <section aria-labelledby="push-test-title" className="space-y-3 rounded-xl border border-line p-4">
              <h3 id="push-test-title" className="text-sm font-bold text-navy">Send Test Notification</h3>
              {devices && devices.length === 0 ? (
                <p className="text-sm text-muted" data-testid="push-no-devices">No device is subscribed yet. Enable notifications on this device (or on your phone) first.</p>
              ) : (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="min-w-0 sm:w-80">
                    <label htmlFor={ids.target} className="text-sm font-semibold text-navy">Device</label>
                    <Select id={ids.target} className="mt-1.5" value={selected} onChange={(e) => setTarget(e.target.value)} disabled={!devices}>
                      {(devices ?? []).map((d) => (
                        <option key={d.id} value={d.id} disabled={!d.enabled}>{d.label}{d.endpoint_hash === thisHash ? " (this device)" : ""}{d.enabled ? "" : " — off"}</option>
                      ))}
                    </Select>
                  </div>
                  <Button onClick={sendTest} loading={busy === "test"} disabled={!canEdit || !selected || busy !== null}
                    icon={<Send className="size-4" aria-hidden />}>Send Test Notification</Button>
                </div>
              )}
              <p className="text-xs text-muted">Sends a real notification through the device&rsquo;s push service. Limited to 5 tests every 10 minutes.</p>
            </section>

            {result && (
              <div role={result.tone === "error" ? "alert" : "status"} data-testid="push-result"
                className={cn("rounded-xl border p-3.5 text-sm",
                  result.tone === "success" ? "border-[#bfe8e2] bg-teal-50 text-teal-800"
                    : result.tone === "error" ? "border-[#f3c4bf] bg-[#fef3f2] text-[#912018]" : "border-[#c4dcf7] bg-brand-50 text-brand-700")}>
                <p className="font-semibold">{result.title}</p>
                <p className="mt-0.5">{result.text}</p>
              </div>
            )}

            {devices && devices.length > 0 && (
              <section aria-labelledby="push-devices-title">
                <h3 id="push-devices-title" className="text-sm font-bold text-navy">Your devices</h3>
                <ul className="mt-2 divide-y divide-line rounded-xl border border-line" data-testid="push-devices">
                  {devices.map((d) => (
                    <li key={d.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-navy">
                          <Smartphone className="size-4 text-muted" aria-hidden />{d.label}
                          {d.endpoint_hash === thisHash && <Badge tone="sky" dot={false}>This device</Badge>}
                          {!d.enabled && <Badge tone="amber" dot={false}>Off</Badge>}
                        </p>
                        <p className="mt-0.5 text-xs text-muted">
                          Added {formatDateTime(d.created_at)}{d.last_success_at ? ` · last delivered to push service ${formatDateTime(d.last_success_at)}` : ""}
                          {d.disabled_reason ? ` · ${d.disabled_reason}` : ""}
                        </p>
                      </div>
                      {canEdit && (
                        <div className="flex shrink-0 gap-2">
                          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => deviceAction(d.id, d.enabled ? "disable" : "enable")}>
                            {d.enabled ? "Turn off" : "Turn on"}
                          </Button>
                          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => deviceAction(d.id, "remove")} icon={<Trash2 className="size-4" aria-hidden />}>Remove</Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <fieldset data-testid="push-preferences">
              <legend className="text-sm font-bold text-navy">Alert types</legend>
              <p className="mt-0.5 text-xs text-muted">Saved for your account and used on all your devices. Alerts show generic text only — never customer messages or contact details.</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {NOTIFICATION_TYPES.map((k) => (
                  <label key={k} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line px-3 py-2.5 text-sm">
                    <input type="checkbox" className="mt-0.5 accent-[var(--color-brand)]" checked={prefs?.[k] ?? false} disabled={!prefs || !canEdit}
                      onChange={(e) => setPref(k, e.target.checked)} />
                    <span><span className="font-semibold text-navy">{NOTIFICATION_TYPE_LABELS[k].label}</span>
                      <span className="block text-xs text-muted">{NOTIFICATION_TYPE_LABELS[k].help}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}

        {live && permission === "denied" && (
          <p role="status" className="flex gap-2 rounded-xl border border-[#f3c4bf] bg-[#fef3f2] p-3 text-sm text-[#912018]" data-testid="push-blocked">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Notifications are blocked for NRR on this device, so alerts can&rsquo;t appear. On Android: open the NRR app&rsquo;s info (long-press its icon → <strong>App info</strong>), or tap the icon to the left of the address in Chrome → <strong>Permissions</strong> → <strong>Notifications</strong> → <strong>Allow</strong>. Then press Enable Phone Notifications.</span>
          </p>
        )}

        <details className="rounded-xl border border-line bg-canvas/50" open={live && android && !subscribedHere} data-testid="android-install-help">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-navy">Install NRR on your Android phone (Samsung and others)</summary>
          <ol className="space-y-2 border-t border-line px-4 py-3 text-sm text-ink">
            <li className="flex gap-2"><span className="font-bold text-brand">1</span><span>Open <strong>nexai-revenue-recovery.vercel.app</strong> in <strong>Chrome</strong> and sign in.</span></li>
            <li className="flex gap-2"><span className="font-bold text-brand">2</span><span>Tap the <strong>⋮</strong> menu (top right) → <strong>Add to Home screen</strong> → <strong>Install</strong>. (In Samsung Internet: ≡ menu → <strong>Add page to</strong> → <strong>Home screen</strong>.)</span></li>
            <li className="flex gap-2"><span className="font-bold text-brand">3</span><span>Open <strong>Nexai NRR</strong> from your home screen and sign in.</span></li>
            <li className="flex gap-2"><span className="font-bold text-brand">4</span><span>Settings → Phone Notifications → <strong>Enable Phone Notifications</strong> → <strong>Allow</strong>.</span></li>
            <li className="flex gap-2"><span className="font-bold text-brand">5</span><span>Press <strong>Send Test Notification</strong>. On Samsung, also check Settings → Notifications → App notifications → <strong>Nexai NRR</strong> (or Chrome) is on, and that <strong>Lock screen</strong> notifications are allowed.</span></li>
          </ol>
        </details>

        <details className="rounded-xl border border-line bg-canvas/50" open={live && support?.supported === false && support.reason === "ios_needs_install"} data-testid="ios-install-help">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-navy">Install on iPhone (needed for notifications)</summary>
          <ol className="space-y-2 border-t border-line px-4 py-3 text-sm text-ink">
            <li className="flex gap-2"><span className="font-bold text-brand">1</span>Open the dashboard in <strong>Safari</strong> (iOS 16.4 or later).</li>
            <li className="flex gap-2"><span className="font-bold text-brand">2</span><span>Tap the <Share className="inline size-4 align-text-bottom" aria-label="Share" /> Share button.</span></li>
            <li className="flex gap-2"><span className="font-bold text-brand">3</span><span>Choose <SquarePlus className="inline size-4 align-text-bottom" aria-hidden /> <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</span></li>
            <li className="flex gap-2"><span className="font-bold text-brand">4</span>Open <strong>Nexai NRR</strong> from your Home Screen and sign in with your password (the app keeps its own sign-in).</li>
            <li className="flex gap-2"><span className="font-bold text-brand">5</span><span>Go to Settings → Phone Notifications, press <strong>Enable Phone Notifications</strong> and choose <strong>Allow</strong>.</span></li>
          </ol>
        </details>
      </CardBody>
    </Card>
  );
}
