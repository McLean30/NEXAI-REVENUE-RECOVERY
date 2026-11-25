import { describe, expect, it } from "vitest";
import { DEFAULT_CLIENT_FILTERS, filterClients, hasActiveFilters } from "@/lib/clients/filter";
import { DEMO_CLIENTS, DEMO_CLIENT_IDS } from "@/lib/demo/seed";

const names = (list: { businessName: string }[]) => list.map((c) => c.businessName);

describe("filterClients", () => {
  it("hides archived clients by default and sorts newest first", () => {
    const result = filterClients(DEMO_CLIENTS, DEFAULT_CLIENT_FILTERS);
    expect(names(result)).toEqual([
      "Lumen Skin & Beauty Clinic",
      "Oakfield Garden Rooms",
      "Brightside Dental Studio",
      "ABC Plumbing & Heating",
    ]);
  });

  it("searches business name, contact name, email and industry case-insensitively", () => {
    const f = (query: string) => names(filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, query }));
    expect(f("brightside")).toEqual(["Brightside Dental Studio"]);
    expect(f("TOM WHIT")).toEqual(["Oakfield Garden Rooms"]);
    expect(f("lumenclinic.example")).toEqual(["Lumen Skin & Beauty Clinic"]);
    expect(f("dental")).toEqual(["Brightside Dental Studio"]);
    expect(f("zzz")).toEqual([]);
  });

  it("filters by a specific status, including archived", () => {
    expect(names(filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, status: "archived" }))).toEqual(["Kestrel Auto Care"]);
    expect(filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, status: "active" })).toHaveLength(2);
    expect(filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, status: "all" })).toHaveLength(5);
  });

  it("filters by industry and combines with search", () => {
    const r = filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, industry: "Automotive", status: "all" });
    expect(names(r)).toEqual(["Kestrel Auto Care"]);
    const none = filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, industry: "Dental", query: "plumbing" });
    expect(none).toEqual([]);
  });

  it("sorts by name and by revenue", () => {
    const byName = filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, sort: "name" });
    expect(names(byName)[0]).toBe("ABC Plumbing & Heating");
    const revenue: Record<string, number> = { [DEMO_CLIENT_IDS.brightside]: 900, [DEMO_CLIENT_IDS.abc]: 500 };
    const byRevenue = filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, sort: "revenue" }, (id) => revenue[id] ?? 0);
    expect(names(byRevenue).slice(0, 2)).toEqual(["Brightside Dental Studio", "ABC Plumbing & Heating"]);
  });

  it("does not mutate the input array", () => {
    const copy = [...DEMO_CLIENTS];
    filterClients(DEMO_CLIENTS, { ...DEFAULT_CLIENT_FILTERS, sort: "name" });
    expect(DEMO_CLIENTS).toEqual(copy);
  });

  it("detects active filters", () => {
    expect(hasActiveFilters(DEFAULT_CLIENT_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_CLIENT_FILTERS, query: " x " })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_CLIENT_FILTERS, sort: "name" })).toBe(false);
  });
});
