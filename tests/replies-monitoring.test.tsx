import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

/*
 * Monitoring captured replies on Replies & Leads (live): new server data shows
 * up on refresh without a reload or deployment, inbox leads show their client,
 * campaign, sender, subject, message, classification and review status,
 * unmatched replies and incomplete classifications are visible for a person,
 * and nothing contacts anyone. Server Actions and the router are mocked;
 * fictional data only.
 */

const actions = vi.hoisted(() => ({
  setReplyStatusAction: vi.fn(), setReplyNoteAction: vi.fn(), archiveReplyAction: vi.fn(), linkReplyAction: vi.fn(),
  recordLeadActivityAction: vi.fn(), voidLeadActivityAction: vi.fn(), searchLeadContactsAction: vi.fn(), getReplyAction: vi.fn(),
  dismissInboundAction: vi.fn(), assignInboundAction: vi.fn(), linkSaleAction: vi.fn(),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/workflow", () => actions);
vi.mock("@/lib/actions/contacts", () => ({ addSuppressionAction: vi.fn() }));
vi.mock("@/lib/actions/demo-leads", () => ({ searchDemoLeadContactsAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh }), useSearchParams: () => new URLSearchParams() }));

import { ToastProvider } from "@/components/ui/toast";
import { DemoRepliesLeads, classificationState, CLASSIFICATION_GRACE_MS, type LiveRepliesConfig } from "@/components/replies/demo-replies-leads";
import { createLiveReplyBackend } from "@/lib/data/reply-backend";
import { withInboundDetails } from "@/lib/data/lead-loaders";
import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import type { InboundItem } from "@/lib/data/lead-mappers";
import type { LeadContact } from "@/lib/replies/lead-types";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const CAMPAIGN = "33333333-3333-4333-8333-333333333333";
const LOADED = "2026-12-10T12:00:00.000Z";

const contact: LeadContact = {
  id: "55555555-5555-4555-8555-555555555555", clientId: CLIENT, name: "Alex Testcustomer", email: "alex.e2e@example.test", phone: null,
  customerReference: null, customerType: null, previousService: null, previousCategory: null, lastPurchaseDate: null, marketing: "not_eligible",
  suppressionReason: null, followupsStopped: false,
};
const record = (over: Partial<DemoReplyRecord> = {}): DemoReplyRecord => ({
  id: "44444444-4444-4444-8444-444444444444", clientId: CLIENT, clientName: "NRR E2E Test Client (fictional)", campaignName: "E2E test: boiler service (fictional)",
  targetSegment: null, replyText: "Yes please, can you quote?", status: "awaiting_review", note: "",
  analysis: { category: "interested", summary: "Wants a quote.", recommended_action: "Call personally.", requires_human: true, stop_followups: true, warnings: [] },
  history: [{ status: "awaiting_review", at: "2026-12-10T11:58:00.000Z" }], createdAt: "2026-12-10T11:58:00.000Z", updatedAt: "2026-12-10T11:58:00.000Z",
  meta: { durationMs: 0, completedAt: "2026-12-10T11:58:00.000Z" },
  campaignId: CAMPAIGN, campaignLinkedAt: null, source: "inbox", receivedAt: "2026-12-10T11:55:00.000Z", contactId: contact.id, contactLinkedAt: null,
  activities: [], contact, subject: "Re: E2E test: time for your boiler service", inboundMessageId: "66666666-6666-4666-8666-666666666666",
  ...over,
}) as DemoReplyRecord;
const item = (over: Partial<InboundItem> = {}): InboundItem => ({
  id: "77777777-7777-4777-8777-777777777777", clientId: CLIENT, receivedAt: "2026-12-10T11:30:00.000Z", capturedAt: "2026-12-10T11:31:00.000Z",
  subject: "Re: E2E test: time for your boiler service", excerpt: "Do you cover my area?", redactions: 0, contactId: null, campaignId: CAMPAIGN,
  contactMatch: "none", campaignMatch: "reference", status: "pending_review", purgeAfter: "2027-01-09T11:31:00.000Z", routingWarning: null, ...over,
});
const config = (over: Partial<LiveRepliesConfig> = {}): LiveRepliesConfig => ({
  initialReplies: [record()], clients: [{ id: CLIENT, businessName: "NRR E2E Test Client (fictional)" }],
  campaigns: [{ id: CAMPAIGN, clientId: CLIENT, name: "E2E test: boiler service (fictional)", targetSegment: "" }],
  canEdit: true, phase4: true, inbound: [], sales: [], loadedAt: LOADED, ...over,
});
const view = (live: LiveRepliesConfig) => <ToastProvider><DemoRepliesLeads segments={[]} live={live} /></ToastProvider>;

beforeEach(() => { Object.values(actions).forEach((f) => f.mockReset()); refresh.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe("refreshing brings in new replies (no reload, no deployment)", () => {
  it("a newer server render adds newly saved leads and newly captured messages to the open page", () => {
    const { rerender } = render(view(config()));
    expect(screen.getAllByTestId("reply-list")[0].querySelectorAll("li")).toHaveLength(1);
    const newer = record({ id: "88888888-8888-4888-8888-888888888888", replyText: "Please remove me from your list.", createdAt: "2026-12-10T12:05:00.000Z", updatedAt: "2026-12-10T12:05:00.000Z",
      analysis: { category: "unsubscribe", summary: "Asks to unsubscribe.", recommended_action: "Record suppression.", requires_human: true, stop_followups: true, warnings: [] } });
    rerender(view(config({ initialReplies: [newer, record()], inbound: [item()], loadedAt: "2026-12-10T12:06:00.000Z" })));
    const list = screen.getByTestId("reply-list");
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(list.textContent).toContain("Please remove me from your list.");
    expect(screen.getByTestId("inbound-queue").textContent).toContain("Do you cover my area?");
  });
  it("the Refresh button re-reads the server data and shows when it was read", () => {
    render(view(config()));
    const bar = screen.getByTestId("live-refresh");
    expect(bar.textContent).toContain("Updated");
    fireEvent.click(within(bar).getByRole("button", { name: /Refresh/ }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("backend sync: the server decides the list; a newer local edit is kept and an archived reply stays hidden", async () => {
    const a = record();
    const b = record({ id: "99999999-9999-4999-8999-999999999999", createdAt: "2026-12-10T12:01:00.000Z" });
    const backend = createLiveReplyBackend([a, b]);
    actions.archiveReplyAction.mockResolvedValue({ ok: true });
    await backend.remove(b.id);
    const edited = { ...a, status: "contact_required" as const, updatedAt: "2026-12-10T12:10:00.000Z" };
    actions.setReplyStatusAction.mockResolvedValue({ ok: true, data: edited });
    await backend.setStatus(a.id, "contact_required");
    const c = record({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", createdAt: "2026-12-10T12:20:00.000Z" });
    expect(backend.sync?.([a, b, c])).toBe(true);
    expect(backend.getSnapshot().map((r) => [r.id, r.status])).toEqual([[c.id, "awaiting_review"], [a.id, "contact_required"]]);
    expect(backend.sync?.([a, b, c])).toBe(false);
  });
});

describe("an inbox lead shows everything needed to review it", () => {
  it("client, campaign, sender, subject, message, classification and human-review status", () => {
    render(view(config()));
    expect(screen.getByTestId("reply-list-email").textContent).toBe("Alex Testcustomer · Re: E2E test: time for your boiler service");
    expect(screen.getByTestId("summary-customer").textContent).toContain("alex.e2e@example.test");
    expect(screen.getByTestId("summary-subject").textContent).toContain("Re: E2E test: time for your boiler service");
    expect(screen.getByTestId("summary-campaign").textContent).toContain("E2E test: boiler service (fictional)");
    expect(screen.getByTestId("summary-received").textContent).not.toContain("Not recorded");
    expect(screen.getByTestId("summary-review").textContent).toContain("Awaiting review");
    expect(screen.getByTestId("lead-summary").textContent).toContain("captured automatically");
    expect(screen.getAllByText("Yes please, can you quote?").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Interested customer").length).toBeGreaterThan(0);
  });
  it("a sender who isn't one of the client's customers is shown as not linked (their address isn't stored)", () => {
    render(view(config({ initialReplies: [record({ contact: null, contactId: null })] })));
    expect(screen.getByTestId("summary-customer").textContent).toMatch(/Not linked.*address isn.t stored/);
  });
  it("subject and received time come from the captured message (read-only)", async () => {
    const select = vi.fn(() => ({ in: async () => ({ data: [{ id: "66666666-6666-4666-8666-666666666666", subject: "Re: Hello", received_at: "2026-12-10T11:00:00.000Z" }], error: null }) }));
    const db = { from: vi.fn(() => ({ select })) };
    const [out] = await withInboundDetails(db, [record({ subject: undefined, receivedAt: null })]);
    expect(out).toMatchObject({ subject: "Re: Hello", receivedAt: "2026-12-10T11:00:00.000Z" });
    expect(db.from).toHaveBeenCalledWith("nrr_inbound_messages");
    const failing = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: { code: "42501" } }) }) }) };
    const original = record({ subject: undefined });
    expect(await withInboundDetails(failing, [original])).toEqual([original]);
  });
});

describe("anything that needs a person is visible", () => {
  it("a routed reply still unclassified after the grace period is flagged for manual analysis", () => {
    render(view(config({ inbound: [item()] })));
    const queue = screen.getByTestId("inbound-queue");
    expect(within(queue).getByTestId("classification-incomplete").textContent).toMatch(/classification didn.t complete/);
    expect(within(queue).getByTestId("inbound-subject").textContent).toBe("Re: E2E test: time for your boiler service");
    expect(within(queue).getByRole("button", { name: "Analyse" })).toBeEnabled();
  });
  it("classification state: being classified, then needs a person; never for unmatched", () => {
    const fresh = item({ capturedAt: new Date(Date.parse(LOADED) - 60_000).toISOString() });
    expect(classificationState(fresh, LOADED)).toBe("classifying");
    expect(classificationState(item({ capturedAt: new Date(Date.parse(LOADED) - CLASSIFICATION_GRACE_MS - 1).toISOString() }), LOADED)).toBe("needs_person");
    expect(classificationState(item({ clientId: null, status: "unmatched" }), LOADED)).toBeNull();
  });
  it("unmatched replies are listed for an admin with the reason, subject and Assign / Dismiss", () => {
    render(view(config({ inbound: [item({ id: "u1", clientId: null, status: "unmatched", campaignId: null, routingWarning: "recipient_mismatch", subject: "Re: something" })] })));
    const unmatched = screen.getByTestId("unmatched-queue");
    expect(unmatched.textContent).toContain("Re: something");
    expect(within(unmatched).getByRole("button", { name: /Assign to/ })).toBeInTheDocument();
    expect(within(unmatched).getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });
});

describe("nothing contacts anyone", () => {
  it("rendering, refreshing and opening leads makes no network call and offers no send or reply action", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { rerender } = render(view(config({ inbound: [item()] })));
    rerender(view(config({ inbound: [item()], loadedAt: "2026-12-10T12:30:00.000Z" })));
    fireEvent.click(within(screen.getByTestId("live-refresh")).getByRole("button", { name: /Refresh/ }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^(Send|Reply|Email customer|Send campaign)/i })).toBeNull();
    expect(screen.getByTestId("replies-banner").textContent).toContain("nothing here contacts customers");
  });
});

describe("opened from a phone alert", () => {
  it("shows the reply's client and highlights the captured reply", () => {
    const OTHER = "99999999-1111-4111-8111-111111111111";
    render(view(config({
      clients: [{ id: OTHER, businessName: "Another client" }, { id: CLIENT, businessName: "NRR E2E Test Client (fictional)" }],
      inbound: [item()], initialClientId: CLIENT, highlightInboundId: item().id,
    })));
    expect((screen.getByLabelText("Client") as HTMLSelectElement).value).toBe(CLIENT);
    const li = screen.getByTestId("inbound-queue").querySelector(`[data-highlighted="true"]`);
    expect(li?.textContent).toContain("From your phone alert");
    expect(li?.textContent).toContain("Do you cover my area?");
  });
});
