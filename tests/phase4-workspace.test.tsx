import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/*
 * Phase 4 screens: the lead workspace (live and demo), captured-reply queue,
 * duplicate protection, and revenue attribution. Server Actions are mocked;
 * no database, mailbox or AI is called. Fictional data only.
 */

const actions = vi.hoisted(() => ({
  updateCampaignContentAction: vi.fn(), archiveCampaignAction: vi.fn(), recordBrevoAttemptAction: vi.fn(),
  setReplyStatusAction: vi.fn(), setReplyNoteAction: vi.fn(), archiveReplyAction: vi.fn(),
  createRevenueEntryAction: vi.fn(), updateRevenueStatusAction: vi.fn(), archiveRevenueEntryAction: vi.fn(),
  linkReplyAction: vi.fn(), recordLeadActivityAction: vi.fn(), voidLeadActivityAction: vi.fn(), searchLeadContactsAction: vi.fn(),
  getReplyAction: vi.fn(), dismissInboundAction: vi.fn(), linkSaleAction: vi.fn(),
}));
const contactActions = vi.hoisted(() => ({ addSuppressionAction: vi.fn() }));
const demoLeads = vi.hoisted(() => ({ searchDemoLeadContactsAction: vi.fn() }));
vi.mock("@/lib/actions/demo-leads", () => demoLeads);
vi.mock("@/lib/actions/workflow", () => actions);
vi.mock("@/lib/actions/contacts", () => contactActions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { ToastProvider } from "@/components/ui/toast";
import { DemoRepliesLeads, type LiveRepliesConfig } from "@/components/replies/demo-replies-leads";
import { LiveRevenue, type RevenueReplyChoice } from "@/components/revenue/live-revenue";
import { calculateCommissionPence } from "@/lib/commission";
import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import type { LeadContact, LeadActivity } from "@/lib/replies/lead-types";
import type { RevenueEntry } from "@/lib/data/workflow-mappers";
import type { InboundItem } from "@/lib/data/lead-mappers";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const CAMPAIGN = "33333333-3333-4333-8333-333333333333";
const REPLY = "44444444-4444-4444-8444-444444444444";
const CONTACT = "55555555-5555-4555-8555-555555555555";
const INBOUND = "66666666-6666-4666-8666-666666666666";

const contact = (over: Partial<LeadContact> = {}): LeadContact => ({
  id: CONTACT, clientId: CLIENT, name: "Alex Example", email: "alex@example.test", phone: null, customerReference: "CUST-7", customerType: null,
  previousService: "Boiler service", previousCategory: "Heating", lastPurchaseDate: "2025-01-10", marketing: "eligible", suppressionReason: null,
  followupsStopped: false, ...over,
});

const record = (over: Partial<DemoReplyRecord> = {}): DemoReplyRecord => ({
  id: REPLY, clientId: CLIENT, clientName: "Fictional Plumbing", campaignName: "Winter Service", targetSegment: null,
  replyText: "Yes please, book me in for January.", status: "awaiting_review", note: "",
  analysis: { category: "interested", summary: "Wants a booking.", recommended_action: "Call personally.", requires_human: true, stop_followups: true, warnings: [] },
  history: [{ status: "awaiting_review", at: "2026-12-01T12:00:00.000Z" }], createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z",
  campaignId: null, campaignLinkedAt: null, source: "manual", receivedAt: null, contactId: null, contactLinkedAt: null, activities: [], contact: null,
  ...over,
}) as DemoReplyRecord;

const sale = (over: Partial<RevenueEntry> = {}): RevenueEntry => {
  const pence = over.saleAmountPence ?? 120_000;
  const rate = over.commissionRate ?? 10;
  return {
    id: "77777777-7777-4777-8777-777777777777", clientId: CLIENT, clientName: "Fictional Plumbing", replyId: null, description: "Boiler service",
    saleDate: "2026-12-02", saleAmountPence: pence, commissionRate: rate, commissionPence: calculateCommissionPence(pence, rate), paymentStatus: "verified",
    dueDate: null, paidAt: null, notes: "", createdAt: "2026-12-02T10:00:00Z", contactId: null, campaignId: null, verifiedAt: null, attributionUpdatedAt: null,
    ...over,
  };
};

const CAMPAIGNS = [{ id: CAMPAIGN, clientId: CLIENT, name: "Winter Service", targetSegment: "Past customers" }];

function renderLive(over: Partial<LiveRepliesConfig> = {}) {
  return render(
    <ToastProvider>
      <DemoRepliesLeads segments={[]} live={{
        initialReplies: [record()], clients: [{ id: CLIENT, businessName: "Fictional Plumbing" }], campaigns: CAMPAIGNS, canEdit: true,
        phase4: true, inbound: null, sales: [], ...over,
      }} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockReset());
  contactActions.addSuppressionAction.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("lead workspace (live)", () => {
  it("shows Not linked and the reply date as not recorded, never guessed", () => {
    renderLive();
    expect(screen.getByTestId("summary-customer").textContent).toContain("Not linked");
    expect(screen.getByTestId("summary-campaign").textContent).toContain("Not linked");
    expect(screen.getByTestId("summary-received").textContent).toContain("Not recorded");
    expect(screen.getByTestId("lead-campaign").textContent).toMatch(/no campaign record is linked/);
    expect(screen.getByTestId("inbound-status").textContent).toContain("Automatic reply capture: not activated");
    // Existing status history is unchanged.
    expect(screen.getByTestId("status-history").querySelectorAll("li")).toHaveLength(1);
  });

  it("degrades before the Phase 4 database update", () => {
    renderLive({ phase4: false, initialReplies: [record({ activities: null })] });
    expect(screen.getByTestId("lead-customer").textContent).toMatch(/Phase 4 database update/);
    expect(screen.getByTestId("actions-unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Link a customer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Record an action" })).toBeNull();
    // Campaign linking uses an existing column, so it still works.
    expect(within(screen.getByTestId("lead-campaign")).getByLabelText("Link to a campaign")).toBeInTheDocument();
  });

  it("links a campaign the person chooses", async () => {
    actions.linkReplyAction.mockResolvedValue({ ok: true, data: record({ campaignId: CAMPAIGN, campaignLinkedAt: "2026-12-01T13:00:00.000Z" }) });
    renderLive();
    const panel = screen.getByTestId("lead-campaign");
    fireEvent.change(within(panel).getByLabelText("Link to a campaign"), { target: { value: CAMPAIGN } });
    fireEvent.click(within(panel).getByRole("button", { name: "Link" }));
    await waitFor(() => expect(actions.linkReplyAction).toHaveBeenCalledWith(REPLY, { campaignId: CAMPAIGN }));
    await waitFor(() => expect(screen.getByTestId("summary-campaign").textContent).toContain("Winter Service"));
    expect(screen.getByTestId("lead-timeline").textContent).toContain("Linked to a campaign");
  });

  it("searches the client's customers and links only the one chosen", async () => {
    actions.searchLeadContactsAction.mockResolvedValue({ ok: true, data: [contact(), contact({ id: "88888888-8888-4888-8888-888888888888", name: "Alex Sample" })] });
    actions.linkReplyAction.mockResolvedValue({ ok: true, data: record({ contactId: CONTACT, contactLinkedAt: "2026-12-01T13:00:00.000Z", contact: contact() }) });
    renderLive();
    fireEvent.click(screen.getByRole("button", { name: "Link a customer" }));
    fireEvent.change(screen.getByLabelText("Find the customer"), { target: { value: "alex" } });
    fireEvent.click(within(screen.getByTestId("customer-search")).getByRole("button", { name: "Search" }));
    await screen.findByTestId("customer-results");
    expect(actions.searchLeadContactsAction).toHaveBeenCalledWith(CLIENT, "alex");
    expect(actions.linkReplyAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Link Alex Example" }));
    await waitFor(() => expect(actions.linkReplyAction).toHaveBeenCalledWith(REPLY, { contactId: CONTACT }));
    const details = await screen.findByTestId("customer-details");
    expect(details.textContent).toContain("Alex Example");
    expect(details.textContent).toContain("CUST-7");
    // Missing details say so; nothing is invented.
    expect(within(details).getByText("Telephone").nextSibling?.textContent).toBe("Not recorded");
  });

  it("separates the AI's opt-out advice from the real state and records a suppression only on confirmation", async () => {
    const unsub = { ...record().analysis, category: "unsubscribe" as const };
    contactActions.addSuppressionAction.mockResolvedValue({ ok: true, data: null });
    actions.getReplyAction.mockResolvedValue({ ok: true, data: record({ analysis: unsub, contactId: CONTACT, contact: contact({ marketing: "unsubscribed", suppressionReason: "unsubscribed" }) }) });
    renderLive({ initialReplies: [record({ analysis: unsub, contactId: CONTACT, contact: contact() })] });
    expect(screen.getByTestId("optout-ai").textContent).toMatch(/recommendation only/);
    expect(screen.getByTestId("optout-actual").textContent).toContain("Verified eligible for marketing");
    fireEvent.click(screen.getByRole("button", { name: "Record unsubscribe suppression" }));
    expect(contactActions.addSuppressionAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Record suppression" }));
    await waitFor(() => expect(contactActions.addSuppressionAction).toHaveBeenCalledWith(CONTACT, expect.objectContaining({ reason: "unsubscribed" })));
    await waitFor(() => expect(screen.getByTestId("optout-actual").textContent).toContain("Unsubscribed (suppressed)"));
    expect(screen.queryByTestId("optout-pending")).toBeNull();
  });

  it("never offers to change a suppressed customer's permission", () => {
    renderLive({ initialReplies: [record({ analysis: { ...record().analysis, category: "unsubscribe" }, contactId: CONTACT, contact: contact({ marketing: "suppressed", suppressionReason: "Do not contact" }) })] });
    expect(screen.getByTestId("optout-actual").textContent).toMatch(/Suppression always wins/);
    expect(screen.queryByRole("button", { name: /suppression/i })).toBeNull();
  });

  it("records a manual action and voids it with a reason", async () => {
    const action: LeadActivity = {
      id: "a1", replyId: REPLY, kind: "appointment_booked", occurredAt: "2026-12-01T13:00:00.000Z", scheduledFor: "2026-12-10T09:00:00.000Z",
      summary: "Booked a boiler service visit.", voidedAt: null, voidReason: null, createdAt: "2026-12-01T13:00:00.000Z",
    };
    actions.recordLeadActivityAction.mockResolvedValue({ ok: true, data: record({ activities: [action] }) });
    actions.voidLeadActivityAction.mockResolvedValue({ ok: true, data: record({ activities: [{ ...action, voidedAt: "2026-12-01T14:00:00.000Z", voidReason: "Wrong customer" }] }) });
    renderLive();
    fireEvent.click(screen.getByRole("button", { name: "Record an action" }));
    const form = screen.getByTestId("action-form");
    fireEvent.change(within(form).getByLabelText(/What happened/), { target: { value: "appointment_booked" } });
    fireEvent.change(within(form).getByLabelText(/Appointment date and time/), { target: { value: "2026-12-10T09:00" } });
    fireEvent.change(within(form).getByLabelText(/What was said or agreed/), { target: { value: "Booked a boiler service visit." } });
    fireEvent.click(within(form).getByRole("button", { name: "Save action" }));
    await waitFor(() => expect(actions.recordLeadActivityAction).toHaveBeenCalledWith(REPLY, expect.objectContaining({ kind: "appointment_booked", summary: "Booked a boiler service visit." })));
    const list = await screen.findByTestId("actions-list");
    expect(list.textContent).toContain("Appointment booked");
    expect(screen.getByTestId("lead-timeline").textContent).toContain("Booked a boiler service visit.");

    fireEvent.click(within(list).getByRole("button", { name: "Void" }));
    fireEvent.change(screen.getByLabelText("Why void this action?"), { target: { value: "Wrong customer" } });
    fireEvent.click(within(screen.getByTestId("actions-list")).getByRole("button", { name: "Void" }));
    await waitFor(() => expect(actions.voidLeadActivityAction).toHaveBeenCalledWith("a1", "Wrong customer"));
    await waitFor(() => expect(screen.getByTestId("actions-list").textContent).toContain("Voided"));
  });

  it("refuses an action dated in the future", () => {
    renderLive();
    fireEvent.click(screen.getByRole("button", { name: "Record an action" }));
    const form = screen.getByTestId("action-form");
    fireEvent.change(within(form).getByLabelText(/When/), { target: { value: "2099-01-01T09:00" } });
    fireEvent.change(within(form).getByLabelText(/What was said or agreed/), { target: { value: "Called them." } });
    expect(within(form).getByRole("button", { name: "Save action" })).toBeDisabled();
    expect(within(form).getByRole("alert").textContent).toMatch(/future/);
  });

  it("lists related sales linked to the reply or the same customer", () => {
    renderLive({
      initialReplies: [record({ contactId: CONTACT, contact: contact() })],
      sales: [sale({ replyId: REPLY }), sale({ id: "s2", description: "Radiator repair", contactId: CONTACT }), sale({ id: "s3", description: "Unrelated" })],
    });
    const list = screen.getByTestId("sales-list");
    expect(list.textContent).toContain("Boiler service");
    expect(list.textContent).toContain("Radiator repair");
    expect(list.textContent).not.toContain("Unrelated");
    expect(list.textContent).toContain("£1,200.00 × 10% = £120.00 commission");
  });

  it("warns about a duplicate reply and only re-analyses when asked", async () => {
    const f = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (!body.allow_duplicate) {
        return new Response(JSON.stringify({ ok: false, code: "duplicate_reply", message: "Already analysed.", retryable: false, existing: { id: REPLY, created_at: "2026-12-01T12:00:00.000Z" } }), { status: 409 });
      }
      return new Response(JSON.stringify({ ok: true, record: record({ id: "99999999-9999-4999-8999-999999999999" }) }), { status: 200 });
    });
    vi.stubGlobal("fetch", f);
    renderLive();
    fireEvent.click(screen.getByRole("button", { name: "Analyse Customer Reply" }));
    const form = screen.getByTestId("analyse-form");
    fireEvent.change(within(form).getByLabelText(/Campaign name/), { target: { value: "Winter Service" } });
    fireEvent.change(within(form).getByLabelText(/^Customer reply/), { target: { value: "Yes please, book me in for January." } });
    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Analyse Reply" }));
    const dup = await screen.findByTestId("reply-duplicate");
    expect(f).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dup).getByRole("button", { name: "Analyse anyway" }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toMatchObject({ allow_duplicate: true, campaign_id: CAMPAIGN });
  });

  it("sends the reply date and chosen customer only when given", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, record: record() }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    actions.searchLeadContactsAction.mockResolvedValue({ ok: true, data: [contact()] });
    renderLive({ initialReplies: [] });
    fireEvent.click(screen.getByRole("button", { name: "Analyse Customer Reply" }));
    const form = screen.getByTestId("analyse-form");
    fireEvent.change(within(form).getByLabelText(/Campaign name/), { target: { value: "Typed campaign" } });
    fireEvent.change(within(form).getByLabelText(/^Customer reply/), { target: { value: "Interested, thanks." } });
    fireEvent.change(within(form).getByLabelText(/Date the customer replied/), { target: { value: "2026-11-30T09:15" } });
    fireEvent.change(within(form).getByLabelText(/Customer \(optional\)/), { target: { value: "alex" } });
    fireEvent.click(within(form).getByRole("button", { name: "Search customers" }));
    fireEvent.click(await within(form).findByRole("button", { name: /Alex Example/ }));
    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Analyse Reply" }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const body = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ contact_id: CONTACT, campaign_id: null, received_at: new Date("2026-11-30T09:15").toISOString() });
    expect(body).not.toHaveProperty("allow_duplicate");
    expect(body).not.toHaveProperty("inbound_message_id");
  });
});

describe("captured replies queue", () => {
  const item = (over: Partial<InboundItem> = {}): InboundItem => ({
    id: INBOUND, clientId: CLIENT, receivedAt: "2026-12-01T08:00:00.000Z", subject: "Re: Winter Service", excerpt: "Yes please, January is good.",
    redactions: 1, contactId: CONTACT, campaignId: CAMPAIGN, contactMatch: "sender_email", campaignMatch: "subject", status: "pending_review",
    purgeAfter: "2026-12-31T08:00:00.000Z", ...over,
  });

  it("analyses a captured reply only when a person asks, linked to its message", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, record: record({ id: "99999999-9999-4999-8999-999999999999", source: "inbox" }) }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    renderLive({ inbound: [item(), item({ id: "u", clientId: null })] });
    const queue = screen.getByTestId("inbound-queue");
    expect(queue.textContent).toContain("1 not matched to a client (admins only)");
    expect(queue.textContent).toContain("Customer matched");
    expect(f).not.toHaveBeenCalled();
    fireEvent.click(within(queue).getByRole("button", { name: "Analyse" }));
    const form = screen.getByTestId("analyse-form");
    expect((within(form).getByLabelText(/^Customer reply/) as HTMLTextAreaElement).value).toBe("Yes please, January is good.");
    expect((within(form).getByLabelText(/Campaign name/) as HTMLInputElement).value).toBe("Winter Service");
    expect(screen.getByTestId("analyse-captured")).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Analyse Reply" }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const body = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ inbound_message_id: INBOUND });
    expect(body).not.toHaveProperty("received_at");
    await waitFor(() => expect(screen.getByTestId("inbound-queue").textContent).toContain("No captured replies waiting"));
  });

  it("dismisses with a reason", async () => {
    actions.dismissInboundAction.mockResolvedValue({ ok: true, data: null });
    renderLive({ inbound: [item()] });
    fireEvent.click(within(screen.getByTestId("inbound-queue")).getByRole("button", { name: "Dismiss" }));
    fireEvent.change(screen.getByLabelText("Why dismiss it?"), { target: { value: "Not a campaign reply" } });
    fireEvent.click(within(screen.getByTestId("inbound-queue")).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(actions.dismissInboundAction).toHaveBeenCalledWith(INBOUND, "Not a campaign reply"));
  });
});

describe("lead workspace (demo)", () => {
  afterEach(() => localStorage.clear());
  const success = {
    ok: true,
    analysis: { category: "interested", summary: "Interested.", recommended_action: "Call.", requires_human: true, stop_followups: true, warnings: [] },
    context: { client_id: "demo-client-abc-plumbing", client_name: "ABC Plumbing & Heating", campaign_name: "Winter Boiler Service Reminder", target_segment: null },
    meta: { test_mode: true, http_status: 200, duration_ms: 900, completed_at: "2026-12-01T10:00:00.000Z", response_fields: [] },
  };
  async function analyseDemo(text: string) {
    fireEvent.click(screen.getByRole("button", { name: "Analyse Customer Reply" }));
    const form = screen.getByTestId("analyse-form");
    fireEvent.change(within(form).getByLabelText(/Campaign name/), { target: { value: "Winter Boiler Service Reminder" } });
    fireEvent.change(within(form).getByLabelText(/^Customer reply/), { target: { value: text } });
    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Analyse Reply" }));
  }

  it("blocks an accidental duplicate before calling NRR 04, and links a fictional customer", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(success), { status: 200 }));
    vi.stubGlobal("fetch", f);
    render(<ToastProvider><DemoRepliesLeads segments={[]} /></ToastProvider>);
    await analyseDemo("Yes, please book my service.");
    await screen.findByTestId("reply-detail");
    expect(f).toHaveBeenCalledTimes(1);
    await analyseDemo("yes please   book my service");
    expect(await screen.findByTestId("reply-duplicate")).toBeInTheDocument();
    expect(f).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Open existing record" }));

    demoLeads.searchDemoLeadContactsAction.mockResolvedValue({ ok: true, data: [contact({ id: "demo-contact-1", clientId: "demo-client-abc-plumbing", customerReference: null, marketing: "not_eligible" })] });
    fireEvent.click(screen.getByRole("button", { name: "Link a customer" }));
    fireEvent.change(screen.getByLabelText("Find the customer"), { target: { value: "alex" } });
    fireEvent.click(within(screen.getByTestId("customer-search")).getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Link Alex Example" }));
    expect(demoLeads.searchDemoLeadContactsAction).toHaveBeenCalledWith("demo-client-abc-plumbing", "alex");
    const details = await screen.findByTestId("customer-details");
    expect(within(details).getByText("Telephone").nextSibling?.textContent).toBe("Not recorded");
    expect(within(details).getByText("Customer reference").nextSibling?.textContent).toBe("Not recorded");
    expect(screen.getByTestId("lead-sales").textContent).toContain("live mode only");
    expect(screen.getByTestId("optout-actual").textContent).toContain("Not eligible for marketing");
  });
});

describe("revenue attribution", () => {
  const replies: RevenueReplyChoice[] = [{
    id: REPLY, clientId: CLIENT, label: "Winter Service · Yes please", contactId: CONTACT, campaignId: CAMPAIGN, campaignName: "Winter Service",
    createdAt: "2026-12-01T12:00:00.000Z", status: "contact_required", analysis: { category: "interested" }, activities: [],
  }];
  const base = {
    clients: [{ id: CLIENT, businessName: "Fictional Plumbing", commissionRate: 10 }], replies, canEdit: true,
    campaigns: [{ id: CAMPAIGN, clientId: CLIENT, name: "Winter Service" }], customers: [{ id: CONTACT, clientId: CLIENT, name: "Alex Example" }],
  };

  it("shows historical and unattributed sales as Not linked and verified dates honestly", () => {
    render(<ToastProvider><LiveRevenue {...base} initial={[sale({ verifiedAt: undefined, contactId: undefined, campaignId: undefined })]} /></ToastProvider>);
    const lines = screen.getByTestId("sale-attribution-lines");
    expect(within(lines).getByTestId("attr-customer").textContent).toContain("Not linked");
    expect(within(lines).getByTestId("attr-campaign").textContent).toContain("Not linked");
    expect(within(lines).getByTestId("attr-reply").textContent).toContain("Not linked");
    expect(within(lines).getByTestId("attr-verified").textContent).toContain("date not recorded");
    expect(screen.getByTestId("report-unattributed").textContent).toContain("£1,200.00");
    expect(screen.getByTestId("report-attributed").textContent).toContain("£0.00");
    // Pre-Phase 4: no attribution editing.
    expect(screen.queryByRole("button", { name: "Attribution" })).toBeNull();
  });

  it("attributes through the linked reply and reports real figures only", () => {
    render(<ToastProvider><LiveRevenue {...base} phase4 initial={[sale({ replyId: REPLY, verifiedAt: "2026-12-03T09:00:00Z" }), sale({ id: "p", saleAmountPence: 5_000, paymentStatus: "pending_verification" })]} /></ToastProvider>);
    const lines = screen.getAllByTestId("sale-attribution-lines")[0];
    expect(within(lines).getByTestId("attr-customer").textContent).toContain("Alex Example (via reply)");
    expect(within(lines).getByTestId("attr-campaign").textContent).toContain("Winter Service (via reply)");
    expect(within(lines).getByTestId("attr-verified").textContent).toContain("3 Dec 2026");
    expect(screen.getByTestId("report-attributed").textContent).toContain("£1,200.00");
    expect(screen.getByTestId("report-revenue").textContent).toContain("£1,200.00");
    expect(screen.getByTestId("report-commission").textContent).toContain("£120.00");
    expect(screen.getByTestId("report-awaiting").textContent).toContain("1");
    const na = screen.getByTestId("report-unavailable").textContent ?? "";
    for (const label of ["Open rate", "Click rate", "Conversion rate", "Return on investment"]) expect(na).toContain(label);
  });

  it("edits only the links of a sale", async () => {
    actions.linkSaleAction.mockResolvedValue({ ok: true, data: sale({ campaignId: CAMPAIGN }) });
    render(<ToastProvider><LiveRevenue {...base} phase4 initial={[sale()]} /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Attribution" }));
    const edit = screen.getByTestId("edit-sale-links");
    fireEvent.change(within(edit).getByLabelText(/^Campaign/), { target: { value: CAMPAIGN } });
    fireEvent.click(within(edit).getByRole("button", { name: "Save attribution" }));
    await waitFor(() => expect(actions.linkSaleAction).toHaveBeenCalledWith(sale().id, { contactId: null, campaignId: CAMPAIGN, replyId: null }));
    await waitFor(() => expect(screen.getByTestId("attr-campaign").textContent).toContain("Winter Service"));
    expect(actions.updateRevenueStatusAction).not.toHaveBeenCalled();
  });

  it("records a sale with a manual campaign link and the same deterministic commission", async () => {
    actions.createRevenueEntryAction.mockResolvedValue({ ok: true, data: sale({ campaignId: CAMPAIGN, saleAmountPence: 123_455, commissionRate: 7.5 }) });
    render(<ToastProvider><LiveRevenue {...base} phase4 initial={[]} /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Record a sale" }));
    const form = screen.getByTestId("record-sale");
    fireEvent.change(within(form).getByLabelText(/^Campaign/), { target: { value: CAMPAIGN } });
    fireEvent.change(within(form).getByLabelText(/Description/), { target: { value: "Boiler service" } });
    fireEvent.change(within(form).getByLabelText(/Sale amount/), { target: { value: "1234.55" } });
    fireEvent.change(within(form).getByLabelText(/Commission rate/), { target: { value: "7.5" } });
    expect(screen.getByTestId("commission-preview").textContent).toContain("£92.59");
    fireEvent.click(within(form).getByRole("button", { name: "Record sale" }));
    await waitFor(() => expect(actions.createRevenueEntryAction).toHaveBeenCalledWith(expect.objectContaining({ campaignId: CAMPAIGN, saleAmountPence: 123_455, commissionRate: 7.5 })));
    expect(actions.createRevenueEntryAction.mock.calls[0][0]).not.toHaveProperty("contactId");
  });

  it("opens the sale form for a lead's reply", () => {
    render(<ToastProvider><LiveRevenue {...base} phase4 initial={[]} initialReplyId={REPLY} /></ToastProvider>);
    expect((within(screen.getByTestId("record-sale")).getByLabelText(/Linked reply/) as HTMLSelectElement).value).toBe(REPLY);
  });
});
