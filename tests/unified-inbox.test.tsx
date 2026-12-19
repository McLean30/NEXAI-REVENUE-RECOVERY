import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const triageAction = vi.hoisted(() => ({ updateLeadTriageAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/actions/lead-triage", () => triageAction);
vi.mock("@/lib/actions/sms", () => ({ assignInboundSmsAction: vi.fn(async () => ({ ok: true })), dismissInboundSmsAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

const { CLASSIFICATIONS, CLASSIFICATION_LABELS, categoryFor, matchesView, triageFromRow, triageSort } = await import("@/lib/replies/triage");
const { LeadTriagePanel, SafetyBanner } = await import("@/components/replies/lead-triage");
const { UnmatchedSmsQueue } = await import("@/components/replies/unmatched-sms");
const { ToastProvider } = await import("@/components/ui/toast");

import type { LeadTriage } from "@/lib/replies/triage";
const base: LeadTriage = {
  channel: "email", classification: null, priority: "normal", qualification: "unqualified", stage: "new",
  readAt: null, assignedTo: null, followUpRequired: false, followUpDue: null, handover: "not_ready", safetyEmergency: false, automationAllowed: false,
};

describe("classification model", () => {
  it("has the 14 classifications with labels", () => {
    expect(CLASSIFICATIONS).toHaveLength(14);
    expect(CLASSIFICATION_LABELS.potential_safety_emergency).toBe("Potential safety emergency");
    expect(CLASSIFICATION_LABELS.manual_review_required).toBe("Manual review required");
  });
  it("maps to legacy categories exactly like the database", () => {
    expect(categoryFor("quotation_requested")).toBe("interested");
    expect(categoryFor("existing_customer_support")).toBe("question");
    expect(categoryFor("objection")).toBe("not_interested");
    expect(categoryFor("opt_out")).toBe("unsubscribe");
    expect(categoryFor("potential_safety_emergency")).toBe("other");
  });
  it("reads triage only from rows that have the inbox update", () => {
    expect(triageFromRow({ id: "x" })).toBeNull();
    expect(triageFromRow({ channel: "sms", priority: "weird", classification: "nope", read_at: null })).toMatchObject({ channel: "sms", priority: "normal", classification: null });
  });
});

describe("views and ordering", () => {
  it("filters by unread, urgent, channel, mine, follow-up and handover", () => {
    expect(matchesView({ ...base }, "unread", null)).toBe(true);
    expect(matchesView({ ...base, readAt: "2026-12-19T10:00:00Z" }, "unread", null)).toBe(false);
    expect(matchesView({ ...base, safetyEmergency: true }, "urgent", null)).toBe(true);
    expect(matchesView({ ...base, channel: "sms" }, "sms", null)).toBe(true);
    expect(matchesView({ ...base, assignedTo: "me" }, "mine", "me")).toBe(true);
    expect(matchesView({ ...base, followUpRequired: true, followUpDue: "2026-12-01" }, "follow_up", null, "2026-12-19")).toBe(true);
    expect(matchesView({ ...base, followUpRequired: true, followUpDue: "2027-01-01" }, "follow_up", null, "2026-12-19")).toBe(false);
    expect(matchesView({ ...base, handover: "ready" }, "handover", null)).toBe(true);
    expect(matchesView(null, "email", null)).toBe(true); // older replies are email
    expect(matchesView(null, "sms", null)).toBe(false);
  });
  it("puts safety emergencies first, then unread, then priority, then newest", () => {
    const r = (id: string, createdAt: string, t: Partial<typeof base>) => ({ id, createdAt, triage: { ...base, ...t } });
    const list = [
      r("old-read", "2026-12-01", { readAt: "x" }),
      r("new-unread", "2026-12-18", {}),
      r("high-read", "2026-12-10", { readAt: "x", priority: "high" }),
      r("safety", "2026-11-01", { readAt: "x", safetyEmergency: true, priority: "urgent" }),
    ].sort(triageSort);
    expect(list.map((x) => x.id)).toEqual(["safety", "new-unread", "high-read", "old-read"]);
  });
});

describe("triage panel", () => {
  it("saves classification and read state, and locks priority for safety emergencies", async () => {
    render(<ToastProvider><LeadTriagePanel replyId="r1" triage={{ ...base, channel: "sms", safetyEmergency: true, priority: "urgent" }} canEdit currentUserId="u1" /></ToastProvider>);
    expect(screen.getByText("SMS")).toBeInTheDocument();
    expect(screen.getByLabelText(/Priority/)).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Classification/), { target: { value: "callback_requested" } });
    await vi.waitFor(() => expect(triageAction.updateLeadTriageAction).toHaveBeenCalledWith("r1", { classification: "callback_requested" }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Mark read" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await vi.waitFor(() => expect(triageAction.updateLeadTriageAction).toHaveBeenCalledWith("r1", { read: true }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Assign to me" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Assign to me" }));
    await vi.waitFor(() => expect(triageAction.updateLeadTriageAction).toHaveBeenCalledWith("r1", { assign: "me" }));
  });
  it("read-only roles can't change triage", () => {
    render(<ToastProvider><LeadTriagePanel replyId="r1" triage={base} canEdit={false} /></ToastProvider>);
    expect(screen.getByLabelText(/Classification/)).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Assign to me" })).toBeNull();
  });
  it("the safety banner gives emergency guidance", () => {
    render(<SafetyBanner />);
    expect(screen.getByRole("alert")).toHaveTextContent(/0800 111 999/);
    expect(screen.getByRole("alert")).toHaveTextContent(/excluded from all sales automation/);
  });
});

describe("unmatched SMS queue", () => {
  it("offers only the candidate clients", () => {
    render(<ToastProvider><UnmatchedSmsQueue items={[{ id: "s1", sender: "+447700900001", body: "Yes please", receivedAt: "2026-12-19T10:00:00Z", optOut: "none", safetyEmergency: false, candidates: [{ id: "a", name: "ABC Heating" }, { id: "b", name: "XYZ Plumbing" }] }]} /></ToastProvider>);
    expect(screen.getByRole("button", { name: "Belongs to ABC Heating" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Belongs to XYZ Plumbing" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(3);
  });
  it("renders nothing when empty", () => {
    const { container } = render(<ToastProvider><UnmatchedSmsQueue items={[]} /></ToastProvider>);
    expect(container.querySelector("[data-testid=unmatched-sms]")).toBeNull();
  });
});
