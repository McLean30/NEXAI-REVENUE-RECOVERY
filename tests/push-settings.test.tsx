import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/*
 * Settings → Push Notifications, with the browser's push APIs and our API
 * routes mocked. Checks: no permission prompt until "Enable Phone Notifications"
 * is pressed, subscription creation/removal, test sending, unsupported devices.
 */

vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "B".repeat(87));
const { PushNotificationsSettings } = await import("@/components/settings/push-notifications");
const { ToastProvider } = await import("@/components/ui/toast");

const EP = "https://fcm.googleapis.com/fcm/send/placeholder";
let api: Record<string, (body: Record<string, unknown>) => unknown>;
let devices: { id: string; label: string; enabled: boolean; failure_count: number; disabled_reason: null; last_success_at: null; created_at: string; endpoint_hash: string }[];
let browserSub: { endpoint: string; toJSON: () => object; unsubscribe: ReturnType<typeof vi.fn> } | null;
const requestPermission = vi.fn(async () => "granted" as NotificationPermission);
const subscribe = vi.fn(async () => {
  browserSub = { endpoint: EP, toJSON: () => ({ endpoint: EP, keys: { p256dh: "k", auth: "a" } }), unsubscribe: vi.fn(async () => true) };
  return browserSub;
});

async function sha(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

beforeEach(async () => {
  browserSub = null;
  devices = [];
  requestPermission.mockClear();
  subscribe.mockClear();
  const registration = { pushManager: { getSubscription: async () => browserSub, subscribe } };
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true, value: { getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration) },
  });
  vi.stubGlobal("PushManager", function PushManager() {});
  vi.stubGlobal("Notification", Object.assign(function Notification() {}, { permission: "default", requestPermission }));
  api = {
    "/api/push/devices": () => ({ ok: true, configured: true, devices }),
    "/api/push/preferences": () => ({ ok: true, preferences: { new_reply: true, interested_lead: true, callback_request: true, unsubscribe_complaint: true, campaign_error: true } }),
    "/api/push/subscribe": async () => {
      devices = [{ id: "d1", label: "Device", enabled: true, failure_count: 0, disabled_reason: null, last_success_at: null, created_at: "2026-12-02T10:00:00Z", endpoint_hash: await sha(EP) }];
      return { ok: true, device: { id: "d1" } };
    },
    "/api/push/unsubscribe": () => { devices = []; return { ok: true }; },
    "/api/push/test": () => ({ ok: true, outcome: "accepted", message: "The push service accepted the notification for delivery." }),
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => new Response(JSON.stringify(await api[url](JSON.parse(String(init.body)))))));
});
afterEach(() => vi.unstubAllGlobals());

const renderLive = () => render(<ToastProvider><PushNotificationsSettings live canEdit /></ToastProvider>);
const calls = (path: string) => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([u]) => u === path).map(([, i]) => JSON.parse(String((i as RequestInit).body)));

describe("Push Notifications settings", () => {
  it("never asks for permission just by opening Settings", async () => {
    renderLive();
    await screen.findByText("Not asked yet");
    expect(requestPermission).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(screen.getByTestId("push-no-devices")).toHaveTextContent("No device is subscribed yet");
  });

  it("asks for permission only when Enable is pressed, then registers this device", async () => {
    renderLive();
    fireEvent.click(await screen.findByRole("button", { name: "Enable Phone Notifications" }));
    await screen.findByText("Notifications enabled on this device");
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    expect(calls("/api/push/subscribe")[0]).toMatchObject({ subscription: { endpoint: EP }, device_label: expect.any(String) });
    expect(within(screen.getByTestId("push-status")).getByText("Subscribed")).toBeInTheDocument();
  });

  it("explains a denied permission and doesn't subscribe", async () => {
    requestPermission.mockResolvedValueOnce("denied");
    renderLive();
    fireEvent.click(await screen.findByRole("button", { name: "Enable Phone Notifications" }));
    expect(await screen.findByTestId("push-result")).toHaveTextContent("Notifications are blocked for this site");
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("sends a real test to the chosen device and explains what acceptance means", async () => {
    renderLive();
    fireEvent.click(await screen.findByRole("button", { name: "Enable Phone Notifications" }));
    await screen.findByText("Notifications enabled on this device");
    fireEvent.click(screen.getByRole("button", { name: "Send Test Notification" }));
    const result = await screen.findByText("Test notification sent");
    expect(result.parentElement).toHaveTextContent("doesn't by itself prove it was displayed");
    expect(calls("/api/push/test")[0]).toEqual({ subscription_id: "d1" });
  });

  it("disables notifications on this device: browser and server", async () => {
    renderLive();
    fireEvent.click(await screen.findByRole("button", { name: "Enable Phone Notifications" }));
    await screen.findByText("Notifications enabled on this device");
    const sub = browserSub!;
    fireEvent.click(screen.getByRole("button", { name: "Disable Phone Notifications on This Device" }));
    await screen.findByText("Notifications disabled on this device");
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(calls("/api/push/unsubscribe")[0]).toEqual({ endpoint: EP });
  });

  it("shows the server's test error (e.g. rate limit)", async () => {
    devices = [{ id: "d9", label: "Phone", enabled: true, failure_count: 0, disabled_reason: null, last_success_at: null, created_at: "2026-12-02T10:00:00Z", endpoint_hash: "x" }];
    api["/api/push/test"] = () => ({ ok: false, code: "too_many_requests", message: "Test limit reached (5 every 10 minutes). Please wait and try again." });
    renderLive();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send Test Notification" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send Test Notification" }));
    expect(await screen.findByTestId("push-result")).toHaveTextContent("Test limit reached");
  });

  it("saves an alert-type preference", async () => {
    api["/api/push/preferences"] = (b) => ({ ok: true, preferences: { new_reply: true, interested_lead: b.action === "set" ? false : true, callback_request: true, unsubscribe_complaint: true, campaign_error: true } });
    renderLive();
    const box = await screen.findByRole("checkbox", { name: /Interested leads/ });
    await waitFor(() => expect(box).toBeEnabled());
    fireEvent.click(box);
    await waitFor(() => expect(calls("/api/push/preferences").some((b) => b.action === "set")).toBe(true));
    expect(calls("/api/push/preferences").find((b) => b.action === "set")).toEqual({ action: "set", preferences: { interested_lead: false } });
  });

  it("on iPhone Safari (not installed), explains Add to Home Screen instead of offering Enable", async () => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1", configurable: true });
    renderLive();
    expect(await screen.findByTestId("push-unsupported")).toHaveTextContent("added to your Home Screen");
    expect(screen.getByRole("button", { name: "Enable Phone Notifications" })).toBeDisabled();
    expect(screen.getByTestId("ios-install-help")).toHaveTextContent("Add to Home Screen");
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0 Safari/537.36", configurable: true });
  });

  it("explains unsupported browsers", async () => {
    vi.stubGlobal("PushManager", undefined);
    delete (window as unknown as Record<string, unknown>).PushManager;
    renderLive();
    expect(await screen.findByTestId("push-unsupported")).toHaveTextContent("doesn't support Web Push");
  });

  it("shows a demo-mode notice and calls nothing", () => {
    render(<ToastProvider><PushNotificationsSettings live={false} canEdit /></ToastProvider>);
    expect(screen.getByText(/available in the live dashboard only/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
