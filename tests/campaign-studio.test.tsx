import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/toast";
import { DemoCampaignStudio, DRAFT_STATUS_LABEL } from "@/components/campaigns/demo-campaign-studio";
import { CAMPAIGNS_KEY, listDrafts, MAX_DRAFTS, saveDraft, type DemoCampaignDraft } from "@/lib/data/demo-campaign-store";

const SCENARIOS = [
  { id: "nrr-01", name: "NRR 01 – AI Customer & Campaign Analyser", label: "Connected · tested", tone: "teal" as const },
  { id: "nrr-02", name: "NRR 02 – AI Campaign Creator", label: "Connected · awaiting live test", tone: "sky" as const },
  { id: "nrr-03", name: "NRR 03 – Brevo Campaign Manager", label: "Not connected", tone: "slate" as const },
  { id: "nrr-04", name: "NRR 04 – AI Reply Analyser", label: "Not connected", tone: "slate" as const },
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
const renderStudio = () => render(<ToastProvider><DemoCampaignStudio scenarios={SCENARIOS} /></ToastProvider>);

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
    expect(screen.getByText("ABC Plumbing & Heating", { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByText("Marketing eligibility is unverified.")).toBeInTheDocument();
    expect(within(screen.getByTestId("scenario-status")).getByText("Connected · awaiting live test")).toBeInTheDocument();
    expect(within(screen.getByTestId("scenario-status")).getAllByText("Not connected")).toHaveLength(2);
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
    expect(screen.getByText(/Edited by a person\./)).toBeInTheDocument();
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
