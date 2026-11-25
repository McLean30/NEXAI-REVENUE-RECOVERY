import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccess } from "@/lib/auth/resolve-access";

// ---- mocks -----------------------------------------------------------------
const state: {
  access: StaffAccess;
  insertError: { code?: string } | null;
  rows: Record<string, unknown> | null;
  updateRows: Record<string, unknown>[];
  calls: { op: string; table: string; payload?: unknown; filters: [string, unknown][] }[];
} = { access: { status: "unauthenticated" }, insertError: null, rows: null, updateRows: [], calls: [] };

vi.mock("@/lib/config", () => ({ IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/staff", () => ({
  getStaffAccess: async () => state.access,
  canEditClients: (role: string) => role !== "viewer",
  requireStaff: async () => {
    if (state.access.status !== "staff") throw new Error("redirect");
    return state.access.staff;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from(table: string) {
      const call = { op: "select", table, payload: undefined as unknown, filters: [] as [string, unknown][] };
      state.calls.push(call);
      const builder = {
        insert(payload: unknown) {
          call.op = "insert";
          call.payload = payload;
          return Promise.resolve({ error: state.insertError });
        },
        update(payload: unknown) {
          call.op = "update";
          call.payload = payload;
          return builder;
        },
        select() {
          return builder;
        },
        eq(col: string, value: unknown) {
          call.filters.push([col, value]);
          return builder;
        },
        maybeSingle: () => Promise.resolve({ data: state.rows, error: null }),
        single: () => Promise.resolve({ data: state.rows, error: null }),
        then(resolve: (v: unknown) => unknown) {
          return Promise.resolve({ data: state.updateRows, error: null }).then(resolve);
        },
      };
      return builder;
    },
  }),
}));

const { createClientAction, updateClientAction, archiveClientAction } = await import("@/lib/actions/clients");

// ---- fixtures --------------------------------------------------------------
const staff = (role: "owner" | "operator" | "viewer"): StaffAccess => ({
  status: "staff",
  staff: { userId: "11111111-1111-4111-8111-111111111111", fullName: "Test", email: "t@nexai.test", role },
});
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const input = {
  businessName: "Harbour Dental",
  industry: "Dental",
  contactName: "Sam Lee",
  contactEmail: "Sam@HarbourDental.co.uk",
  contactPhone: "",
  websiteUrl: "",
  businessDescription: "",
  servicesOffered: ["Check-ups"],
  approxDatabaseSize: 1200,
  commissionRate: 5,
  status: "active",
  internalNotes: "",
};
const dbRow = {
  id: CLIENT_ID, business_name: "Harbour Dental", industry: "Dental", contact_name: "Sam Lee", contact_email: "sam@harbourdental.co.uk",
  contact_phone: "", website_url: "", business_description: "", services_offered: ["Check-ups"], approx_database_size: 1200,
  commission_rate: "5.00", status: "active", status_before_archive: null, internal_notes: "", archived_at: null,
  created_by: null, created_at: "2026-11-25T10:00:00Z", updated_at: "2026-11-25T10:00:00Z",
};

beforeEach(() => {
  state.access = { status: "unauthenticated" };
  state.insertError = null;
  state.rows = dbRow;
  state.updateRows = [dbRow];
  state.calls = [];
});

describe("client Server Actions", () => {
  it("rejects callers without a session before touching the database", async () => {
    const result = await createClientAction(input);
    expect(result).toMatchObject({ ok: false, code: "unauthenticated" });
    expect(state.calls).toHaveLength(0);
  });

  it("rejects signed-in users who are not Revenue Recovery staff", async () => {
    state.access = { status: "not_staff", email: "x@else.test" };
    expect(await createClientAction(input)).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
  });

  it("rejects read-only viewers", async () => {
    state.access = staff("viewer");
    expect(await updateClientAction(CLIENT_ID, input)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await archiveClientAction(CLIENT_ID)).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
  });

  it("re-validates input on the server, even if the browser skipped validation", async () => {
    state.access = staff("owner");
    for (const bad of [
      { ...input, commissionRate: 75 },
      { ...input, contactEmail: "not-an-email" },
      { ...input, industry: "Space tourism" },
      { ...input, businessName: "" },
      { ...input, created_by: "someone-else" },
      "not an object",
    ]) {
      expect(await createClientAction(bad)).toMatchObject({ ok: false, code: "invalid" });
    }
    expect(state.calls).toHaveLength(0);
  });

  it("creates a client as the signed-in user, without sending created_by", async () => {
    state.access = staff("operator");
    const result = await createClientAction(input);
    expect(result).toMatchObject({ ok: true, client: { businessName: "Harbour Dental", commissionRate: 5 } });
    const insert = state.calls.find((c) => c.op === "insert")!;
    expect(insert.table).toBe("nrr_clients");
    expect(insert.payload).toMatchObject({ business_name: "Harbour Dental", contact_email: "sam@harbourdental.co.uk", status: "active" });
    expect(insert.payload).not.toHaveProperty("created_by");
  });

  it("maps a database permission error to a forbidden result", async () => {
    state.access = staff("operator");
    state.insertError = { code: "42501" };
    expect(await createClientAction(input)).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("treats malformed ids as not found instead of querying", async () => {
    state.access = staff("owner");
    expect(await updateClientAction("../../etc", input)).toMatchObject({ ok: false, code: "not_found" });
    expect(await archiveClientAction(42)).toMatchObject({ ok: false, code: "not_found" });
    expect(state.calls).toHaveLength(0);
  });

  it("reports clients the user cannot see (RLS returns nothing) as not found", async () => {
    state.access = staff("operator");
    state.rows = null;
    expect(await updateClientAction(CLIENT_ID, input)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("reports updates that RLS silently blocks as forbidden", async () => {
    state.access = staff("operator");
    state.updateRows = [];
    expect(await updateClientAction(CLIENT_ID, input)).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("does not archive through a normal edit", async () => {
    state.access = staff("owner");
    await updateClientAction(CLIENT_ID, { ...input, status: "archived" });
    const update = state.calls.find((c) => c.op === "update")!;
    expect(update.payload).not.toHaveProperty("status");
  });

  it("archives with an explicit status change scoped to the requested id", async () => {
    state.access = staff("owner");
    state.updateRows = [{ ...dbRow, status: "archived", archived_at: "2026-11-25T11:00:00Z", status_before_archive: "active" }];
    const result = await archiveClientAction(CLIENT_ID);
    expect(result).toMatchObject({ ok: true, client: { status: "archived" } });
    const update = state.calls.find((c) => c.op === "update")!;
    expect(update.payload).toEqual({ status: "archived" });
    expect(update.filters).toContainEqual(["id", CLIENT_ID]);
  });
});
