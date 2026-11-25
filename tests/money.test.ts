import { describe, expect, it } from "vitest";
import { calculateCommissionPence, percentToBasisPoints } from "@/lib/commission";
import { computeOverview, summariseClient } from "@/lib/clients/metrics";
import { DEMO_CAMPAIGNS, DEMO_CLIENTS, DEMO_PERFORMANCE } from "@/lib/demo/seed";
import { formatDate, formatPence, formatPercent } from "@/lib/format";

describe("commission arithmetic", () => {
  it.each([
    [123_455, 7.5, 9_259], // £92.59125 -> £92.59
    [10_010, 12.5, 1_251], // 1251.25p -> 1251p
    [333, 50, 167], // 166.5p rounds half up
    [625_000, 10, 62_500],
    [0, 10, 0],
  ])("%ip at %s%% = %ip", (sale, rate, expected) => {
    expect(calculateCommissionPence(sale, rate)).toBe(expected);
  });

  it("rejects invalid inputs instead of guessing", () => {
    expect(() => calculateCommissionPence(10.5, 10)).toThrow(RangeError);
    expect(() => calculateCommissionPence(-1, 10)).toThrow(RangeError);
    expect(() => percentToBasisPoints(101)).toThrow(RangeError);
    expect(() => percentToBasisPoints(7.555)).toThrow(RangeError);
    expect(percentToBasisPoints(7.5)).toBe(750);
  });
});

describe("demo overview figures", () => {
  it("matches the brief's example figures", () => {
    const stats = computeOverview(DEMO_CLIENTS, DEMO_CAMPAIGNS, DEMO_PERFORMANCE);
    expect(stats).toMatchObject({
      totalClients: 4,
      activeCampaigns: 3,
      interestedEnquiries: 32,
      revenueRecoveredPence: 1_245_000,
      outstandingCommissionPence: 51_750,
    });
  });

  it("gives new clients zero revenue and commission", () => {
    const s = summariseClient({ id: "new", commissionRate: 10 }, DEMO_CAMPAIGNS, DEMO_PERFORMANCE);
    expect(s).toMatchObject({ campaignCount: 0, revenueRecoveredPence: 0, commissionOutstandingPence: 0 });
  });
});

describe("formatting", () => {
  it("formats GBP", () => {
    expect(formatPence(1_245_000)).toBe("£12,450");
    expect(formatPence(51_750)).toBe("£517.50");
    expect(formatPence(37_500, { alwaysShowPence: true })).toBe("£375.00");
  });
  it("formats percentages and UK dates", () => {
    expect(formatPercent(10)).toBe("10%");
    expect(formatPercent(7.5)).toBe("7.5%");
    expect(formatDate("2026-11-25T23:30:00.000Z")).toBe("25 Nov 2026");
    expect(formatDate("2026-07-14T23:30:00.000Z")).toBe("15 Jul 2026"); // BST
    expect(formatDate("nonsense")).toBe("—");
  });
});
