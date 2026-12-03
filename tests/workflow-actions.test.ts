import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccess } from "@/lib/auth/resolve-access";

/*
 * Live-mode Server Actions for campaigns, replies and revenue: session, role
 * and input checks run before any database write. The database (and its RLS)
 * is stubbed; placeholder ids only.
 */

const state: {
  access: StaffAccess;
  rows: Record<string, unknown>;
  error: { code?: string; message?: string } | null;
  calls: { op: string; table: string; payload?: unknown; filters: [string, unknown][] }[];
} = { access: { status: "unauthenticated" }, rows: {}, error: null, calls: [] };

vi.mock("@/lib/config", () => ({ IS_LIVE_MODE: true, IS_DEMO_MODE: false, LIVE_CONFIGURATION_MISSING: false }));
vi.mock("@/lib/auth/staff", () => ({
  getStaffAccess: async () => state.access,
  canEditClients: (role: string) => role !== "viewer",
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from(table: string) {
      const call = { op: "select", table, payload: undefined as unknown, filters: [] as [string, unknown][] };
      state.calls.push(call);
      const result = () => ({ data: call.op === "select" ? state.rows[table] ?? null : { id: ID }, error: call.op === "select" ? null : state.error });
      const b = {
        select: () => b,
        insert: (p: unknown) => ((call.op = "insert"), (call.payload = p), b),
        update: (p: unknown) => ((call.op = "update"), (call.payload = p), b),
        eq: (k: string, v: unknown) => (call.filters.push([k, v]), b),
        order: () => b,
        limit: () => b,
        maybeSingle: async () => result(),
        single: async () => result(),
        then: (res: (r: unknown) => unknown) => Promise.resolve(result()).then(res),
      };
      return b;
    },
  }),
}));

const ID = "77777777-7777-4777-8777-777777777777";
const CLIENT = "11111111-1111-4111-8111-111111111111";
const staff = (role: string): StaffAccess => ({ status: "staff", staff: { userId: "u1", email: "staff@example.test", role, displayName: "Staff" } } as unknown as StaffAccess);
const replyRow = {
  id: ID, client_id: CLIENT, campaign_id: null, campaign_name: "C", target_segment: null, reply_text: "Yes", category: "interested", summary: "s",
  recommended_action: "a", warnings: [], lead_status: "awaiting_review", note: "", status_history: [{ status: "awaiting_review", at: "2026-12-01T00:00:00Z" }],
  created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", nrr_clients: { business_name: "Client A" },
};
const sale = {
  clientId: CLIENT, replyId: null, description: "Boiler service", saleDate: "2026-12-01", saleAmountPence: 123_455, commissionRate: 7.5,
  paymentStatus: "pending_verification", dueDate: null, notes: "",
};

const A = await import("@/lib/actions/workflow");

beforeEach(() => {
  state.access = staff("operator");
  state.rows = {};
  state.error = null;
  state.calls = [];
});

describe("workflow actions: access", () => {
  it("refuse signed-out users and non-staff before touching the database", async () => {
    state.access = { status: "unauthenticated" };
    expect(await A.archiveCampaignAction(ID)).toMatchObject({ ok: false, code: "unauthenticated" });
    state.access = { status: "not_staff" } as StaffAccess;
    expect(await A.setReplyStatusAction(ID, "closed")).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuse writes from read-only viewers", async () => {
    state.access = staff("viewer");
    expect(await A.createRevenueEntryAction(sale)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await A.updateCampaignContentAction(ID, { campaignName: "X", subject: "", emailBody: "Y", followUpEmail: "", callToAction: "" })).toMatchObject({ ok: false });
    expect(state.calls).toHaveLength(0);
  });
});

describe("workflow actions: validation", () => {
  it("reject malformed ids, unknown statuses and extra fields", async () => {
    expect(await A.archiveReplyAction("not-a-uuid")).toMatchObject({ ok: false, code: "invalid" });
    expect(await A.setReplyStatusAction(ID, "approved_for_sending")).toMatchObject({ ok: false, code: "invalid" });
    expect(await A.updateCampaignContentAction(ID, { campaignName: "X", subject: "", emailBody: "Y", followUpEmail: "", callToAction: "", status: "approved" })).toMatchObject({ ok: false, code: "invalid" });
    expect(state.calls).toHaveLength(0);
  });

  it("reject commission rates above the maximum or with more than two decimals, and negative amounts", async () => {
    for (const bad of [{ commissionRate: 51 }, { commissionRate: 7.555 }, { saleAmountPence: -1 }, { saleAmountPence: 10.5 }]) {
      expect(await A.createRevenueEntryAction({ ...sale, ...bad })).toMatchObject({ ok: false, code: "invalid" });
    }
    expect(state.calls).toHaveLength(0);
  });
});

describe("workflow actions: writes", () => {
  it("a status change appends to the history and touches nothing else", async () => {
    state.rows.nrr_replies = replyRow;
    const r = await A.setReplyStatusAction(ID, "contact_required");
    expect(r.ok).toBe(true);
    const update = state.calls.find((c) => c.op === "update")!;
    expect(update.table).toBe("nrr_replies");
    expect(Object.keys(update.payload as object).sort()).toEqual(["lead_status", "status_history"]);
    expect((update.payload as { status_history: { status: string }[] }).status_history.map((h) => h.status)).toEqual(["awaiting_review", "contact_required"]);
  });

  it("saving campaign edits clears the outdated preparation result but never changes status", async () => {
    state.rows.nrr_campaigns = null as unknown as Record<string, unknown>;
    await A.updateCampaignContentAction(ID, { campaignName: "X", subject: "S", emailBody: "Y", followUpEmail: "", callToAction: "C" });
    const update = state.calls.find((c) => c.op === "update")!;
    expect(update.payload).toMatchObject({ preparation: null });
    expect(update.payload).not.toHaveProperty("status");
    expect(update.filters).toContainEqual(["status", "draft"]);
  });

  it("archiving sets archived state; nothing is deleted", async () => {
    await A.archiveReplyAction(ID);
    await A.archiveRevenueEntryAction(ID);
    await A.archiveCampaignAction(ID);
    expect(state.calls.map((c) => c.op)).toEqual(["update", "update", "update"]);
    expect(state.calls[2].payload).toEqual({ status: "archived" });
  });

  it("records a sale without sending a commission figure (the database calculates it)", async () => {
    await A.createRevenueEntryAction(sale);
    const insert = state.calls.find((c) => c.op === "insert")!;
    expect(insert.table).toBe("nrr_revenue_entries");
    expect(insert.payload).not.toHaveProperty("commission_pence");
    expect(insert.payload).toMatchObject({ sale_amount_pence: 123_455, commission_rate: 7.5, paid_at: null });
  });

  it("reports a permission refusal from the database plainly", async () => {
    state.error = { code: "42501" };
    expect(await A.archiveReplyAction(ID)).toMatchObject({ ok: false, code: "forbidden" });
  });
});
