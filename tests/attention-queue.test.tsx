import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AttentionQueue } from "@/components/dashboard/attention-queue";
import type { AttentionQueue as Queue } from "@/lib/data/attention";

const facts = {
  scope: { clientId: null, clientName: null, clientCount: 2 }, generatedAt: "2026-12-19T09:00:00Z",
  customers: { total: 10, emailEligible: 4, smsEligible: 1, withMobile: 5, dormant: 2, unknownLastPurchase: 1, serviceDueSoon: 0, serviceOverdue: 0 },
  quotations: null, replies: null, campaigns: { emailDrafts: 0, smsCampaigns: null },
  revenue: { entries: 0, confirmedMinor: null, commissionEarnedMinor: null, commissionReceivedMinor: null, commissionOutstandingMinor: null, historicalMinor: null, historicalKnownCustomers: 0 },
  sms: null, topServices: [],
};
const q = (over: Partial<Queue> = {}): Queue => ({ clientId: null, clients: [{ id: "a", name: "ABC Heating" }], items: [], facts, smsHealth: null, sms: null, atlas: [], isAdmin: true, ...over });

describe("dashboard attention queue", () => {
  it("shows a clear empty state and never shows unknown revenue as £0", () => {
    render(<AttentionQueue q={q()} />);
    expect(screen.getByText(/Nothing needs attention/)).toBeInTheDocument();
    expect(screen.getAllByText("Not known").length).toBeGreaterThan(0);
    expect(screen.queryByText("£0.00")).toBeNull();
    expect(screen.getByText("Not set up")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All clients" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "ABC Heating" })).toHaveAttribute("href", "/?client=a");
  });
  it("lists action items with counts and links", () => {
    render(<AttentionQueue q={q({ items: [{ key: "urgent", label: "Urgent replies (incl. safety)", count: 2, href: "/replies-leads", tone: "rose" }], atlas: [{ title: "Deal with urgent replies first", detail: "x", priority: "urgent" }] })} />);
    expect(screen.getByRole("link", { name: /Urgent replies/ })).toHaveAttribute("href", "/replies-leads");
    expect(screen.getByText("Deal with urgent replies first")).toBeInTheDocument();
  });
});
