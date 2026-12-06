import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccess } from "@/lib/auth/resolve-access";
import { describeResult, statusDetail, type MarketingStatusRow } from "@/lib/contacts/marketing-status";
import { audienceKind, brevoListName } from "@/lib/segmentation/audience";

/* Simple marketing eligibility: the server action and the shared helpers. Fictional data only. */

const CLIENT = "fb821ff1-cf58-4a79-879e-ac7554fd042c";
const ids = Array.from({ length: 15 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const RESULT = { updated: 15, unchanged: 0, skipped_suppressed: 0, skipped_no_email: 0, skipped_opted_out: 0, skipped_followups_stopped: 0 };

const state: { access: StaffAccess; rpc: Record<string, { data: unknown; error: { code: string; message?: string } | null }>; calls: { name: string; args: unknown; range?: [number, number] }[] } =
  { access: { status: "unauthenticated" }, rpc: {}, calls: [] };
const revalidate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/auth/staff", async (orig) => ({ ...(await orig<object>()), getStaffAccess: async () => state.access }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: (name: string, args: unknown) => {
      const call: { name: string; args: unknown; range?: [number, number] } = { name, args };
      state.calls.push(call);
      const r = state.rpc[name] ?? { data: null, error: null };
      const p = Promise.resolve(r);
      return Object.assign(p, { select: () => ({ range: (a: number, b: number) => { call.range = [a, b]; return p; } }) });
    },
  }),
}));
const staff = (role: "owner" | "admin" | "operator" | "viewer"): StaffAccess => ({ status: "staff", staff: { userId: "u", fullName: "T", email: "t@nexai.test", role } });
const { setMarketingStatusAction } = await import("@/lib/actions/marketing-status");

beforeEach(() => { state.access = staff("owner"); state.rpc = { nrr_set_marketing_status: { data: RESULT, error: null } }; state.calls = []; revalidate.mockReset(); });

const base = { clientId: CLIENT, selection: { mode: "ids" as const, ids }, action: "eligible" as const, reason: "controlled_test_inbox" as const, note: null };

describe("setMarketingStatusAction", () => {
  it("changes all 15 selected customers in one call and refreshes every page", async () => {
    const r = await setMarketingStatusAction({ ...base, note: "  My own inboxes  " });
    expect(r).toEqual({ ok: true, data: { ...RESULT, selected: 15 } });
    expect(state.calls).toEqual([{ name: "nrr_set_marketing_status", args: { p_client_id: CLIENT, p_contact_ids: ids, p_action: "eligible", p_reason: "controlled_test_inbox", p_note: "My own inboxes" } }]);
    expect(revalidate).toHaveBeenCalledWith("/", "layout");
  });

  it("is owner/admin only", async () => {
    for (const role of ["operator", "viewer"] as const) {
      state.access = staff(role);
      expect(await setMarketingStatusAction(base)).toMatchObject({ ok: false, code: "forbidden" });
    }
    state.access = staff("admin");
    expect((await setMarketingStatusAction(base)).ok).toBe(true);
    expect(state.calls).toHaveLength(1);
  });

  it("needs a reason to mark eligible, text for a note, and never sends a stray reason", async () => {
    expect(await setMarketingStatusAction({ ...base, reason: null })).toMatchObject({ ok: false, code: "invalid" });
    expect(await setMarketingStatusAction({ ...base, reason: "unsubscribed" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await setMarketingStatusAction({ ...base, action: "note", reason: null, note: "  " })).toMatchObject({ ok: false, code: "invalid" });
    expect(await setMarketingStatusAction({ ...base, reason: "assumed" })).toMatchObject({ ok: false, code: "invalid" });
    expect(state.calls).toHaveLength(0);
    await setMarketingStatusAction({ ...base, action: "not_eligible", reason: "documented_consent" });
    expect(state.calls[0].args).toMatchObject({ p_action: "not_eligible", p_reason: null });
  });

  it("'select all' resolves every customer matching the same filter on the server", async () => {
    state.rpc.nrr_marketing_status_list = { data: ids.map((id) => ({ id })), error: null };
    const r = await setMarketingStatusAction({ ...base, action: "needs_review", reason: null, selection: { mode: "all", status: "eligible", search: " gmail " } });
    expect(r).toMatchObject({ ok: true, data: { selected: 15 } });
    expect(state.calls[0]).toMatchObject({ name: "nrr_marketing_status_list", args: { p_client_id: CLIENT, p_status: "eligible", p_search: "gmail" } });
    expect(state.calls[1]).toMatchObject({ name: "nrr_set_marketing_status", args: { p_contact_ids: ids, p_action: "needs_review" } });
  });

  it("reports database refusals without claiming success", async () => {
    state.rpc.nrr_set_marketing_status = { data: null, error: { code: "42501" } };
    expect(await setMarketingStatusAction(base)).toMatchObject({ ok: false, code: "forbidden" });
    state.rpc.nrr_set_marketing_status = { data: null, error: { code: "22023", message: "Choose why these customers are eligible" } };
    expect(await setMarketingStatusAction(base)).toMatchObject({ ok: false, code: "invalid", message: "Choose why these customers are eligible" });
    state.rpc.nrr_set_marketing_status = { data: null, error: { code: "PGRST202" } };
    expect(await setMarketingStatusAction(base)).toMatchObject({ ok: false, code: "not_ready" });
    expect(revalidate).not.toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("describes exactly what happened, including what was skipped", () => {
    expect(describeResult("eligible", { ...RESULT, updated: 13, unchanged: 1, skipped_suppressed: 1 }))
      .toBe("13 customers marked eligible. 1 customer already had that status. Skipped (never overridden): 1 suppressed or unsubscribed.");
    expect(describeResult("note", { ...RESULT, updated: 1 })).toBe("1 customer given a note.");
  });
  it("explains each status in plain words", () => {
    const row = { status: "needs_review", eligibility_status: "consent_recorded", email: "a@example.test", eligibility_reason: null, opt_out_exercised: false, followups_stopped: false } as unknown as MarketingStatusRow;
    expect(statusDetail(row)).toBe("Earlier evidence recorded");
    expect(statusDetail({ ...row, status: "eligible", eligibility_reason: "controlled_test_inbox" })).toBe("Test inbox (test only)");
    expect(statusDetail({ ...row, status: "not_eligible", opt_out_exercised: true })).toBe("Opted out");
  });
  it("keeps test inboxes out of real-customer audiences", () => {
    expect(audienceKind([{ email: "a", first_name: null, last_name: null, test_inbox: true }]).kind).toBe("test_only");
    expect(audienceKind([{ email: "a", first_name: null, last_name: null, test_inbox: true }, { email: "b", first_name: null, last_name: null }])).toEqual({ kind: "mixed", tests: 1, customers: 1 });
    expect(audienceKind([{ email: "b", first_name: null, last_name: null }]).kind).toBe("customers");
    expect(brevoListName({ businessName: "Nexai Digital", campaignName: "Web", segmentName: "Website", campaignId: "33333333-3333", testOnly: true })).toMatch(/^NRR TEST \| Nexai Digital/);
  });
});
