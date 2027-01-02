import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const actions = vi.hoisted(() => ({
  updateSmsCampaignAction: vi.fn(async () => ({ ok: true, data: undefined })),
  moveSmsCampaignAction: vi.fn(async () => ({ ok: true, data: undefined })),
  approveSmsCampaignAction: vi.fn(async () => ({ ok: true, data: { count: 2 } })),
  runSmsBatchAction: vi.fn(async () => ({ ok: true, data: { outcome: "simulated", simulation: true, recipients: 2, repeat: false } })),
  createSmsCampaignAction: vi.fn(async () => ({ ok: true, data: { id: "x" } })),
  registerSmsDeviceAction: vi.fn(async () => ({ ok: true, data: undefined })),
  updateSmsDeviceAction: vi.fn(async () => ({ ok: true, data: undefined })),
}));
vi.mock("@/lib/actions/sms", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

const { SmsCampaignWorkspace } = await import("@/components/sms/sms-campaign-workspace");
const { SmsHealth } = await import("@/components/sms/sms-health");
const { SmsPhonePreview } = await import("@/components/sms/sms-phone-preview");
const { ToastProvider } = await import("@/components/ui/toast");
const { assessDevice } = await import("@/lib/sms/device-health");

const switches = { enabled: false, makeEnabled: false, sendEnabled: false, simulation: true, deviceConfigured: false, batchSize: 20, dailyLimit: 100, quietStartHour: 20, quietEndHour: 9 };
const base = {
  id: "00000000-0000-4000-8000-000000000001", clientId: "c", clientName: "ABC Heating", name: "Winter", body: "Hi {first_name}, ABC Heating here. Reply STOP to opt out.",
  state: "review" as const, testMode: false, testNumbers: [], segmentId: null, scheduledFor: null, batchSize: 20, approvedAt: null, approvedCount: null, approved: false,
  pausedReason: null, linkedCampaignId: null, audience: { total: 5, eligible: 2, excluded: { no_mobile: 2, sms_opt_out: 1 } }, segments: [], batches: [],
  delivery: { total: 0, delivered: 0, failed: 0, pending: 0, uncertain: 0, deliveryRate: null }, canManage: true, isAdmin: true,
  sampleRecipient: { first_name: "Jamie", previous_service: null, next_service_due: null },
  schedules: [] as { id: string; runAt: string; status: string; lastResult: Record<string, unknown> | null; due: boolean }[],
  uncertain: [] as { batchId: string; messageId: string; firstName: string | null; phoneMasked: string }[],
};
const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

describe("SMS campaign workspace", () => {
  it("shows the simulation banner, audience, exclusions and a personalised phone preview", () => {
    wrap(<SmsCampaignWorkspace campaign={base} switches={switches} />);
    expect(screen.getByText(/Simulation only — no texts can be sent/)).toBeInTheDocument();
    expect(screen.getByText("Opted out of SMS")).toBeInTheDocument();
    expect(screen.getByText("No mobile number")).toBeInTheDocument();
    expect(screen.getByLabelText("Phone preview")).toHaveTextContent("Hi Jamie, ABC Heating here.");
    expect(screen.getByRole("button", { name: "Submit for approval" })).toBeEnabled();
  });

  it("blocks submission when the message lacks opt-out wording, and offers to add it", () => {
    wrap(<SmsCampaignWorkspace campaign={{ ...base, body: "Hi, ABC Heating here." }} switches={switches} />);
    expect(screen.getByText(/Include opt-out wording/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit for approval" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add opt-out wording" }));
    expect((screen.getByLabelText(/SMS text/) as HTMLTextAreaElement).value).toMatch(/Reply STOP to opt out\.$/);
  });

  it("requires typing the recipient count to approve", async () => {
    wrap(<SmsCampaignWorkspace campaign={{ ...base, state: "approval" }} switches={switches} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve…" }));
    const dialog = screen.getByRole("alertdialog");
    const confirm = within(dialog).getByRole("button", { name: "Approve" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Number of recipients/), { target: { value: "3" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Number of recipients/), { target: { value: "2" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await vi.waitFor(() => expect(actions.approveSmsCampaignAction).toHaveBeenCalledWith(base.id, 2));
  });

  it("operators can't approve; they see who must", () => {
    wrap(<SmsCampaignWorkspace campaign={{ ...base, state: "approval", isAdmin: false }} switches={switches} />);
    expect(screen.queryByRole("button", { name: "Approve…" })).toBeNull();
    expect(screen.getByText(/Waiting for an owner or admin/)).toBeInTheDocument();
  });

  it("labels batch runs as simulations and warns about uncertain batches", () => {
    wrap(<SmsCampaignWorkspace campaign={{ ...base, state: "approval", approved: true, approvedCount: 2 }} switches={switches} />);
    expect(screen.getByRole("button", { name: /Run next batch \(simulation\)/ })).toBeInTheDocument();
    wrap(<SmsCampaignWorkspace campaign={{ ...base, state: "uncertain", approved: true, pausedReason: null }} switches={switches} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/never resent automatically/);
  });
});

describe("phone preview", () => {
  it("shows characters, encoding and parts", () => {
    render(<SmsPhonePreview text={"a".repeat(161)} sender="ABC" />);
    expect(screen.getByText(/161 characters · GSM-7 · 2 parts/)).toBeInTheDocument();
  });
});

describe("SMS Health", () => {
  it("shows unknown when there is no recent heartbeat, and critical warnings", () => {
    const now = new Date();
    const stale = { device_id: "tb-1", observed_at: new Date(now.getTime() - 20 * 3_600_000).toISOString(), online: true, battery_percent: 90, sending_available: true };
    const bad = { device_id: "tb-2", observed_at: now.toISOString(), online: true, battery_percent: 4, charging: false, connectivity: "none" as const, sending_available: false };
    const view = (id: string, hb: typeof stale | typeof bad) => ({ id, label: `Phone ${id}`, deviceRef: hb.device_id, authorised: true, paused: false, pausedReason: null, dailyLimit: 200, usedToday: 0, gateway: null, lastAvailability: null, latest: hb, assessment: assessDevice(hb, now), history: [] });
    render(<ToastProvider><SmsHealth devices={[view("a", stale), view("b", bad)]} switches={switches} isAdmin /></ToastProvider>);
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
    expect(screen.getByText(/more than 13 hours old/)).toBeInTheDocument();
    expect(screen.getByText(/Battery critically low/)).toBeInTheDocument();
    expect(screen.getByText(/Recommendation: pause SMS sending/)).toBeInTheDocument();
    expect(screen.getByText("Live sending off")).toBeInTheDocument();
  });
});
