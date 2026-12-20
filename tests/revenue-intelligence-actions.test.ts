import { beforeEach, describe, expect, it, vi } from "vitest";

/* Server actions: role checks, validation and what is sent to the database functions. */
const state: {
  role: string | null;
  rpc: { fn: string; args: Record<string, unknown> }[];
  rpcResult: { data: unknown; error: { code?: string; message?: string } | null };
} = { role: "operator", rpc: [], rpcResult: { data: null, error: null } };

vi.mock("@/lib/config", () => ({ IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/staff", () => ({
  getStaffAccess: async () => (state.role ? { status: "staff", staff: { userId: "u1", fullName: "T", email: "t@example.test", role: state.role } } : { status: "unauthenticated" }),
  canEditClients: (role: string) => role !== "viewer",
  requireStaff: async () => ({ userId: "u1", role: state.role }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => { state.rpc.push({ fn, args }); return state.rpcResult; },
    from: () => ({ insert: () => ({ select: () => ({ single: async () => ({ data: { id: "x" }, error: null }) }) }) }),
  }),
}));

const A = await import("@/lib/actions/revenue-intelligence");
const C = "11111111-1111-4111-8111-111111111111";
const J = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";

beforeEach(() => { state.role = "operator"; state.rpc = []; state.rpcResult = { data: null, error: null }; });

describe("Revenue Intelligence actions", () => {
  it("refuses signed-out and read-only users before touching the database", async () => {
    state.role = null;
    expect((await A.moveQuotationsAction({ ids: [C], to: "eligible", note: null })).ok).toBe(false);
    state.role = "viewer";
    const r = await A.claimSlotAction({ slotId: C, contactId: J, kind: "hold", note: null });
    expect(r).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.rpc).toHaveLength(0);
  });

  it("keeps financial decisions with owners and admins", async () => {
    for (const run of [
      () => A.attributionAction({ jobId: J, status: "attributed", note: "Evidence" }),
      () => A.verifyPaymentAction({ paymentId: P, jobId: J, status: "verified" }),
      () => A.syncCommissionAction({ clientId: C, month: null }),
      () => A.recordSettlementAction({ clientId: C, kind: "received", amountPence: 100, on: "2026-12-01", reference: null, note: null }),
      () => A.approveReportAction({ id: C, note: null }),
      () => A.createAgreementAction({}),
    ]) expect((await run()).ok).toBe(false);
    state.role = "admin";
    expect((await A.addOperatingCostAction({ category: "make", description: "Plan", amountPence: 900, incurredOn: "2026-12-01", estimated: false, clientId: null })).ok).toBe(false);
    expect(state.rpc).toHaveLength(0);
  });

  it("records refunds as negative amounts with an idempotency key", async () => {
    state.rpcResult = { data: { payment_id: P, duplicate: false }, error: null };
    const r = await A.recordPaymentAction({ jobId: J, kind: "refund", amountPence: 20000, receivedOn: "2026-12-01", vatTreatment: "unknown", refundOf: P, corrects: null, externalRef: null, evidence: null, notes: null, idempotencyKey: "pay-abcdef12" });
    expect(r.ok).toBe(true);
    expect(state.rpc[0]).toMatchObject({ fn: "nrr_record_payment", args: { p_payment: { kind: "refund", amount_pence: -20000, idempotency_key: "pay-abcdef12", refund_of: P } } });
  });

  it("rejects zero, fractional or unsafe amounts", async () => {
    expect((await A.recordPaymentAction({ jobId: J, kind: "final", amountPence: 0, receivedOn: "2026-12-01", vatTreatment: "unknown", refundOf: null, corrects: null, externalRef: null, evidence: null, notes: null, idempotencyKey: "pay-abcdef12" })).ok).toBe(false);
    expect((await A.recordPaymentAction({ jobId: J, kind: "final", amountPence: 10.5, receivedOn: "2026-12-01", vatTreatment: "unknown", refundOf: null, corrects: null, externalRef: null, evidence: null, notes: null, idempotencyKey: "pay-abcdef12" })).ok).toBe(false);
    expect(state.rpc).toHaveLength(0);
  });

  it("passes database refusals through in plain English", async () => {
    state.rpcResult = { data: null, error: { code: "P0001", message: "No appointments left" } };
    expect(await A.claimSlotAction({ slotId: C, contactId: J, kind: "booking", note: null })).toEqual({ ok: false, code: "invalid", message: "No appointments left" });
    state.rpcResult = { data: null, error: { code: "PGRST202" } };
    expect((await A.claimSlotAction({ slotId: C, contactId: J, kind: "booking", note: null }) as { code: string }).code).toBe("not_ready");
  });

  it("needs a client for client reports and the message for each campaign channel", async () => {
    expect((await A.generateReportAction({ clientId: null, kind: "monthly", from: "2026-11-01", to: "2026-11-30" })).ok).toBe(false);
    expect((await A.generateReportAction({ clientId: C, kind: "monthly", from: "2026-11-30", to: "2026-11-01" })).ok).toBe(false);
    expect((await A.createRecoveryCampaignAction({ clientId: C, ids: [J], channel: "both", name: "Follow up", subject: "Hi", emailBody: "Body", smsBody: null })).ok).toBe(false);
    expect(state.rpc).toHaveLength(0);
  });

  it("validates the import payload before sending it to the database", async () => {
    expect((await A.importQuotationsAction({ clientId: C, fileName: "q.csv", sha256: "nothex", rows: [{ row_number: 2, reference: "Q" }], updateExisting: false })).ok).toBe(false);
    state.rpcResult = { data: { import_id: P, created: 1, updated: 0, skipped: 0, invalid: 0, unmatched: 1, ambiguous: 0, results: [] }, error: null };
    const r = await A.importQuotationsAction({ clientId: C, fileName: "q.csv", sha256: "a".repeat(64), rows: [{ row_number: 2, reference: "Q-1", amount_pence: "1000" }], updateExisting: false });
    expect(r).toMatchObject({ ok: true, data: { created: 1, unmatched: 1 } });
    expect(state.rpc[0].fn).toBe("nrr_import_quotations");
  });
});
