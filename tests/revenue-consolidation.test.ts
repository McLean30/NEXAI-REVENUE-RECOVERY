import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { computeLiveOverview, liveClientSummaries } = await import("@/lib/data/live-overview");
type RevenueEntry = import("@/lib/data/workflow-mappers").RevenueEntry;

const legacy = (o: Partial<RevenueEntry>): RevenueEntry => ({
  id: "e1", clientId: "c1", clientName: "Fictional Ltd", replyId: null, description: "Old sale", saleDate: "2026-10-01", saleAmountPence: 500_000,
  commissionRate: 10, commissionPence: 50_000, paymentStatus: "verified", dueDate: null, paidAt: null, notes: "", createdAt: "2026-10-01T10:00:00Z",
  ...o,
} as RevenueEntry);

describe("one financial system", () => {
  it("uses the Revenue Intelligence ledger and never adds legacy sales", () => {
    const ledger = [{ clientId: "c1", recoveredPence: 1_000_000, commissionEarnedPence: 100_000, commissionReceivedPence: 40_000, commissionOutstandingPence: 70_000 }];
    const o = computeLiveOverview([], [], [legacy({})], ledger);
    expect(o.revenueRecoveredPence).toBe(1_000_000);
    expect(o.outstandingCommissionPence).toBe(70_000);
    expect(o.ledger).toBe("revenue_intelligence");
    const s = liveClientSummaries([], [], [legacy({})], ledger).c1;
    expect(s).toMatchObject({ ledger: "revenue_intelligence", revenueRecoveredPence: 1_000_000, commissionEarnedPence: 100_000, commissionPaidPence: 40_000, commissionOutstandingPence: 70_000, commissionHidden: false });
  });

  it("hides commission from roles without financial access instead of showing £0", () => {
    const ledger = [{ clientId: "c1", recoveredPence: 250_000, commissionEarnedPence: null, commissionReceivedPence: null, commissionOutstandingPence: null }];
    expect(computeLiveOverview([], [], [], ledger).commissionHidden).toBe(true);
    expect(liveClientSummaries([], [], [], ledger).c1.commissionHidden).toBe(true);
  });

  it("keeps the legacy figures only while the ledger doesn't exist", () => {
    const o = computeLiveOverview([], [], [legacy({}), legacy({ id: "e2", paymentStatus: "cancelled" })], null);
    expect(o.ledger).toBe("legacy");
    expect(o.revenueRecoveredPence).toBe(500_000);
    expect(o.commissionHidden).toBe(false);
  });

  it("labels older-sale reminders as history once the ledger exists", () => {
    const o = computeLiveOverview([], [], [legacy({ paymentStatus: "pending_verification" })], [{ clientId: "c1", recoveredPence: 0, commissionEarnedPence: 0, commissionReceivedPence: 0, commissionOutstandingPence: 0 }]);
    expect(o.priorities.find((p) => p.id === "verify-c1")?.statusLabel).toBe("Revenue history");
  });
});
