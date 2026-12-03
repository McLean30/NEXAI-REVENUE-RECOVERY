import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/*
 * Phase 3 · Campaign Studio editing, persistence, statuses, content checks and
 * personalisation. Fictional fixtures only. Server Actions are mocked and no
 * Make.com or Brevo endpoint is ever called.
 */

const actions = vi.hoisted(() => ({
  updateCampaignContentAction: vi.fn(),
  archiveCampaignAction: vi.fn(),
  recordBrevoAttemptAction: vi.fn(),
}));
vi.mock("@/lib/actions/workflow", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { ToastProvider } from "@/components/ui/toast";
import { DemoCampaignStudio } from "@/components/campaigns/demo-campaign-studio";
import { LiveCampaignStudio } from "@/components/campaigns/live-campaign-studio";
import { CAMPAIGNS_KEY, listDrafts, saveDraft, type DemoCampaignDraft } from "@/lib/data/demo-campaign-store";
import { campaignFromRow, type CampaignRow } from "@/lib/data/workflow-mappers";
import { campaignWorkflow, editState } from "@/lib/campaigns/workflow-status";
import { contentFingerprint } from "@/lib/campaigns/preparation";
import { issueCount, reviewFlags, followUpRepeats, repeatedPhrase, type CopyFields } from "@/lib/campaigns/review-checks";
import { BREVO_FIRSTNAME_TOKEN, NRR_FIRSTNAME_MARKER, finaliseFirstNameMarker, previewPersonalisation } from "@/lib/campaigns/personalisation";
import { parseNrr02Response } from "@/lib/integrations/nrr02-response";

const T = BREVO_FIRSTNAME_TOKEN;
const SCENARIOS = [{ id: "nrr-02", name: "NRR 02 – AI Campaign Creator", label: "Connected · tested", tone: "teal" as const }];
const BODY = `Hello ${T},\n\nIt's been a while since we last serviced your boiler, so we wanted to check in before winter.\n\nJust reply and we'll find a time that suits you.\n\nKind regards,\nPlaceholder Heating`;
const FOLLOW = `Hello ${T},\n\nA quick nudge in case our last note got buried. Reply any time.\n\nPlaceholder Heating`;

function draft(over: Partial<DemoCampaignDraft> = {}): DemoCampaignDraft {
  return {
    id: "demo-campaign-p3", status: "demo_draft", clientId: "demo-client", clientName: "Placeholder Heating", campaignGoal: "Book services",
    campaignName: "Winter reminder", targetSegment: "Dormant boiler customers", targetSegmentSource: "nrr02",
    subjectLines: ["Is your boiler ready for winter?", "Time for a boiler check?", "A quick note from Placeholder Heating"],
    subject: "Is your boiler ready for winter?", emailBody: BODY, followUpEmail: FOLLOW, callToAction: "Reply to this email to book",
    warnings: ["Check eligibility before sending."], approvedOffer: null, ctaUrl: null,
    createdAt: "2026-12-03T09:00:00.000Z", updatedAt: "2026-12-03T09:00:00.000Z", editedAt: null,
    source: { nrr02CompletedAt: "2026-12-03T09:00:00.000Z", nrr02DurationMs: 9000, responseFields: [] },
    ...over,
  };
}
const SEGMENTS = [{ key: "boiler", label: "Dormant boiler customers", category: "Boiler", count: 30, verifiedEligible: 0, unverified: 30, ineligible: 0 }];
const DATABASE = { total: 30, verifiedEligible: 0, unverified: 30, ineligible: 0 };
const renderDemo = () => render(<ToastProvider><DemoCampaignStudio scenarios={SCENARIOS} segments={SEGMENTS} database={DATABASE} /></ToastProvider>);
const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save (demo )?draft/ }));

beforeEach(() => localStorage.clear());
afterEach(() => vi.clearAllMocks());

describe("workflow status (existing states only)", () => {
  it("starts as Generated and Awaiting review, with approval not available and no Brevo draft", () => {
    saveDraft(draft());
    renderDemo();
    const badges = screen.getByTestId("campaign-badges").textContent!;
    expect(badges).toContain("Generated");
    expect(badges).toContain("Awaiting review");
    expect(badges).not.toMatch(/Approved|Sent/);
    expect(screen.getByTestId("step-approval")).toHaveAttribute("data-state", "blocked");
    expect(screen.getByTestId("step-approval")).toHaveTextContent("Not recorded in this app");
    expect(screen.getByTestId("step-brevo")).toHaveAttribute("data-state", "todo");
  });

  it("shows Unsaved changes while editing, then Edited after saving", () => {
    saveDraft(draft());
    renderDemo();
    edit();
    fireEvent.change(screen.getByLabelText("Call to action"), { target: { value: "Reply to arrange a visit" } });
    expect(screen.getByTestId("campaign-badges")).toHaveTextContent("Unsaved changes");
    expect(screen.getByTestId("step-save")).toHaveAttribute("data-state", "current");
    save();
    expect(screen.getByTestId("campaign-badges")).toHaveTextContent("Edited");
    expect(listDrafts()[0].editedAt).toEqual(expect.any(String));
  });

  it("saving without changes doesn't mark a draft as edited", async () => {
    saveDraft(draft());
    const { createDemoCampaignBackend } = await import("@/lib/data/campaign-backend");
    const b = createDemoCampaignBackend([], DATABASE);
    const d = listDrafts()[0];
    await b.saveContent(d, { campaignName: d.campaignName, subject: d.subject, emailBody: d.emailBody, followUpEmail: d.followUpEmail, callToAction: d.callToAction });
    expect(listDrafts()[0].editedAt).toBeNull();
  });

  it("reports a current unsent Brevo draft, and an out-of-date one after edits", () => {
    const d = draft();
    const fp = contentFingerprint({ campaignName: d.campaignName, subject: d.subject, emailBody: d.emailBody, followUpEmail: d.followUpEmail, callToAction: d.callToAction, targetSegment: d.targetSegment });
    const brevoDraft = { campaignId: "42", campaignName: d.campaignName, status: "draft" as const, sender: "x", createdAt: d.createdAt, contentFingerprint: fp, testMode: true as const, recipientsAttached: false as const, sent: false as const, scheduled: false as const };
    expect(campaignWorkflow({ ...d, brevoDraft }, { dirty: false, issues: 0, live: true }).badges.map((b) => b.label)).toContain("Prepared as unsent Brevo draft");
    const stale = campaignWorkflow({ ...d, brevoDraft, callToAction: "Changed" }, { dirty: false, issues: 0, live: true });
    expect(stale.badges.map((b) => b.label)).toContain("Brevo draft out of date");
    expect(stale.steps.find((s) => s.key === "brevo")!.state).toBe("warning");
  });

  it("derives Edited from the live column, and stays cautious without it", () => {
    const row = (over: Partial<CampaignRow>) => ({
      id: "33333333-3333-4333-8333-333333333333", client_id: "c", analysis_id: null, name: "n", target_segment: "s", campaign_goal: "", brand_tone: "",
      subject_lines: [], subject: "", email_body: "b", follow_up_email: "", call_to_action: "", warnings: [], status: "draft" as const, preparation: null,
      brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null, brevo_content_fingerprint: null, brevo_attempt: null,
      created_at: "2026-12-03T09:00:00Z", updated_at: "2026-12-03T09:30:00Z", ...over,
    });
    expect(campaignFromRow(row({ content_edited_at: "2026-12-03T09:20:00Z" }), "C").editedAt).toBe("2026-12-03T09:20:00Z");
    expect(editState(campaignFromRow(row({ content_edited_at: "2026-12-03T09:20:00Z" }), "C"))).toBe("edited");
    expect(editState(campaignFromRow(row({ content_edited_at: null }), "C"))).toBe("generated");
    const untracked = campaignFromRow(row({}), "C");
    expect("editedAt" in untracked).toBe(false);
    expect(editState(untracked)).toBe("updated"); // only "updated", never claims a person edited it
    expect(editState(campaignFromRow(row({ updated_at: "2026-12-03T09:00:01Z" }), "C"))).toBe("generated");
  });
});

describe("subject lines", () => {
  it("compares three suggestions with lengths, selects one, then allows own wording", () => {
    saveDraft(draft());
    renderDemo();
    for (const i of [0, 1, 2]) expect(screen.getByTestId(`subject-option-${i}`)).toHaveTextContent(/\d+ characters/);
    expect(screen.getByRole("radio", { name: "Time for a boiler check?" })).toBeDisabled(); // view mode
    edit();
    fireEvent.click(screen.getByRole("radio", { name: "Time for a boiler check?" }));
    const input = screen.getByLabelText("Chosen subject line") as HTMLInputElement;
    expect(input.value).toBe("Time for a boiler check?");
    expect(screen.queryByTestId("subject-own-wording")).toBeNull();
    fireEvent.change(input, { target: { value: "Time for your winter boiler check?" } });
    expect(screen.getByTestId("subject-own-wording")).toBeInTheDocument();
    expect(screen.getByTestId("subject-count")).toHaveTextContent("34/60");
    save();
    expect(listDrafts()[0].subject).toBe("Time for your winter boiler check?");
    expect(listDrafts()[0].subjectLines).toEqual(draft().subjectLines); // AI suggestions kept unchanged
  });

  it("explains when the AI returned no subject suggestions", () => {
    saveDraft(draft({ subjectLines: [], subject: "" }));
    renderDemo();
    expect(screen.getByTestId("no-subject-suggestions")).toBeInTheDocument();
  });
});

describe("editing and persistence", () => {
  it("demo: edits every field, saves and reopens without losing anything", () => {
    saveDraft(draft());
    const { unmount } = renderDemo();
    edit();
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Winter reminder v2" } });
    fireEvent.click(screen.getByRole("radio", { name: "A quick note from Placeholder Heating" }));
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: `Hello ${T},\n\nEdited main email.\n\nPlaceholder Heating` } });
    fireEvent.change(screen.getByLabelText("Follow-up email"), { target: { value: `Hello ${T},\n\nEdited follow-up.\n\nPlaceholder Heating` } });
    fireEvent.change(screen.getByLabelText("Call to action"), { target: { value: "Reply to arrange a visit" } });
    save();
    unmount();
    renderDemo();
    const stored = JSON.parse(localStorage.getItem(CAMPAIGNS_KEY)!)[0];
    expect(stored).toMatchObject({
      campaignName: "Winter reminder v2", subject: "A quick note from Placeholder Heating", callToAction: "Reply to arrange a visit",
      emailBody: `Hello ${T},\n\nEdited main email.\n\nPlaceholder Heating`, followUpEmail: `Hello ${T},\n\nEdited follow-up.\n\nPlaceholder Heating`,
    });
    expect(screen.getByTestId("campaign-name")).toHaveTextContent("Winter reminder v2");
    expect(screen.getByTestId("chosen-subject")).toHaveTextContent("A quick note from Placeholder Heating");
    expect(screen.getByTestId("section-email")).toHaveTextContent("Edited main email.");
    expect(screen.getByTestId("section-followup")).toHaveTextContent("Edited follow-up.");
  });

  it("a newly generated draft is stored separately and never replaces saved edits", () => {
    saveDraft(draft({ emailBody: `Hello ${T},\n\nMy own words.\n\nPlaceholder Heating`, editedAt: "2026-12-03T10:00:00.000Z" }));
    saveDraft(draft({ id: "demo-campaign-new", campaignName: "Fresh AI draft" }));
    expect(listDrafts().find((d) => d.id === "demo-campaign-p3")!.emailBody).toContain("My own words.");
    renderDemo();
    expect(screen.getByTestId("edits-protected")).toHaveTextContent("never replace changes");
  });

  it("live: saves through the server action with the exact Brevo placeholder, then shows the saved version", async () => {
    const row = {
      id: "33333333-3333-4333-8333-333333333333", client_id: "11111111-1111-4111-8111-111111111111", analysis_id: null, name: "Winter reminder",
      target_segment: "Dormant boiler customers", campaign_goal: "", brand_tone: "", subject_lines: ["Is your boiler ready?"], subject: "Is your boiler ready?",
      email_body: BODY, follow_up_email: "", call_to_action: "Reply to book", warnings: [], status: "draft" as const, preparation: null,
      brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null, brevo_content_fingerprint: null, brevo_attempt: null,
      created_at: "2026-12-03T09:00:00Z", updated_at: "2026-12-03T09:00:00Z", content_edited_at: null,
    };
    const initial = campaignFromRow(row, "Placeholder Heating");
    const newBody = `Hello ${T},\n\nA person edited this.\n\nPlaceholder Heating`;
    actions.updateCampaignContentAction.mockImplementation(async (_id: string, c: Record<string, string>) => ({
      ok: true, data: campaignFromRow({ ...row, email_body: c.emailBody, subject: c.subject, updated_at: "2026-12-03T10:00:00Z", content_edited_at: "2026-12-03T10:00:00Z" }, "Placeholder Heating"),
    }));
    render(<ToastProvider><LiveCampaignStudio scenarios={SCENARIOS} drafts={[initial]} factsByClient={{}} /></ToastProvider>);
    edit();
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: newBody } });
    save();
    await waitFor(() => expect(actions.updateCampaignContentAction).toHaveBeenCalledTimes(1));
    expect(actions.updateCampaignContentAction.mock.calls[0][1]).toEqual({
      campaignName: "Winter reminder", subject: "Is your boiler ready?", emailBody: newBody, followUpEmail: "", callToAction: "Reply to book",
    });
    await waitFor(() => expect(screen.getByTestId("section-email")).toHaveTextContent("A person edited this."));
    expect(screen.getByTestId("campaign-badges")).toHaveTextContent("Edited");
  });

  it("live: a failed save keeps the edits on screen and says it wasn't saved", async () => {
    actions.updateCampaignContentAction.mockResolvedValue({ ok: false, code: "error", message: "The campaign couldn't be saved." });
    const d = campaignFromRow({
      id: "33333333-3333-4333-8333-333333333333", client_id: "c", analysis_id: null, name: "n", target_segment: "s", campaign_goal: "", brand_tone: "",
      subject_lines: ["S"], subject: "S", email_body: BODY, follow_up_email: "", call_to_action: "Reply", warnings: [], status: "draft", preparation: null,
      brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null, brevo_content_fingerprint: null, brevo_attempt: null,
      created_at: "2026-12-03T09:00:00Z", updated_at: "2026-12-03T09:00:00Z",
    }, "C");
    render(<ToastProvider><LiveCampaignStudio scenarios={SCENARIOS} drafts={[d]} factsByClient={{}} /></ToastProvider>);
    edit();
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: "Unsaved words" } });
    save();
    expect(await screen.findByText("The campaign couldn't be saved.")).toBeInTheDocument();
    expect((screen.getByLabelText("Main email") as HTMLTextAreaElement).value).toBe("Unsaved words");
    expect(screen.getByText("You have unsaved changes.")).toBeInTheDocument();
  });

  it("offers no send, schedule or approve controls anywhere", () => {
    saveDraft(draft());
    renderDemo();
    edit();
    expect(screen.queryByRole("button", { name: /\bsend\b|schedule|approve|activate/i })).toBeNull();
  });
});

describe("content checks", () => {
  const good: CopyFields = { subject: "Is your boiler ready for winter?", emailBody: BODY, followUpEmail: FOLLOW, callToAction: "Reply to this email to book" };
  const ctx = { approvedOffer: null, ctaUrl: null, businessName: "Placeholder Heating" };
  const check = (over: Partial<CopyFields>) => reviewFlags({ ...good, ...over }, ctx);

  it("raises nothing for plain, honest copy", () => {
    expect(check({})).toEqual([]);
  });
  it.each([
    ["You agreed to receive updates from us.", "permission_claim", "fix"],
    ["You signed up to hear about our services.", "permission_claim", "fix"],
    ["As one of our loyal customers, we wanted to say hello.", "loyalty_claim", "review"],
    ["Book now for just £49.", "unapproved_offer", "fix"],
    ["Visit www.placeholder.example to book.", "invented_link", "fix"],
    ["We noticed you haven't booked lately.", "customer_history_claim", "review"],
    ["This is not a marketing email.", "non_marketing_claim", "fix"],
  ])("flags %s", (text, code, severity) => {
    const f = check({ emailBody: `${BODY}\n\n${text}` }).find((x) => x.code === code);
    expect(f).toMatchObject({ severity });
  });
  it("flags repeated wording and a follow-up that repeats the main email, as style tips only", () => {
    const repetitive = `Hello ${T},\n\nWe can service your boiler soon. Our engineers can service your boiler soon.\n\nPlaceholder Heating`;
    expect(repeatedPhrase(repetitive)).toContain("service your boiler");
    expect(check({ emailBody: repetitive }).find((f) => f.code === "repetitive")).toMatchObject({ severity: "tip" });
    expect(followUpRepeats(BODY, BODY)).toBe(true);
    expect(followUpRepeats(BODY, FOLLOW)).toBe(false);
    const flags = check({ followUpEmail: BODY });
    expect(flags.find((f) => f.code === "followup_repeats")).toMatchObject({ severity: "tip", suggestion: expect.any(String) });
    expect(issueCount(flags)).toBe(0); // style never counts as an issue
  });
  it("flags personalisation in the subject or call to action, a missing call to action, and the AI marker left in an edit", () => {
    expect(check({ subject: `${T}, is your boiler ready?` }).find((f) => f.code === "personalisation_outside_body")).toMatchObject({ severity: "fix" });
    expect(check({ callToAction: "" }).find((f) => f.code === "missing_cta")).toMatchObject({ severity: "review" });
    const marker = check({ emailBody: BODY.replace(T, NRR_FIRSTNAME_MARKER) });
    expect(marker.find((f) => f.code === "wrong_personalisation")).toBeTruthy();
  });
  it("style-only suggestions don't block preparation and are shown separately", () => {
    saveDraft(draft({ emailBody: `Hello ${T},\n\nWe'd love to hear from you, valued customer.\n\nPlaceholder Heating` }));
    renderDemo();
    expect(screen.getByTestId("review-flags-none")).toBeInTheDocument();
    expect(screen.getByTestId("review-tips")).toHaveTextContent(/generic or salesy/);
    expect(screen.getByRole("button", { name: "Prepare Campaign" })).toBeEnabled();
  });
  it("shows must-fix issues with a suggestion", () => {
    saveDraft(draft());
    renderDemo();
    edit();
    fireEvent.change(screen.getByLabelText("Main email"), { target: { value: `${BODY}\n\nYou gave us permission to email you.` } });
    const item = within(screen.getByTestId("review-flags")).getByText(/gave permission/).closest("li")!;
    expect(item).toHaveAttribute("data-severity", "fix");
    expect(item).toHaveTextContent("Suggestion:");
  });
  it("never changes the saved text", () => {
    const d = draft({ emailBody: `${BODY}\n\nGet 20% off!` });
    saveDraft(d);
    renderDemo();
    expect(listDrafts()[0].emailBody).toBe(d.emailBody);
  });
});

describe("personalisation", () => {
  it("NRR 02's marker becomes the exact Brevo token, and nothing else changes", () => {
    const p = parseNrr02Response(JSON.stringify({
      campaign_name: "Winter", target_segment: "Dormant", subject_lines: ["A", "B", "C"], call_to_action: "Reply", warnings: [],
      email_body: `Hello ${NRR_FIRSTNAME_MARKER},\n\nText.`, follow_up_email: `Hi ${NRR_FIRSTNAME_MARKER}, again.`,
    }));
    expect(p.ok && p.campaign.email_body).toBe(`Hello ${T},\n\nText.`);
    expect(p.ok && p.campaign.follow_up_email).toBe(`Hi ${T}, again.`);
    expect(finaliseFirstNameMarker("No marker here.")).toBe("No marker here.");
  });
  it("rejects a response missing the marker or using another placeholder", () => {
    const base = { campaign_name: "W", subject_lines: ["A"], call_to_action: "Reply", warnings: [] };
    expect(parseNrr02Response(JSON.stringify({ ...base, email_body: "Hello there." }))).toMatchObject({ ok: false, code: "invalid_personalisation" });
    expect(parseNrr02Response(JSON.stringify({ ...base, email_body: `Hello ${NRR_FIRSTNAME_MARKER}, {{ contact.LASTNAME }}` }))).toMatchObject({ ok: false, code: "invalid_personalisation" });
    expect(parseNrr02Response(JSON.stringify({ ...base, subject_lines: [`Hi ${NRR_FIRSTNAME_MARKER}`], email_body: `Hello ${NRR_FIRSTNAME_MARKER}` }))).toMatchObject({ ok: false, code: "invalid_personalisation" });
  });
  it("previews a readable greeting, uses the 'there' fallback, and never invents a name", () => {
    expect(previewPersonalisation(`Hello ${T},`, "Sam")).toBe("Hello Sam,");
    expect(previewPersonalisation(`Hello ${T},`, null)).toBe("Hello there,");
    expect(previewPersonalisation(`Hello ${T},`, "   ")).toBe("Hello there,");
  });
  it("the phone preview is readable while the Brevo-ready text keeps the exact token", () => {
    saveDraft(draft());
    renderDemo();
    expect(screen.getByTestId("preview-email").textContent!.startsWith("Hello Sarah,")).toBe(true);
    expect(screen.getByTestId("preview-cta")).toHaveTextContent("Reply to this email to book");
    expect(screen.getByTestId("brevo-ready-email").textContent).toBe(BODY);
    expect(screen.getByTestId("brevo-ready-followup").textContent).toBe(FOLLOW);
    fireEvent.click(screen.getByRole("radio", { name: "Customer with no first name" }));
    expect(screen.getByTestId("preview-email").textContent!.startsWith("Hello there,")).toBe(true);
  });
  it("flags unresolved placeholders in the preview", () => {
    saveDraft(draft({ emailBody: `${BODY}\n\nSee {booking_link}` }));
    renderDemo();
    expect(screen.getByTestId("preview-unresolved")).toHaveTextContent("{booking_link}");
  });
  it("the token survives edit, save and reopen in the demo store", () => {
    saveDraft(draft());
    const { unmount } = renderDemo();
    edit();
    fireEvent.change(screen.getByLabelText("Call to action"), { target: { value: "Reply any time" } });
    save();
    unmount();
    expect(listDrafts()[0].emailBody).toBe(BODY);
    expect(listDrafts()[0].followUpEmail).toBe(FOLLOW);
  });
});
