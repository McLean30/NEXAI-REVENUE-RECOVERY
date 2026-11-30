import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/toast";
import { DemoCampaignStudio, DRAFT_STATUS_LABEL } from "@/components/campaigns/demo-campaign-studio";
import { CAMPAIGNS_KEY, listDrafts, MAX_DRAFTS, saveDraft, type DemoCampaignDraft } from "@/lib/data/demo-campaign-store";

const SCENARIOS = [
  { id: "nrr-01", name: "NRR 01 – AI Customer & Campaign Analyser", label: "Connected · tested", tone: "teal" as const },
  { id: "nrr-02", name: "NRR 02 – AI Campaign Creator", label: "Connected · tested", tone: "teal" as const },
  { id: "nrr-03", name: "NRR 03 – Brevo Campaign Manager", label: "Connected · safety block tested", tone: "teal" as const },
  { id: "nrr-04", name: "NRR 04 – AI Reply Analyser", label: "Connected · awaiting live test", tone: "sky" as const },
];

function draft(over: Partial<DemoCampaignDraft> = {}): DemoCampaignDraft {
  return {
    id: "demo-campaign-test1",
    status: "demo_draft",
    clientId: "demo-client-abc-plumbing",
    clientName: "ABC Plumbing & Heating",
    campaignGoal: "Reactivate past customers",
    campaignName: "Winter boiler service reminder",
    targetSegment: "Past boiler service customers",
    targetSegmentSource: "nrr02",
    subjectLines: ["Is your boiler ready for winter?", "A quick reminder about your boiler service"],
    subject: "Is your boiler ready for winter?",
    emailBody: "Hello,\n\nIt has been a while since your last boiler service.",
    followUpEmail: "Hello again,\n\nJust a gentle reminder.",
    callToAction: "Reply to arrange a convenient time",
    warnings: ["Marketing eligibility is unverified."],
    approvedOffer: null,
    ctaUrl: null,
    createdAt: "2026-11-29T10:00:00.000Z",
    updatedAt: "2026-11-29T10:00:00.000Z",
    source: { nrr02CompletedAt: "2026-11-29T10:00:00.000Z", nrr02DurationMs: 21000, responseFields: ["campaign_name"] },
    ...over,
  };
}
export const SEGMENTS = [
  { key: "boiler_service", label: "Past boiler service customers", category: "Boiler servicing", count: 30, verifiedEligible: 0, unverified: 28, ineligible: 2 },
  { key: "bathroom_repair", label: "Past bathroom repair customers", category: "Bathroom repairs", count: 20, verifiedEligible: 0, unverified: 19, ineligible: 1 },
  { key: "heating_installation", label: "Past heating installation customers", category: "Heating installation", count: 15, verifiedEligible: 0, unverified: 15, ineligible: 0 },
  { key: "other", label: "Other historical customers", category: "General plumbing", count: 35, verifiedEligible: 0, unverified: 32, ineligible: 3 },
];
export const DATABASE = { total: 100, verifiedEligible: 0, unverified: 94, ineligible: 6 };
const renderStudio = () => render(<ToastProvider><DemoCampaignStudio scenarios={SCENARIOS} segments={SEGMENTS} database={DATABASE} /></ToastProvider>);

describe("Campaign Studio (demo)", () => {
  it("shows an empty state with a route back to the analysis", () => {
    renderStudio();
    expect(screen.getByText("No campaign drafts yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Go to Customer Databases/ })).toHaveAttribute("href", "/customer-databases");
    expect(screen.getByText(/AI-generated campaign — human review required/)).toBeInTheDocument();
  });

  it("renders every section, the status label and scenario statuses", () => {
    saveDraft(draft());
    renderStudio();
    expect(screen.getAllByText(DRAFT_STATUS_LABEL).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("campaign-name")).toHaveTextContent("Winter boiler service reminder");
    for (const id of ["section-overview", "section-subjects", "section-email", "section-followup", "section-cta", "section-warnings"]) expect(screen.getByTestId(id)).toBeInTheDocument();
    expect(screen.getAllByText("ABC Plumbing & Heating", { selector: "dd" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Marketing eligibility is unverified.")).toBeInTheDocument();
    expect(within(screen.getByTestId("scenario-status")).getByText("Connected · awaiting live test")).toBeInTheDocument();
    expect(within(screen.getByTestId("scenario-status")).getByText("Connected · safety block tested")).toBeInTheDocument();
    expect(within(screen.getByTestId("scenario-status")).queryAllByText("Not connected")).toHaveLength(0);
    // No sending-related controls exist.
    expect(screen.queryByRole("button", { name: /send|schedule|approve|import|activate/i })).toBeNull();
  });

  it("edits, saves and reopens a draft", () => {
    saveDraft(draft());
    const { unmount } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.click(screen.getByRole("radio", { name: "A quick reminder about your boiler service" }));
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: "Hello,\n\nEdited by a person." } });
    fireEvent.change(screen.getByLabelText("Call to action"), { target: { value: "Reply to this email" } });
    expect(screen.getByText("You have unsaved changes.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save demo draft" }));
    const stored = JSON.parse(localStorage.getItem(CAMPAIGNS_KEY)!)[0];
    expect(stored).toMatchObject({ subject: "A quick reminder about your boiler service", emailBody: "Hello,\n\nEdited by a person.", callToAction: "Reply to this email", status: "demo_draft" });
    unmount();
    renderStudio(); // reopen (as after a refresh)
    expect(screen.getByTestId("chosen-subject")).toHaveTextContent("A quick reminder about your boiler service");
    expect(screen.getAllByText(/Edited by a person\./).length).toBeGreaterThanOrEqual(1);
  });

  it("cancels edits without saving", () => {
    saveDraft(draft());
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: "Throwaway" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel edits" }));
    expect(screen.queryByText("Throwaway")).toBeNull();
    expect(listDrafts()[0].emailBody).toContain("It has been a while");
  });

  it("flags unapproved offers, invented links and internal notes while editing", () => {
    saveDraft(draft());
    renderStudio();
    expect(screen.getByTestId("review-flags-none")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: "There is no approved offer associated with this message. Get 20% off at www.book.example" } });
    const flags = screen.getByTestId("review-flags").textContent!;
    expect(flags).toMatch(/internal note/);
    expect(flags).toMatch(/discount or offer/);
    expect(flags).toMatch(/web link/);
  });

  it("discards a draft after confirmation", () => {
    saveDraft(draft());
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));
    expect(listDrafts()).toHaveLength(0);
    expect(screen.getByText("No campaign drafts yet")).toBeInTheDocument();
  });

  it("lists several drafts and opens the first by default", () => {
    saveDraft(draft({ id: "a", campaignName: "First" }));
    saveDraft(draft({ id: "b", campaignName: "Second" }));
    renderStudio();
    const list = screen.getByTestId("draft-list");
    expect(within(list).getAllByRole("link")).toHaveLength(2);
    expect(within(list).getByRole("link", { name: /Second/ })).toHaveAttribute("href", "/campaign-studio?draft=b");
    expect(screen.getByTestId("campaign-name")).toHaveTextContent("Second");
  });
});

describe("demo campaign store", () => {
  it("ignores corrupted storage and invalid entries", () => {
    localStorage.setItem(CAMPAIGNS_KEY, "{not json");
    expect(listDrafts()).toEqual([]);
    localStorage.setItem(CAMPAIGNS_KEY, JSON.stringify([{ id: "x", status: "approved" }, draft()]));
    expect(listDrafts().map((d) => d.id)).toEqual(["demo-campaign-test1"]);
  });
  it("always stores drafts as demo drafts and keeps at most 20", () => {
    for (let i = 0; i < MAX_DRAFTS + 3; i++) saveDraft(draft({ id: `d${i}`, status: "approved" as never }));
    const all = listDrafts();
    expect(all).toHaveLength(MAX_DRAFTS);
    expect(all.every((d) => d.status === "demo_draft")).toBe(true);
  });
});

describe("Brevo Campaign Preparation (NRR 03, test mode)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  const meta = { test_mode: true, http_status: 400, duration_ms: 1200, completed_at: "2026-11-29T12:00:00.000Z", sent_fields: [], response_fields: ["error"], human_approved: false, marketing_eligibility_verified: false, segment_contact_count: 30, verified_eligible_contacts: 0 };

  it("shows truthful statuses and the campaign summary", () => {
    saveDraft(draft());
    renderStudio();
    const section = screen.getByTestId("brevo-preparation");
    const statuses = within(section).getByTestId("preparation-statuses").textContent!;
    expect(statuses).toContain("Content: Ready for review");
    expect(statuses).toContain("Blocked — eligibility unverified");
    expect(statuses).toContain("Awaiting Brevo setup");
    expect(statuses).toContain("Not approved for sending");
    expect(section.textContent).toContain("0 of 100 verified eligible");
    expect(section.textContent).toContain("94 unverified, 6 suppressed/ineligible");
    expect(section.textContent).toContain("Not connected · awaiting Brevo setup");
    expect(within(section).queryByRole("button", { name: /send|schedule|approve|import|activate/i })).toBeNull();
  });

  it("requires saving edits first, and editing is never approval", () => {
    saveDraft(draft());
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(screen.getByRole("button", { name: "Prepare Campaign" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: "Edited." } });
    expect(within(screen.getByTestId("brevo-preparation")).getByTestId("preparation-statuses").textContent).toContain("Content: Draft");
    fireEvent.click(screen.getByRole("button", { name: "Save demo draft" }));
    expect(screen.getByRole("button", { name: "Prepare Campaign" })).toBeEnabled();
    expect(screen.getByTestId("preparation-statuses").textContent).toContain("Not approved for sending");
  });

  it("previews before calling NRR 03, and can go back to editing", () => {
    const f = respond({});
    vi.stubGlobal("fetch", f);
    saveDraft(draft());
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Prepare Campaign" }));
    const preview = screen.getByTestId("preparation-preview");
    expect(preview.textContent).toContain("DEMO MODE — NO EMAILS WILL BE SENT");
    expect(preview.textContent).toContain("Fictional customer count30");
    expect(preview.textContent).toContain("0 verified eligible, 28 unverified, 2 suppressed/ineligible");
    expect(preview.textContent).toContain("Not approved for sending (human_approved: false)");
    expect(f).not.toHaveBeenCalled();
    fireEvent.click(within(preview).getByRole("button", { name: "Back to editing" }));
    expect(screen.getByRole("button", { name: "Save demo draft" })).toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });

  it("shows an approval/eligibility refusal as an expected safety block and stores it", async () => {
    const f = respond({ ok: true, outcome: "blocked", message: "Campaign preparation blocked: Marketing eligibility and final approval must be completed before progressing.", reasons: ["Human approval required"], meta });
    vi.stubGlobal("fetch", f);
    saveDraft(draft());
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Prepare Campaign" }));
    fireEvent.click(screen.getByRole("button", { name: "Run test preparation (NRR 03)" }));
    const blocked = await screen.findByTestId("preparation-blocked");
    expect(blocked.textContent).toContain("Campaign preparation blocked: Marketing eligibility and final approval must be completed before progressing.");
    expect(blocked.textContent).toContain("expected safety block");
    expect(f).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.draft).toMatchObject({ campaign_name: "Winter boiler service reminder", subject_line: "Is your boiler ready for winter?" });
    expect(JSON.stringify(sent)).not.toMatch(/human_approved|eligibility_verified/);
    expect(listDrafts()[0].preparation).toMatchObject({ outcome: "blocked" });
  });

  it("labels a simulated draft and shows errors with a retry", async () => {
    vi.stubGlobal("fetch", respond({ ok: true, outcome: "simulated", marked_simulated: true, fields: [{ label: "campaign name", value: "Winter boiler service reminder" }], meta: { ...meta, http_status: 200 } }));
    saveDraft(draft());
    const { unmount } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Prepare Campaign" }));
    fireEvent.click(screen.getByRole("button", { name: "Run test preparation (NRR 03)" }));
    const sim = await screen.findByTestId("preparation-simulated");
    expect(sim.textContent).toContain("SIMULATED DRAFT — NOT CREATED IN BREVO");
    expect(sim.textContent).toContain("No campaign exists in Brevo");
    unmount();

    vi.stubGlobal("fetch", respond({ ok: false, code: "rejected", message: "NRR 03 rejected the request as invalid.", retryable: false, detail: "Missing required field: sender_name", missing_fields: ["sender_name"] }, 502));
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Prepare Campaign" }));
    fireEvent.click(screen.getByRole("button", { name: "Run test preparation (NRR 03)" }));
    const err = await screen.findByTestId("preparation-error");
    expect(err.textContent).toContain("Invalid request");
    expect(err.textContent).toContain("NRR 03 said: Missing required field: sender_name");
    fireEvent.click(within(err).getByRole("button", { name: "Try again" }));
    expect(screen.getByTestId("preparation-preview")).toBeInTheDocument();
  });

  it("clears an old preparation result when the content changes", () => {
    saveDraft(draft({ preparation: { outcome: "blocked", at: "2026-11-29T12:00:00.000Z", durationMs: 1, httpStatus: 400, reasons: [], fields: [], markedSimulated: false, responseFields: [] } }));
    renderStudio();
    expect(screen.getByTestId("preparation-blocked")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Call to action"), { target: { value: "Reply to arrange a time" } });
    fireEvent.click(screen.getByRole("button", { name: "Save demo draft" }));
    expect(screen.queryByTestId("preparation-blocked")).toBeNull();
    expect(listDrafts()[0].preparation).toBeNull();
  });
});

describe("Brevo first-name placeholder in Campaign Studio", () => {
  const T = '{{ contact.FIRSTNAME|default:"there" }}';
  const withToken = () => draft({ emailBody: `Hello ${T},\n\nIt has been a while since your last boiler service.`, followUpEmail: `Hello ${T},\n\nJust a gentle reminder.` });

  it("shows the stored placeholder, a fictional preview for Sarah and for no first name, and no placeholder warning", () => {
    saveDraft(withToken());
    renderStudio();
    expect(screen.getByTestId("section-email").textContent).toContain(`Hello ${T},`);
    const preview = screen.getByTestId("section-personalised-preview");
    expect(preview.textContent).toContain("fictional");
    expect(screen.getByTestId("preview-email").textContent!.startsWith("Hello Sarah,")).toBe(true);
    expect(screen.getByTestId("preview-followup").textContent!.startsWith("Hello Sarah,")).toBe(true);
    fireEvent.click(within(preview).getByRole("radio", { name: "Customer with no first name" }));
    expect(screen.getByTestId("preview-email").textContent!.startsWith("Hello there,")).toBe(true);
    expect(screen.getByTestId("review-flags-none")).toBeInTheDocument();
    expect(listDrafts()[0].emailBody).toBe(`Hello ${T},\n\nIt has been a while since your last boiler service.`);
  });

  it("keeps the exact placeholder through edit, save and reopen", () => {
    saveDraft(withToken());
    const { unmount } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    expect((screen.getByLabelText("Main email") as HTMLTextAreaElement).value.startsWith(`Hello ${T},`)).toBe(true);
    fireEvent.change(screen.getByLabelText("Call to action"), { target: { value: "Reply to arrange a time" } });
    fireEvent.click(screen.getByRole("button", { name: "Save demo draft" }));
    const stored = JSON.parse(localStorage.getItem(CAMPAIGNS_KEY)!)[0];
    expect(stored.emailBody.startsWith(`Hello ${T},`)).toBe(true);
    expect(stored.followUpEmail.startsWith(`Hello ${T},`)).toBe(true);
    expect(stored.emailBody).not.toContain("Sarah");
    unmount();
    renderStudio();
    expect(screen.getByTestId("section-email").textContent).toContain(`Hello ${T},`);
  });

  it("still flags an unknown placeholder typed by a person", () => {
    saveDraft(withToken());
    renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: `Hello ${T}, about {{ contact.LASTNAME }}` } });
    expect(screen.getByTestId("review-flags").textContent).toMatch(/placeholder/);
  });

  it("older drafts without the placeholder still load", () => {
    saveDraft(draft());
    renderStudio();
    expect(screen.getByTestId("section-personalised-preview").textContent).toContain("doesn’t use the first-name placeholder");
  });
});
