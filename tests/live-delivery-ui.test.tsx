import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DeliveryView } from "@/lib/campaigns/delivery";

/* Campaign Studio's live delivery panel. Server actions and fetch are mocked; nothing is sent. */

const actions = vi.hoisted(() => ({
  getCampaignDeliveryAction: vi.fn(), approveCampaignSendAction: vi.fn(), revokeCampaignApprovalAction: vi.fn(), refreshCampaignStatusAction: vi.fn(), setClientSenderAction: vi.fn(),
}));
vi.mock("@/lib/actions/campaign-delivery", () => actions);

import { ToastProvider } from "@/components/ui/toast";
import { LiveCampaignDelivery } from "@/components/campaigns/live-delivery";

const CAMPAIGN = "22222222-2222-4222-8222-222222222222";
const FP = "f".repeat(64);
const steps = (current: string): DeliveryView["steps"] => (["draft", "review", "sync", "brevo", "approval", "send", "results"] as const).map((key, i, all) => ({
  key, label: key, state: all.indexOf(current as never) > i ? "done" : key === current ? "current" : "todo", detail: `${key} detail`,
}));
const view = (over: Partial<DeliveryView> = {}): DeliveryView => ({
  campaignId: CAMPAIGN, campaignName: "Winter service", clientName: "Example Plumbing", subject: "Time for your boiler service", archived: false,
  canManage: true, sendingEnabled: false, brevoApiConfigured: true, nrr03Configured: true, captureDirect: false,
  sender: { name: "Example Plumbing", email: "hello@exampleplumbing.test" }, replyTo: "replies+nrr-a1b2c3d4e5f6@exampleplumbing.test", replyToProblem: null,
  audience: { listId: 41, listName: "NRR list", syncedAt: "2026-12-10T11:00:00Z", recipients: 3, currentRecipients: 3, matches: true, problem: null,
    excluded: { suppressed: 1, ineligible: 0, unverified: 1, excluded: 0, leftOutOverlap: 0 } },
  contentFingerprint: "c", contentChangedSinceDraft: false, draft: null, approval: null, send: null, brevoError: null, stats: null, checkedAt: null,
  approvalFingerprint: null, steps: steps("brevo"), ...over,
});
const draft = { brevoCampaignId: "5", live: true, createdAt: "2026-12-10T12:00:00Z", verifiedAt: "2026-12-10T12:00:01Z", brevoStatus: "draft", listId: 41,
  senderEmail: "hello@exampleplumbing.test", replyTo: "replies+nrr-a1b2c3d4e5f6@exampleplumbing.test", recipients: 3 };
const show = (props: { editing?: boolean; dirty?: boolean } = {}) =>
  render(<ToastProvider><LiveCampaignDelivery campaignId={CAMPAIGN} editing={props.editing ?? false} dirty={props.dirty ?? false} /></ToastProvider>);

beforeEach(() => { Object.values(actions).forEach((f) => f.mockReset()); vi.unstubAllGlobals(); });

describe("live delivery panel", () => {
  it("shows the steps, sender, Reply-To, audience and exclusions", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view() });
    show();
    await screen.findByTestId("delivery-steps");
    expect(screen.getByTestId("step-brevo").dataset.state).toBe("current");
    expect(screen.getByTestId("delivery-facts").textContent).toContain("hello@exampleplumbing.test");
    expect(screen.getByTestId("delivery-reply-to").textContent).toBe("replies+nrr-a1b2c3d4e5f6@exampleplumbing.test");
    expect(screen.getByTestId("delivery-audience").textContent).toContain("3 recipients · list 41");
    expect(screen.getByTestId("delivery-exclusions").textContent).toContain("1 suppressed");
  });
  it("creating the live draft needs every confirmation and posts them to the server", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view() });
    const f = vi.fn(async () => Response.json({ ok: true, outcome: "created", brevoCampaignId: "5", verified: true, problems: [] }));
    vi.stubGlobal("fetch", f);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Create live Brevo draft" }));
    const box = screen.getByTestId("live-draft-confirm");
    const go = within(box).getByRole("button", { name: "Create unsent Brevo draft" });
    expect(go).toBeDisabled();
    for (const c of within(box).getAllByRole("checkbox")) fireEvent.click(c);
    expect(go).toBeEnabled();
    fireEvent.click(go);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/campaigns/live-draft");
    expect(JSON.parse(String(init.body))).toEqual({ campaign_id: CAMPAIGN, confirmation: "create-live-brevo-draft", acknowledge_existing: false,
      confirmations: { content_reviewed: true, audience_reviewed: true, sender_confirmed: true } });
  });
  it("approval sends the server's fingerprint after the four confirmations", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view({ draft, approvalFingerprint: FP, steps: steps("approval") }) });
    actions.approveCampaignSendAction.mockResolvedValue({ ok: true, data: undefined });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Review and approve" }));
    const box = screen.getByTestId("approve-confirm");
    for (const c of within(box).getAllByRole("checkbox")) fireEvent.click(c);
    fireEvent.click(within(box).getByRole("button", { name: "Approve for sending" }));
    await waitFor(() => expect(actions.approveCampaignSendAction).toHaveBeenCalledWith({ campaignId: CAMPAIGN, fingerprint: FP, reviewed: { content: true, audience: true, sender: true, replyTo: true } }));
  });
  it("with sending switched off the Send button is disabled and explains why", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view({ draft, approvalFingerprint: FP, approval: { approvedAt: "2026-12-10T12:05:00Z", current: true }, steps: steps("send") }) });
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    show();
    expect(await screen.findByRole("button", { name: /Send campaign/ })).toBeDisabled();
    expect(screen.getByTestId("sending-disabled").textContent).toContain("switched off");
    expect(f).not.toHaveBeenCalled();
  });
  it("sending needs the typed recipient count, then posts once", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view({ draft, sendingEnabled: true, approvalFingerprint: FP, approval: { approvedAt: "2026-12-10T12:05:00Z", current: true }, steps: steps("send") }) });
    const f = vi.fn(async () => Response.json({ ok: true, outcome: "sent", brevoCampaignId: "5", recipients: 3 }));
    vi.stubGlobal("fetch", f);
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Send campaign/ }));
    const box = screen.getByTestId("send-confirm");
    const go = within(box).getByRole("button", { name: "Send now" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "2" } });
    expect(go).toBeDisabled();
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "3" } });
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ campaign_id: CAMPAIGN, confirmation: "send-approved-campaign", approval_fingerprint: FP, confirm_recipients: 3 });
  });
  it("other staff see the status but no actions; unsaved edits lock the actions", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view({ canManage: false }) });
    show();
    await screen.findByTestId("delivery-steps");
    expect(screen.queryByTestId("delivery-actions")).toBeNull();
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view() });
    show({ dirty: true });
    expect((await screen.findAllByText(/Save your changes first/)).length).toBeGreaterThan(0);
  });
  it("sent: shows the time, recipients and Brevo results", async () => {
    actions.getCampaignDeliveryAction.mockResolvedValue({ ok: true, data: view({ draft: { ...draft, brevoStatus: "sent" }, approval: { approvedAt: "2026-12-10T12:05:00Z", current: false },
      send: { status: "sent", requestedAt: "2026-12-10T12:10:00Z", sentAt: "2026-12-10T12:10:02Z" }, stats: { sent: 3, delivered: 3, uniqueViews: 2 }, steps: steps("results") }) });
    show();
    expect((await screen.findByTestId("delivery-send")).textContent).toMatch(/Sent .* to 3 recipients/);
    expect(screen.getByTestId("delivery-stats").textContent).toContain("delivered 3");
    expect(screen.queryByRole("button", { name: /Send campaign/ })).toBeNull();
  });
});
