import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("server-only", () => ({}));
const actions = vi.hoisted(() => ({
  updateSmsControlsAction: vi.fn(async () => ({ ok: true, data: undefined })),
  saveClientSmsSettingsAction: vi.fn(async () => ({ ok: true, data: undefined })),
  scheduleSmsCampaignAction: vi.fn(async () => ({ ok: true, data: { scheduleId: "s" } })),
  setSmsScheduleStatusAction: vi.fn(async () => ({ ok: true, data: undefined })),
  runDueScheduleAction: vi.fn(async () => ({ ok: true, data: { ran: false, reason: "not_due" } })),
  resolveUncertainBatchAction: vi.fn(async () => ({ ok: true, data: { remaining: 0 } })),
}));
vi.mock("@/lib/actions/sms", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

const { freshAvailability } = await import("@/lib/sms/device-health");
const { requestAvailabilityCheck, availabilityCheckEnabled } = await import("@/lib/sms/availability");
const { runDueSchedule } = await import("@/lib/sms/scheduler");
const { parseNrr07Response } = await import("@/lib/sms/nrr07");
const { maskPhone, londonDayStart } = await import("@/lib/data/sms");
const { SmsControlsCard, ClientSmsSettingsCard } = await import("@/components/sms/sms-controls");
const { SmsReconcilePanel, SmsSchedulePanel } = await import("@/components/sms/sms-schedule-panel");
const { ToastProvider } = await import("@/components/ui/toast");

const now = new Date("2026-12-19T12:00:00Z");
const ok = { device_id: "d", online: true, battery_percent: 80, connectivity: "wifi" as const, sending_available: true };

describe("fresh availability before real sending", () => {
  it("only a pre-send check from the last 10 minutes counts", () => {
    expect(freshAvailability({ ...ok, observed_at: "2026-12-19T11:58:00Z", check_kind: "pre_send" }, now)).toEqual({ ok: true });
    expect(freshAvailability({ ...ok, observed_at: "2026-12-19T11:58:00Z", check_kind: "scheduled" }, now).ok).toBe(false);
    expect(freshAvailability({ ...ok, observed_at: "2026-12-19T11:58:00Z" }, now).ok).toBe(false);
    expect(freshAvailability({ ...ok, observed_at: "2026-12-19T11:40:00Z", check_kind: "pre_send" }, now).ok).toBe(false);
    expect(freshAvailability({ ...ok, observed_at: "2026-12-19T11:58:00Z", check_kind: "pre_send", sending_available: false }, now).ok).toBe(false);
    expect(freshAvailability(null, now).ok).toBe(false);
  });

  it("requests NRR 09B once with check_kind pre_send, and only when enabled", async () => {
    const env = { NRR_SMS_AVAILABILITY_CHECK_ENABLED: "true", MAKE_API_ZONE: "eu2.make.com", MAKE_API_TOKEN: "test-token-not-real-0123456789" };
    expect(availabilityCheckEnabled({})).toBe(false);
    expect(await requestAvailabilityCheck("textbee-01", { env: {} })).toEqual({ requested: false, reason: "disabled" });
    const f = vi.fn(async () => Response.json({ executionId: "exec_0123456789" }));
    const r = await requestAvailabilityCheck("textbee-01", { env, fetchImpl: f as unknown as typeof fetch });
    expect(r.requested && r.run).toEqual({ kind: "started", executionId: "exec_0123456789" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://eu2.make.com/api/v2/scenarios/9292507/run");
    expect(JSON.parse(String(init.body)).data).toMatchObject({ device_id: "textbee-01", check_kind: "pre_send" });
  });
});

describe("NRR 07 per-recipient results", () => {
  it("keeps customer_id + phone_number per recipient and recognises partial acceptance", () => {
    const r = parseNrr07Response(JSON.stringify({
      request_id: "r1", status: "partially_accepted", simulation: false, accepted_count: 1,
      messages: [{ customer_id: "b", phone_number: "+447700900002", status: "accepted", provider_message_id: "p2" }, { customer_id: "a", phone_number: "+447700900001", status: "failed", error: "Invalid number" }],
    }), { requestId: "r1", simulation: false });
    expect(r.outcome).toBe("partially_accepted");
    expect(r.perMessage.map((m) => [m.customer_id, m.phone_number, m.status])).toEqual([["b", "+447700900002", "accepted"], ["a", "+447700900001", "failed"]]);
  });
});

describe("scheduled jobs", () => {
  it("does nothing when the database won't claim the job (not due, approval changed…)", async () => {
    const rpc = vi.fn(async () => ({ data: { claimed: false, reason: "approval_changed" }, error: null }));
    expect(await runDueSchedule({ rpc }, "s1")).toEqual({ ran: false, reason: "approval_changed" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("helpers", () => {
  it("masks numbers for reconciliation and finds London midnight across BST", () => {
    expect(maskPhone("+447700900123")).toBe("+447700••••23");
    expect(londonDayStart(new Date("2026-12-19T12:34:56Z")).toISOString()).toBe("2026-12-19T00:00:00.000Z");
    expect(londonDayStart(new Date("2026-07-01T12:00:00Z")).toISOString()).toBe("2026-06-30T23:00:00.000Z");
  });
});

const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

describe("controls UI", () => {
  it("needs a reason and a confirmation for an emergency shutdown", async () => {
    wrap(<SmsControlsCard controls={{ sendingPaused: false, pausedReason: null, emergencyShutdown: false, shutdownReason: null, shutdownAt: null }} />);
    const btn = screen.getByRole("button", { name: "Emergency shutdown…" });
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getAllByLabelText(/Reason/)[1], { target: { value: "Wrong message went out" } });
    fireEvent.click(btn);
    fireEvent.click(screen.getByRole("button", { name: "Shut down SMS" }));
    await vi.waitFor(() => expect(actions.updateSmsControlsAction).toHaveBeenCalledWith(expect.objectContaining({ emergencyShutdown: true, shutdownReason: "Wrong message went out" })));
  });
  it("saves per-client limits and quiet hours", async () => {
    wrap(<ClientSmsSettingsCard clients={[{ clientId: "c1", clientName: "ABC Heating", smsEnabled: false, dailyLimit: 100, batchSize: 20, quietStartHour: 20, quietEndHour: 9, senderLabel: null, isDefault: true }]} />);
    fireEvent.change(screen.getByLabelText(/Daily limit/), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(actions.saveClientSmsSettingsAction).toHaveBeenCalledWith({ clientId: "c1", smsEnabled: false, dailyLimit: 50, batchSize: 20, quietStartHour: 20, quietEndHour: 9 }));
  });
});

const campaign = {
  id: "00000000-0000-4000-8000-000000000001", clientId: "c", clientName: "ABC", name: "W", body: "ABC STOP", state: "approval" as const, testMode: false,
  testNumbers: [], segmentId: null, scheduledFor: null, batchSize: 20, approvedAt: null, approvedCount: 2, approved: true, pausedReason: null,
  linkedCampaignId: null, audience: { total: 2, eligible: 2, excluded: {} }, segments: [], batches: [],
  delivery: { total: 0, delivered: 0, failed: 0, pending: 0, uncertain: 0, deliveryRate: null }, canManage: true, isAdmin: true, sampleRecipient: null,
  schedules: [] as { id: string; runAt: string; status: string; lastResult: Record<string, unknown> | null; due: boolean }[],
  uncertain: [] as { batchId: string; messageId: string; firstName: string | null; phoneMasked: string }[],
};

describe("schedule and reconciliation panels", () => {
  it("lets an approved campaign be scheduled, then paused or cancelled", () => {
    const { unmount } = wrap(<SmsSchedulePanel c={campaign} />);
    expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
    unmount();
    wrap(<SmsSchedulePanel c={{ ...campaign, schedules: [{ id: "s1", runAt: "2099-01-01T10:00:00Z", status: "scheduled", lastResult: null, due: false }] }} />);
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run due job now" })).toBeNull(); // not due yet
  });
  it("requires an outcome for every uncertain recipient and a note", async () => {
    wrap(<SmsReconcilePanel c={{ ...campaign, uncertain: [{ batchId: "b1", messageId: "00000000-0000-4000-8000-0000000000aa", firstName: "Sam", phoneMasked: "+447700••••23" }] }} />);
    const save = screen.getByRole("button", { name: "Save reconciliation" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Outcome for Sam/), { target: { value: "not_sent" } });
    fireEvent.change(screen.getByLabelText(/How did you check/), { target: { value: "Checked the Textbee sent folder" } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await vi.waitFor(() => expect(actions.resolveUncertainBatchAction).toHaveBeenCalledWith("b1", [{ messageId: "00000000-0000-4000-8000-0000000000aa", status: "not_sent" }], "Checked the Textbee sent folder", campaign.id));
  });
});
