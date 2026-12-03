import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/*
 * Live-mode workflow pieces that run in the browser: overview figures,
 * revenue arithmetic, row mappers, the database-backed backends, and the
 * live Replies & Leads / Revenue screens. Server Actions are mocked; nothing
 * here touches a real database. Placeholder text and ids only.
 */

const actions = vi.hoisted(() => ({
  updateCampaignContentAction: vi.fn(),
  archiveCampaignAction: vi.fn(),
  recordBrevoAttemptAction: vi.fn(),
  setReplyStatusAction: vi.fn(),
  setReplyNoteAction: vi.fn(),
  archiveReplyAction: vi.fn(),
  createRevenueEntryAction: vi.fn(),
  updateRevenueStatusAction: vi.fn(),
  archiveRevenueEntryAction: vi.fn(),
}));
vi.mock("@/lib/actions/workflow", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { ToastProvider } from "@/components/ui/toast";
import { computeLiveOverview, liveClientSummaries } from "@/lib/data/live-overview";
import { campaignFromRow, replyFromRow, revenueFromRow, type CampaignRow, type ReplyRow, type RevenueEntry } from "@/lib/data/workflow-mappers";
import { createLiveCampaignBackend } from "@/lib/data/campaign-backend";
import { createLiveReplyBackend } from "@/lib/data/reply-backend";
import { DemoRepliesLeads } from "@/components/replies/demo-replies-leads";
import { LiveRevenue, parsePounds, revenueTotals } from "@/components/revenue/live-revenue";
import type { DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";
import { DRAFT_CONFIRMATION_TOKEN } from "@/lib/campaigns/preparation";

const A = "11111111-1111-4111-8111-111111111111";
const B = "55555555-5555-4555-8555-555555555555";

const campaignRow = (over: Partial<CampaignRow> = {}): CampaignRow => ({
  id: "33333333-3333-4333-8333-333333333333", client_id: A, analysis_id: null, name: "Winter reminder", target_segment: "Past customers",
  campaign_goal: "Book services", brand_tone: "Friendly", subject_lines: ["S1", "S2", 3], subject: "S1", email_body: "Hello", follow_up_email: "",
  call_to_action: "Reply", warnings: ["Check consent"], status: "draft", preparation: null, brevo_campaign_id: null, brevo_campaign_status: null,
  brevo_created_at: null, brevo_content_fingerprint: null, brevo_attempt: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T11:00:00Z", ...over,
});
const replyRow = (over: Partial<ReplyRow> = {}): ReplyRow => ({
  id: "44444444-4444-4444-8444-444444444444", client_id: A, campaign_id: null, campaign_name: "Winter reminder", target_segment: null,
  reply_text: "Yes please, book me in.", category: "interested", summary: "Wants a booking.", recommended_action: "Call personally.", warnings: [],
  lead_status: "awaiting_review", note: "", status_history: [{ status: "awaiting_review", at: "2026-12-01T12:00:00Z" }],
  created_at: "2026-12-01T12:00:00Z", updated_at: "2026-12-01T12:00:00Z", ...over,
});
const entry = (over: Partial<RevenueEntry> = {}): RevenueEntry => ({
  id: "66666666-6666-4666-8666-666666666666", clientId: A, clientName: "Client A", replyId: null, description: "Boiler service", saleDate: "2026-12-01",
  saleAmountPence: 10_000, commissionRate: 10, commissionPence: 1_000, paymentStatus: "verified", dueDate: null, paidAt: null, notes: "", createdAt: "2026-12-01T00:00:00Z", ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.values(actions).forEach((f) => f.mockReset());
});

describe("row mappers", () => {
  it("maps a campaign row to a draft that is never approved, keeping only string subject lines", () => {
    const d = campaignFromRow(campaignRow(), "Client A");
    expect(d).toMatchObject({ status: "draft", clientName: "Client A", subjectLines: ["S1", "S2"], brevoDraft: null, preparation: null });
  });

  it("only shows a Brevo draft when its id and time are recorded, and never as sent", () => {
    const d = campaignFromRow(campaignRow({ brevo_campaign_id: "123", brevo_campaign_status: "draft", brevo_created_at: "2026-12-01T12:00:00Z" }), "Client A");
    expect(d.brevoDraft).toMatchObject({ campaignId: "123", status: "draft", sent: false, scheduled: false, recipientsAttached: false });
  });

  it("maps replies with both safety flags always true, and unknown values to safe defaults", () => {
    const r = replyFromRow(replyRow({ category: "bogus", lead_status: "bogus", status_history: null }), "Client A");
    expect(r.analysis).toMatchObject({ category: "other", requires_human: true, stop_followups: true });
    expect(r.status).toBe("awaiting_review");
    expect(r.history).toHaveLength(1);
  });

  it("carries the note's save time from the audit log, only when there is a note", () => {
    expect(replyFromRow(replyRow({ note: "Rang the client." }), "Client A", "2026-12-02T22:12:31Z").noteSavedAt).toBe("2026-12-02T22:12:31Z");
    expect(replyFromRow(replyRow({ note: "" }), "Client A", "2026-12-02T22:12:31Z").noteSavedAt).toBeNull();
    expect(replyFromRow(replyRow({ note: "x" }), "Client A").noteSavedAt).toBeNull();
  });

  it("converts numeric strings from the database for revenue", () => {
    const e = revenueFromRow({
      id: "x", client_id: A, reply_id: null, description: "d", sale_date: "2026-12-01", sale_amount_pence: "123455", commission_rate: "7.50",
      commission_pence: "9259", payment_status: "invoiced", due_date: null, paid_at: null, notes: "", created_at: "2026-12-01T00:00:00Z",
    }, "Client A");
    expect(e).toMatchObject({ saleAmountPence: 123455, commissionRate: 7.5, commissionPence: 9259, paymentStatus: "invoiced" });
  });
});

describe("live overview figures", () => {
  it("are zero with no records (genuine empty state)", () => {
    const o = computeLiveOverview([], [], []);
    expect(o).toMatchObject({ campaignDrafts: 0, interestedEnquiries: 0, revenueRecoveredPence: 0, outstandingCommissionPence: 0, recentCampaigns: [], priorities: [] });
  });

  it("count only verified sales, and outstanding commission excludes paid", () => {
    const o = computeLiveOverview([], [], [
      entry({ id: "1", paymentStatus: "pending_verification", saleAmountPence: 50_000, commissionPence: 5_000 }),
      entry({ id: "2", paymentStatus: "verified" }),
      entry({ id: "3", paymentStatus: "paid", saleAmountPence: 20_000, commissionPence: 2_000 }),
      entry({ id: "4", paymentStatus: "cancelled", saleAmountPence: 99_000, commissionPence: 9_900 }),
    ]);
    expect(o.revenueRecoveredPence).toBe(30_000);
    expect(o.outstandingCommissionPence).toBe(1_000);
    expect(o.priorities.map((p) => p.kind)).toEqual(expect.arrayContaining(["review", "payment"]));
  });

  it("raise complaint/unsubscribe replies as high priority and link interested replies to their campaign", () => {
    const campaigns = [campaignFromRow(campaignRow(), "Client A")];
    const replies = [replyFromRow(replyRow(), "Client A"), replyFromRow(replyRow({ id: "r2", category: "complaint" }), "Client A")];
    const o = computeLiveOverview(campaigns, replies, []);
    expect(o.priorities[0]).toMatchObject({ kind: "replies", level: "high", clientId: A });
    expect(o.recentCampaigns[0]).toMatchObject({ status: "draft", interestedEnquiries: 1 });
    expect(o.repliesAwaitingReview).toBe(2);
  });

  it("per-client summaries use each sale's own stored commission", () => {
    const s = liveClientSummaries([], [], [entry({ commissionRate: 12.5, commissionPence: 1_250 }), entry({ id: "2", clientId: B, paymentStatus: "paid" })]);
    expect(s[A]).toMatchObject({ revenueRecoveredPence: 10_000, commissionEarnedPence: 1_250, commissionOutstandingPence: 1_250 });
    expect(s[B]).toMatchObject({ commissionPaidPence: 1_000, commissionOutstandingPence: 0 });
  });
});

describe("revenue helpers", () => {
  it("parse pounds exactly into pence", () => {
    expect(parsePounds("1,234.5")).toBe(123_450);
    expect(parsePounds("£10")).toBe(1_000);
    expect(parsePounds("0.01")).toBe(1);
    for (const bad of ["", "-1", "1.234", "abc", "1e3"]) expect(parsePounds(bad)).toBeNull();
  });

  it("totals exclude unverified and cancelled sales", () => {
    const t = revenueTotals([entry(), entry({ id: "2", paymentStatus: "pending_verification" }), entry({ id: "3", paymentStatus: "paid" })]);
    expect(t).toMatchObject({ verifiedSalesPence: 20_000, commissionEarnedPence: 2_000, commissionOutstandingPence: 1_000, commissionPaidPence: 1_000, pendingVerification: 1 });
  });
});

describe("live campaign backend", () => {
  const draft = () => campaignFromRow(campaignRow(), "Client A");

  it("sends only the campaign id to NRR 03; the server reads the saved content", () => {
    const b = createLiveCampaignBackend([draft()], {});
    expect(b.prepareBody(draft())).toEqual({ campaign_id: draft().id });
    expect(b.createDraftBody(draft(), true)).toEqual({ campaign_id: draft().id, confirmation: DRAFT_CONFIRMATION_TOKEN, acknowledge_existing: true });
  });

  it("saves edits through the server and keeps what the server returned", async () => {
    const saved: DemoCampaignDraft = { ...draft(), emailBody: "Edited", updatedAt: "2026-12-02T00:00:00Z" };
    actions.updateCampaignContentAction.mockResolvedValue({ ok: true, data: saved });
    const b = createLiveCampaignBackend([draft()], {});
    await b.saveContent(draft(), { campaignName: "Winter reminder", subject: "S1", emailBody: "Edited", followUpEmail: "", callToAction: "Reply" });
    expect(actions.updateCampaignContentAction).toHaveBeenCalledWith(draft().id, expect.objectContaining({ emailBody: "Edited" }));
    expect(b.getSnapshot()[0].emailBody).toBe("Edited");
  });

  it("surfaces a refused save (e.g. read-only role) and changes nothing", async () => {
    actions.updateCampaignContentAction.mockResolvedValue({ ok: false, code: "forbidden", message: "Your role is read-only." });
    const b = createLiveCampaignBackend([draft()], {});
    await expect(b.saveContent(draft(), { campaignName: "X", subject: "", emailBody: "Y", followUpEmail: "", callToAction: "" })).rejects.toThrow("read-only");
    expect(b.getSnapshot()[0].emailBody).toBe("Hello");
  });

  it("archives instead of deleting", async () => {
    actions.archiveCampaignAction.mockResolvedValue({ ok: true, data: undefined });
    const b = createLiveCampaignBackend([draft()], {});
    await b.discard(draft());
    expect(actions.archiveCampaignAction).toHaveBeenCalledWith(draft().id);
    expect(b.getSnapshot()).toEqual([]);
  });

  it("gives NRR 03 cards the client's real eligibility figures", () => {
    const facts = { total: 40, verifiedEligible: 12, unverified: 25, ineligible: 3 };
    expect(createLiveCampaignBackend([], { [A]: facts }).facts(draft())).toEqual({ segments: [], database: facts });
  });
});

describe("live reply backend", () => {
  it("records status changes through the server", async () => {
    const r = replyFromRow(replyRow(), "Client A");
    actions.setReplyStatusAction.mockResolvedValue({ ok: true, data: { ...r, status: "contact_required" } });
    const b = createLiveReplyBackend([r]);
    await b.setStatus(r.id, "contact_required");
    expect(actions.setReplyStatusAction).toHaveBeenCalledWith(r.id, "contact_required");
    expect(b.getSnapshot()[0].status).toBe("contact_required");
  });
});

describe("Replies & Leads (live)", () => {
  const live = (over: object = {}) => ({
    initialReplies: [] as DemoReplyRecord[],
    clients: [{ id: A, businessName: "Client A" }],
    campaigns: [{ id: "33333333-3333-4333-8333-333333333333", clientId: A, name: "Winter reminder", targetSegment: "Past customers" }],
    canEdit: true,
    ...over,
  });
  const renderLive = (over: object = {}) => render(<ToastProvider><DemoRepliesLeads segments={[]} live={live(over)} /></ToastProvider>);

  it("shows Add client when there are no clients", () => {
    renderLive({ clients: [] });
    expect(screen.getByText("No clients yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Add client/ })).toHaveAttribute("href", "/clients/new");
  });

  it("shows a genuine empty state with no demo wording", () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const { container } = renderLive();
    expect(screen.getByTestId("no-replies").textContent).toContain("No replies recorded for this client yet.");
    expect(container.textContent).not.toMatch(/demo|fictional/i);
    expect(f).not.toHaveBeenCalled();
  });

  it("sends the authorisation confirmation and campaign id, then shows the saved record", async () => {
    const saved = replyFromRow(replyRow(), "Client A");
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, analysis: saved.analysis, record: saved, meta: { test_mode: true, duration_ms: 1, completed_at: saved.createdAt } })));
    vi.stubGlobal("fetch", f);
    renderLive();
    fireEvent.click(screen.getByRole("button", { name: "Analyse Customer Reply" }));
    const form = screen.getByTestId("analyse-form");
    fireEvent.change(within(form).getByLabelText(/Campaign name/), { target: { value: "Winter reminder" } });
    fireEvent.change(within(form).getByLabelText(/Customer reply/), { target: { value: "Yes please, book me in." } });
    expect(within(form).getByRole("checkbox").closest("label")!.textContent).toContain("authorised to process");
    fireEvent.click(within(form).getByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Analyse Reply" }));
    await screen.findByTestId("reply-detail");
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ client_id: A, confirmed: true, campaign_id: "33333333-3333-4333-8333-333333333333" });
    expect(body).not.toHaveProperty("fictional_confirmed");
    expect(screen.getByRole("button", { name: "Archive record" })).toBeInTheDocument();
  });

  it("is read-only for viewers", () => {
    renderLive({ canEdit: false, initialReplies: [replyFromRow(replyRow(), "Client A")] });
    expect(screen.queryByRole("button", { name: "Analyse Customer Reply" })).toBeNull();
    expect(screen.getByRole("radio", { name: /Contact required/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Archive/ })).toBeNull();
  });
});

describe("Revenue & Commissions (live)", () => {
  const clients = [{ id: A, businessName: "Client A", commissionRate: 7.5 }];

  it("shows Add client with no clients, and an empty ledger with zero totals", () => {
    const { unmount } = render(<ToastProvider><LiveRevenue initial={[]} clients={[]} replies={[]} canEdit /></ToastProvider>);
    expect(screen.getByText("No clients yet")).toBeInTheDocument();
    unmount();
    render(<ToastProvider><LiveRevenue initial={[]} clients={clients} replies={[]} canEdit /></ToastProvider>);
    expect(screen.getByText("No sales recorded yet")).toBeInTheDocument();
    expect(screen.getAllByText("£0").length).toBeGreaterThan(0);
  });

  it("previews commission with the fixed rule and records the sale through the server", async () => {
    actions.createRevenueEntryAction.mockImplementation(async (v: { saleAmountPence: number }) => ({ ok: true, data: entry({ saleAmountPence: v.saleAmountPence, commissionRate: 7.5, commissionPence: 9259, paymentStatus: "pending_verification" }) }));
    render(<ToastProvider><LiveRevenue initial={[]} clients={clients} replies={[]} canEdit /></ToastProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Record a sale" }));
    const form = screen.getByTestId("record-sale");
    fireEvent.change(within(form).getByLabelText(/Description/), { target: { value: "Boiler service" } });
    fireEvent.change(within(form).getByLabelText(/Sale amount/), { target: { value: "1234.55" } });
    expect(within(form).getByLabelText(/Commission rate/)).toHaveValue("7.5");
    expect(screen.getByTestId("commission-preview").textContent).toContain("£92.59");
    fireEvent.click(within(form).getByRole("button", { name: "Record sale" }));
    await waitFor(() => expect(actions.createRevenueEntryAction).toHaveBeenCalledWith(expect.objectContaining({ clientId: A, saleAmountPence: 123_455, commissionRate: 7.5, paymentStatus: "pending_verification" })));
    expect(await screen.findByTestId("revenue-list")).toBeInTheDocument();
  });
});

import { LiveCampaignStudio } from "@/components/campaigns/live-campaign-studio";
import { LiveAnalysisPanel } from "@/components/contacts/live-analysis-panel";

describe("Campaign Studio (live)", () => {
  const scenarios = [{ id: "nrr-03", name: "NRR 03", label: "Connected", tone: "teal" as const }];

  it("shows a genuine empty state with no demo wording", () => {
    const { container } = render(<ToastProvider><LiveCampaignStudio scenarios={scenarios} drafts={[]} factsByClient={{}} /></ToastProvider>);
    expect(screen.getByText("No campaign drafts yet")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/demo|fictional/i);
  });

  it("shows saved drafts without demo wording, and NRR 03 receives only the campaign id", async () => {
    const draft = campaignFromRow(campaignRow({ email_body: "Hello {{ contact.FIRSTNAME|default:\"there\" }},\n\nIt has been a while." }), "Client A");
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "Campaign blocked: human approval is required" }), { status: 400 }));
    vi.stubGlobal("fetch", f);
    const { container } = render(<ToastProvider><LiveCampaignStudio scenarios={scenarios} drafts={[draft]} factsByClient={{ [A]: { total: 40, verifiedEligible: 12, unverified: 25, ineligible: 3 } }} /></ToastProvider>);
    expect(container.textContent).not.toMatch(/demo|fictional/i);
    expect(container.textContent).toContain("TEST MODE — NO EMAILS WILL BE SENT");
    expect(container.textContent).toContain("12 of 40 contacts verified eligible");
    fireEvent.click(screen.getByRole("button", { name: "Prepare Campaign" }));
    fireEvent.click(screen.getByRole("button", { name: "Run test preparation (NRR 03)" }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ campaign_id: draft.id });
  });
});

describe("NRR 01 panel (live)", () => {
  const base = { clientId: A, clientName: "Client A", verifiedEligible: 0, latest: null, canEdit: true };

  it("pre-fills NRR 02's brand tone with the editable writing brief and sends it in the existing field", async () => {
    const { RECOMMENDED_BRAND_TONE } = await import("@/lib/campaigns/writing-style");
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: false, code: "unavailable", message: "Try later." }), { status: 503 }));
    vi.stubGlobal("fetch", f);
    const latest = {
      id: "22222222-2222-4222-8222-222222222222", targetCustomer: "Homeowners", campaignGoal: "Book services", approvedOffer: null,
      meta: { completed_at: "2026-12-02T21:52:02Z", duration_ms: 9000, segments_sent: 4, contacts_summarised: 200 },
      analysis: { recommended_segment: "Past customers", reasoning: "r", campaign_strategy: "s", subject_lines: ["S"], email_draft: "E", follow_up_draft: null, call_to_action: "C", warnings: [] },
    };
    render(<LiveAnalysisPanel {...base} totalContacts={200} latest={latest} />);
    const tone = screen.getByLabelText(/Brand tone and writing style/) as HTMLTextAreaElement;
    expect(tone.value).toBe(RECOMMENDED_BRAND_TONE);
    fireEvent.change(tone, { target: { value: "Friendly and local." } });
    fireEvent.click(screen.getByRole("button", { name: "Restore recommended style" }));
    expect(tone.value).toBe(RECOMMENDED_BRAND_TONE);
    fireEvent.click(screen.getByRole("button", { name: "Create Campaign Draft" }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(Object.keys(body).sort()).toEqual(["analysis_id", "brand_tone", "client_id"]); // request contract unchanged
    expect(body.brand_tone).toBe(RECOMMENDED_BRAND_TONE);
  });

  it("asks for an import when the client has no contacts, and calls nothing", () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    render(<LiveAnalysisPanel {...base} totalContacts={0} />);
    expect(screen.getByTestId("analysis-no-contacts")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Analyse Customer Database/ })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("needs a target customer and goal, then sends only those inputs with the client id", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: false, code: "too_many_requests", message: "Limit reached." }), { status: 429 }));
    vi.stubGlobal("fetch", f);
    render(<LiveAnalysisPanel {...base} totalContacts={40} />);
    const run = screen.getByRole("button", { name: "Analyse Customer Database" });
    expect(run).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Target customer/), { target: { value: "Homeowners overdue a service" } });
    fireEvent.change(screen.getByLabelText(/Campaign goal/), { target: { value: "Book annual services" } });
    fireEvent.click(run);
    expect(await screen.findByTestId("analysis-error")).toHaveTextContent("Limit reached.");
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({
      client_id: A, target_customer: "Homeowners overdue a service", campaign_goal: "Book annual services", approved_offer: null,
    });
  });

  it("is view-only for read-only roles", () => {
    render(<LiveAnalysisPanel {...base} totalContacts={40} canEdit={false} />);
    expect(screen.queryByRole("button", { name: /Analyse/ })).toBeNull();
  });
});
