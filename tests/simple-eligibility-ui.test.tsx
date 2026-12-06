import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/toast";
import type { MarketingStatusCounts, MarketingStatusRow } from "@/lib/contacts/marketing-status";

/* Simple marketing eligibility screen and contact card. Fictional data only. */

const action = vi.hoisted(() => ({ setMarketingStatusAction: vi.fn() }));
vi.mock("@/lib/actions/marketing-status", () => action);
const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn(), refresh: nav.refresh, back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/customer-databases/review",
  useSearchParams: () => new URLSearchParams("client=c1"),
}));
const { EligibilityManager, MarketingStatusCard, contactMarketingStatus } = await import("@/components/contacts/marketing-status");

const CLIENT = "fb821ff1-cf58-4a79-879e-ac7554fd042c";
const rows: MarketingStatusRow[] = Array.from({ length: 15 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, first_name: "Tester", last_name: String(i + 1), email: `tester${i + 1}@gmail.example`,
  previous_service: i < 5 ? "Professional Website" : "Custom Business Software", status: i === 14 ? "suppressed" : "needs_review",
  eligibility_status: "consent_recorded", eligibility_reason: null, suppression_reason: i === 14 ? "unsubscribed" : null, opt_out_exercised: false,
  followups_stopped: false, has_earlier_evidence: true, last_changed_at: "2026-12-06T10:32:15Z", last_changed_by: "Owner", notes: i === 0 ? "06 Dec 2026, Owner: Own inbox" : null,
}));
const counts: MarketingStatusCounts = { total: 15, eligible: 0, not_eligible: 0, needs_review: 14, suppressed: 1, test_inboxes: 0 };
const manager = (canEdit = true) => render(<ToastProvider><EligibilityManager clientId={CLIENT} rows={rows} total={15} counts={counts} status={null} search="" canEdit={canEdit} /></ToastProvider>);

beforeEach(() => { action.setMarketingStatusAction.mockReset(); nav.push.mockReset(); nav.refresh.mockReset(); });

describe("Marketing eligibility screen", () => {
  it("shows name, email, service, status, last change and notes for every customer, with status counts", () => {
    manager();
    const items = screen.getAllByTestId("status-row");
    expect(items).toHaveLength(15);
    expect(items[0]).toHaveTextContent("Tester 1");
    expect(items[0]).toHaveTextContent("tester1@gmail.example");
    expect(items[0]).toHaveTextContent("Professional Website");
    expect(items[0]).toHaveTextContent("Needs review");
    expect(items[0]).toHaveTextContent("Earlier evidence recorded");
    expect(items[0]).toHaveTextContent("Changed 6 Dec 2026 by Owner");
    expect(items[0]).toHaveTextContent("Own inbox");
    expect(items[14]).toHaveTextContent("Suppressed / Unsubscribed");
    expect(screen.getByRole("button", { name: /Needs review 14/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Suppressed \/ Unsubscribed 1/ })).toBeInTheDocument();
  });

  it("bulk: select all 15, mark eligible with one reason and Save changes", async () => {
    action.setMarketingStatusAction.mockResolvedValue({ ok: true, data: { updated: 14, unchanged: 0, skipped_suppressed: 1, skipped_no_email: 0, skipped_opted_out: 0, skipped_followups_stopped: 0, selected: 15 } });
    manager();
    fireEvent.click(screen.getByLabelText("Select all customers on this page"));
    const bar = screen.getByTestId("bulk-bar");
    expect(bar).toHaveTextContent("15 selected");
    fireEvent.click(within(bar).getByRole("button", { name: "Mark eligible" }));
    const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // a reason is required
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "controlled_test_inbox" } });
    expect(screen.getByTestId("test-inbox-warning")).toHaveTextContent(/never authorises marketing to real customers/);
    expect(save.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "My own Gmail test inboxes" } });
    fireEvent.click(save);
    await waitFor(() => expect(action.setMarketingStatusAction).toHaveBeenCalledTimes(1));
    expect(action.setMarketingStatusAction).toHaveBeenCalledWith({
      clientId: CLIENT, selection: { mode: "ids", ids: rows.map((r) => r.id) }, action: "eligible", reason: "controlled_test_inbox", note: "My own Gmail test inboxes",
    });
    expect(await screen.findByText(/14 customers marked eligible\. Skipped \(never overridden\): 1 suppressed or unsubscribed\./)).toBeInTheDocument();
    expect(nav.refresh).toHaveBeenCalled();
    expect(screen.queryByTestId("bulk-bar")).toBeNull(); // selection cleared
  });

  it("single customer: reverse eligibility from the row", async () => {
    action.setMarketingStatusAction.mockResolvedValue({ ok: true, data: { updated: 1, unchanged: 0, skipped_suppressed: 0, skipped_no_email: 0, skipped_opted_out: 0, skipped_followups_stopped: 0, selected: 1 } });
    const eligibleRows = rows.map((r, i) => (i === 1 ? { ...r, status: "eligible" as const, eligibility_reason: "documented_consent" as const } : r));
    render(<ToastProvider><EligibilityManager clientId={CLIENT} rows={eligibleRows} total={15} counts={counts} status={null} search="" canEdit /></ToastProvider>);
    fireEvent.click(within(screen.getAllByTestId("status-row")[1]).getByRole("button", { name: "Mark not eligible" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(action.setMarketingStatusAction).toHaveBeenCalledWith(expect.objectContaining({ selection: { mode: "ids", ids: [rows[1].id] }, action: "not_eligible", reason: null })));
  });

  it("a note needs text; suppress offers its own reasons", () => {
    manager();
    fireEvent.click(screen.getAllByRole("checkbox", { name: /Select Tester/ })[0]);
    fireEvent.click(within(screen.getByTestId("bulk-bar")).getByRole("button", { name: "Add note" }));
    const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Spoke on the phone" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(screen.getByTestId("bulk-bar")).getByRole("button", { name: "Suppress / unsubscribed" }));
    expect((screen.getByLabelText("Reason") as HTMLSelectElement).value).toBe("unsubscribed");
  });

  it("read-only for anyone but the owner or an admin", () => {
    manager(false);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Mark eligible" })).toBeNull();
    expect(screen.getByText(/Only the owner or an admin can change marketing eligibility/)).toBeInTheDocument();
  });
});

describe("contact page status card", () => {
  const contact = { id: rows[0].id, email: "tester1@gmail.example", eligibility_status: "verified_eligible", eligibility_reason: "documented_consent" as const, followups_stopped: false, opt_out_exercised: false, eligibility_notes: "06 Dec 2026, Owner: Form on file", eligibility_reviewed_at: "2026-12-06T11:00:00Z" };
  it("maps statuses the same way as segments and audiences", () => {
    expect(contactMarketingStatus(contact, false)).toBe("eligible");
    expect(contactMarketingStatus(contact, true)).toBe("suppressed");
    expect(contactMarketingStatus({ ...contact, followups_stopped: true }, false)).toBe("not_eligible");
    expect(contactMarketingStatus({ ...contact, eligibility_status: "consent_recorded" }, false)).toBe("needs_review");
  });
  it("shows reason, last change and notes; a suppressed customer can't be marked eligible from here", () => {
    const { unmount } = render(<ToastProvider><MarketingStatusCard clientId={CLIENT} contact={contact} suppressed={false} canChange lastChange={{ at: "2026-12-06T11:00:00Z", by: "Owner" }} /></ToastProvider>);
    const card = screen.getByTestId("marketing-status-card");
    expect(card).toHaveTextContent("Eligible for marketing");
    expect(card).toHaveTextContent("Documented consent");
    expect(card).toHaveTextContent("6 Dec 2026 by Owner");
    expect(card).toHaveTextContent("Form on file");
    unmount();
    render(<ToastProvider><MarketingStatusCard clientId={CLIENT} contact={contact} suppressed canChange lastChange={null} /></ToastProvider>);
    expect(screen.queryByRole("button", { name: "Mark eligible" })).toBeNull();
    expect(screen.getByText(/Re-enabling is a separate step/)).toBeInTheDocument();
  });
});
