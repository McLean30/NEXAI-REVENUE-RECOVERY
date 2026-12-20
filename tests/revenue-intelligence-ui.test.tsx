import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/revenue-intelligence" }));
const { BarList, ColumnChart, Kpi, Pager, RiTabs } = await import("@/components/revenue-intelligence/shared");
const { FilterBar } = await import("@/components/revenue-intelligence/filters");
const { isActivePath, NAV_GROUPS } = await import("@/components/layout/nav-items");

describe("Revenue Intelligence UI", () => {
  it("adds the navigation section with all six workspaces", () => {
    const group = NAV_GROUPS.find((g) => g.label === "Revenue intelligence");
    expect(group?.items.map((i) => i.label)).toEqual(["Revenue Overview", "Lost Quotations", "Fill My Diary", "Jobs & Payments", "Revenue & Commission", "Client Reports", "Revenue history"]);
    expect(NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.href === "/revenue-commissions")).toHaveLength(1);
    expect(isActivePath("/revenue-intelligence/jobs", "/revenue-intelligence")).toBe(false);
    expect(isActivePath("/revenue-intelligence", "/revenue-intelligence")).toBe(true);
    expect(isActivePath("/revenue-intelligence/jobs/abc", "/revenue-intelligence/jobs")).toBe(true);
  });

  it("marks the current workspace tab", () => {
    render(<RiTabs active="/revenue-intelligence/diary" />);
    expect(screen.getByRole("link", { name: "Fill My Diary" })).toHaveAttribute("aria-current", "page");
  });

  it("links figures to their records", () => {
    render(<Kpi label="Jobs awaiting payment" value="3" href="/revenue-intelligence/jobs?stage=completed" />);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/revenue-intelligence/jobs?stage=completed");
  });

  it("shows empty states instead of empty charts", () => {
    render(<BarList items={[]} format={String} />);
    expect(screen.getByText("Nothing recorded for this period.")).toBeInTheDocument();
    render(<ColumnChart label="Revenue" series={[{ label: "Jan", value: 0 }]} format={String} />);
    expect(screen.getByText("No confirmed revenue in these months")).toBeInTheDocument();
  });

  it("states that totals include every record when paginated", () => {
    render(<Pager page={1} pageSize={25} total={60} hrefFor={(n) => `?page=${n}`} />);
    expect(screen.getByText(/Showing 26–50 of 60 \(totals above include every record\)/)).toBeInTheDocument();
  });

  it("renders filters as a plain GET form", () => {
    const { container } = render(<FilterBar action="/revenue-intelligence" values={{ clientId: null, preset: "this_month", from: "2026-12-01", to: "2026-12-20" }} clients={[{ id: "c", name: "Fictional Ltd" }]} showChannel />);
    const form = container.querySelector("form");
    expect(form).toHaveAttribute("method", "get");
    expect(screen.getByRole("option", { name: "Fictional Ltd" })).toBeInTheDocument();
    expect(screen.getByLabelText("Channel")).toBeInTheDocument();
  });
});
