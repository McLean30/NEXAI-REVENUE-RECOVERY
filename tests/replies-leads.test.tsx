import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/toast";
import { DemoRepliesLeads, ANALYSIS_LABEL } from "@/components/replies/demo-replies-leads";
import { listReplies, REPLIES_KEY } from "@/lib/data/demo-reply-store";

const SEGMENTS = ["Past boiler service customers", "Past bathroom repair customers", "Past heating installation customers", "Other historical customers"];
const renderPage = () => render(<ToastProvider><DemoRepliesLeads segments={SEGMENTS} /></ToastProvider>);
const success = (category: string, warnings: string[] = []) => ({
  ok: true,
  analysis: { category, summary: `Customer reply classified as ${category}.`, recommended_action: "Contact the customer personally to discuss availability.", requires_human: true, stop_followups: true, warnings },
  context: { client_id: "demo-client-abc-plumbing", client_name: "ABC Plumbing & Heating", campaign_name: "Winter Boiler Service Reminder", target_segment: "Past boiler service customers" },
  meta: { test_mode: true, http_status: 200, duration_ms: 1200, completed_at: "2026-11-30T10:00:00.000Z", response_fields: [] },
});
const stubFetch = (body: unknown, status = 200) => {
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", f);
  return f;
};

async function analyse(reply = "Hi, I would be interested in booking a boiler service.") {
  fireEvent.click(screen.getByRole("button", { name: "Analyse Customer Reply" }));
  const form = screen.getByTestId("analyse-form");
  fireEvent.change(within(form).getByLabelText(/Campaign name/), { target: { value: "Winter Boiler Service Reminder" } });
  fireEvent.change(within(form).getByLabelText(/Target segment/), { target: { value: "Past boiler service customers" } });
  fireEvent.change(within(form).getByLabelText(/Customer reply/), { target: { value: reply } });
  fireEvent.click(within(form).getByRole("checkbox"));
  fireEvent.click(within(form).getByRole("button", { name: "Analyse Reply" }));
}

describe("Replies & Leads (demo)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the demo banner and calls nothing on open", () => {
    const f = stubFetch({});
    renderPage();
    expect(screen.getByTestId("replies-banner").textContent).toContain("DEMO MODE — fictional replies only");
    expect(screen.getByText(/No replies analysed yet/)).toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });

  it("shows an empty state for clients without a fictional database", () => {
    renderPage();
    fireEvent.change(screen.getByLabelText("Client"), { target: { value: "demo-client-brightside-dental" } });
    expect(screen.getByText("No fictional replies for Brightside Dental Studio")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Analyse Customer Reply" })).toBeNull();
  });

  it("requires campaign, reply text and the fictional confirmation, and blocks contact details", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Analyse Customer Reply" }));
    const form = screen.getByTestId("analyse-form");
    const submit = within(form).getByRole("button", { name: "Analyse Reply" });
    expect(submit).toBeDisabled();
    fireEvent.change(within(form).getByLabelText(/Campaign name/), { target: { value: "Winter" } });
    fireEvent.change(within(form).getByLabelText(/Customer reply/), { target: { value: "Call me on 07700 900123" } });
    fireEvent.click(within(form).getByRole("checkbox"));
    expect(within(form).getByText(/Remove email addresses and telephone numbers/)).toBeInTheDocument();
    expect(submit).toBeDisabled();
    fireEvent.change(within(form).getByLabelText(/Customer reply/), { target: { value: "Yes please, interested." } });
    expect(submit).toBeEnabled();
  });

  it("analyses an interested reply, stores it awaiting review (never auto-booked) and shows A–F", async () => {
    const f = stubFetch(success("interested"));
    renderPage();
    await analyse();
    const detail = await screen.findByTestId("reply-detail");
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("/api/nrr04/analyse-reply");
    const sent = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent).toEqual({ client_id: "demo-client-abc-plumbing", campaign_name: "Winter Boiler Service Reminder", target_segment: "Past boiler service customers", reply_text: "Hi, I would be interested in booking a boiler service.", fictional_confirmed: true });
    expect(detail.textContent).toContain(ANALYSIS_LABEL);
    expect(within(detail).getByTestId("detail-category").textContent).toContain("Interested customer");
    expect(within(detail).getByTestId("detail-summary").textContent).toContain("classified as interested");
    expect(within(detail).getByTestId("detail-action").textContent).toContain("Contact the customer personally");
    expect(within(detail).getByTestId("detail-human").textContent).toContain("Human review required");
    expect(within(detail).getByTestId("detail-followups").textContent).toContain("Automated follow-ups stopped");
    expect(within(detail).getByTestId("detail-followups").textContent).toContain("does not mean Brevo or any email platform has been updated");
    expect(within(detail).getByTestId("detail-warnings").textContent).toContain("no warnings");
    const stored = listReplies()[0];
    expect(stored.status).toBe("awaiting_review");
    expect(screen.getByRole("radio", { name: /Awaiting review/ })).toBeChecked();
  });

  it("flags unsubscribe and complaint replies", async () => {
    stubFetch(success("unsubscribe"));
    const { unmount } = renderPage();
    await analyse("Please remove me from your mailing list.");
    expect((await screen.findByTestId("flag-unsubscribe")).textContent).toContain("Marketing suppression must be recorded before any future communication");
    unmount();
    stubFetch(success("complaint", ["Customer is unhappy with a previous visit"]));
    renderPage();
    await analyse("I'm very unhappy with the last service.");
    expect((await screen.findByTestId("flag-complaint")).textContent).toContain("personal escalation required");
    expect(screen.getByTestId("detail-warnings").textContent).toContain("Customer is unhappy");
  });

  it("shows safe errors, saves nothing, and allows a manual retry", async () => {
    const f = stubFetch({ ok: false, code: "unsafe_response", message: "The AI analysis didn't confirm that human review is required and follow-ups are stopped, so it wasn't used. Please try again.", retryable: true, missing_fields: ["requires_human must be true"] }, 502);
    renderPage();
    await analyse();
    const err = await screen.findByTestId("reply-error");
    expect(err.textContent).toContain("wasn't used");
    expect(err.textContent).toContain("requires_human must be true");
    expect(err.textContent).toContain("Nothing was saved");
    expect(localStorage.getItem(REPLIES_KEY)).toBeNull();
    stubFetch(success("question"));
    fireEvent.click(within(err).getByRole("button", { name: "Try again" }));
    await screen.findByTestId("reply-detail");
    expect(f).toHaveBeenCalledTimes(1);
    expect(listReplies()[0].analysis.category).toBe("question");
  });

  it("ignores repeated clicks while analysing", async () => {
    let resolve!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal("fetch", f);
    renderPage();
    await analyse();
    const btn = screen.queryByRole("button", { name: "Analyse Reply" });
    if (btn) fireEvent.click(btn);
    expect(await screen.findByText("AI is analysing the reply...")).toBeInTheDocument();
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => resolve(new Response(JSON.stringify(success("interested")))));
    await screen.findByTestId("reply-detail");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("records manual status changes and notes locally, without any network call, and persists them", async () => {
    stubFetch(success("interested"));
    const { unmount } = renderPage();
    await analyse();
    await screen.findByTestId("reply-detail");
    const f = stubFetch({});
    fireEvent.click(screen.getByRole("radio", { name: /Contact required/ }));
    await waitFor(() => expect(screen.getByRole("radio", { name: /Appointment booked/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("radio", { name: /Appointment booked/ }));
    await waitFor(() => expect(screen.getByRole("radio", { name: /Appointment booked/ })).toBeChecked());
    fireEvent.change(screen.getByLabelText(/Private note/), { target: { value: "Rang the client; they will call back." } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(listReplies()[0].note).toBe("Rang the client; they will call back."));
    expect(f).not.toHaveBeenCalled();
    const r = listReplies()[0];
    expect(r.status).toBe("appointment_booked");
    expect(r.history.map((h) => h.status)).toEqual(["awaiting_review", "contact_required", "appointment_booked"]);
    expect(r.note).toBe("Rang the client; they will call back.");
    unmount();
    renderPage();
    expect(screen.getByRole("radio", { name: /Appointment booked/ })).toBeChecked();
    expect(screen.getByTestId("lead-management").textContent).toContain("not a booking-platform confirmation");
    expect(screen.queryByRole("button", { name: /send|email|schedule|reply to customer|sync|brevo/i })).toBeNull();
  });

  it("distinguishes when a reply was analysed from when a person changed its status or saved a note", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-02T22:09:00Z") });
    stubFetch(success("interested"));
    renderPage();
    await analyse();
    await screen.findByTestId("reply-detail");
    expect(screen.getByTestId("status-since").textContent).toMatch(/Reply analysed 2 Dec 2026, 22:09\. No one has changed the status yet\./);
    expect(screen.getByTestId("note-saved").textContent).toBe("No note saved yet");
    expect(screen.getByTestId("reply-list").textContent).toMatch(/Analysed 2 Dec 2026, 22:09 · awaiting review/);

    vi.setSystemTime(new Date("2026-12-02T22:12:17Z"));
    fireEvent.click(screen.getByRole("radio", { name: /Contact required/ }));
    await waitFor(() => expect(screen.getByTestId("status-since").textContent).toMatch(/Set to “Contact required” on 2 Dec 2026, 22:12\. Reply analysed 2 Dec 2026, 22:09\./));
    expect(screen.getByTestId("reply-list").textContent).toMatch(/Status updated 2 Dec 2026, 22:12/);
    const history = screen.getByTestId("status-history").textContent!;
    expect(history).toMatch(/2 Dec 2026, 22:09Reply analysed by NRR 04 · Awaiting review/);
    expect(history).toMatch(/2 Dec 2026, 22:12Status changed to Contact required/);

    vi.setSystemTime(new Date("2026-12-02T22:13:00Z"));
    fireEvent.change(screen.getByLabelText(/Private note/), { target: { value: "Rang the client." } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(screen.getByTestId("note-saved").textContent).toBe("Last saved 2 Dec 2026, 22:13"));
    // The analysis time and status history are unchanged by saving a note.
    expect(screen.getByTestId("status-history").querySelectorAll("li")).toHaveLength(2);
    vi.useRealTimers();
  });

  it("searches and filters, and deletes only after confirmation", async () => {
    stubFetch(success("interested"));
    renderPage();
    await analyse("Interested in a service please.");
    await screen.findByTestId("reply-detail");
    stubFetch(success("not_interested"));
    await analyse("No thanks, not needed.");
    await waitFor(() => expect(within(screen.getByTestId("reply-list")).getAllByRole("button")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Filter by category"), { target: { value: "not_interested" } });
    expect(within(screen.getByTestId("reply-list")).getAllByRole("button")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Filter by category"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Search replies"), { target: { value: "zzz" } });
    expect(screen.getByTestId("no-matches")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search replies"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete demo record" }));
    expect(listReplies()).toHaveLength(2);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete demo record" }));
    expect(listReplies()).toHaveLength(1);
  });
});
