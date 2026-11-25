import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccess } from "@/lib/auth/resolve-access";

const state: { access: StaffAccess; calls: { kind: string; name: string; args?: unknown }[]; rpcResult: unknown } = {
  access: { status: "unauthenticated" },
  calls: [],
  rpcResult: { created: 1, updated: 0, skipped_existing: 0, suppressions_added: 0 },
};

vi.mock("@/lib/config", () => ({ IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/staff", () => ({
  getStaffAccess: async () => state.access,
  canEditClients: (role: string) => role !== "viewer",
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => {
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    Object.assign(builder, {
      select: chain, eq: chain, is: chain, order: chain, limit: chain,
      update: (args: unknown) => { state.calls.push({ kind: "update", name: "?", args }); return builder; },
      insert: (args: unknown) => { state.calls.push({ kind: "insert", name: "?", args }); return Promise.resolve({ error: null }); },
      maybeSingle: () => Promise.resolve({ data: { id: "c", client_id: "x", email: "a@example.test" }, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: "x" }], error: null }).then(resolve),
    });
    return {
      from: (name: string) => { state.calls.push({ kind: "from", name }); return builder; },
      rpc: (name: string, args: unknown) => { state.calls.push({ kind: "rpc", name, args }); return Promise.resolve({ data: state.rpcResult, error: null }); },
    };
  },
}));

const actions = await import("@/lib/actions/contacts");
const staff = (role: "owner" | "operator" | "viewer"): StaffAccess => ({
  status: "staff", staff: { userId: "11111111-1111-4111-8111-111111111111", fullName: "T", email: "t@nexai.test", role },
});
const ID = "22222222-2222-4222-8222-222222222222";
const row = {
  row_number: 2, email: "a@example.test", first_name: null, last_name: null, customer_reference: null, phone: null,
  previous_service: null, previous_category: null, customer_type: null, last_purchase_date: null, notes: null,
  additional_fields: {}, eligibility_status: "unknown", permission_basis: "not_recorded", consent_date: null,
  consent_source: null, marketing_preference: null, opt_out_exercised: null, last_marketing_contact_at: null, suppress_reason: null,
};

beforeEach(() => {
  state.access = { status: "unauthenticated" };
  state.calls = [];
});

describe("customer database Server Actions", () => {
  it("reject unauthenticated callers before any database call", async () => {
    for (const r of [
      await actions.importBatchAction(ID, [row]),
      await actions.matchContactsAction(ID, ["a@example.test"]),
      await actions.previewSegmentAction(ID, {}),
      await actions.updateContactDetailsAction(ID, {}),
    ]) expect(r).toMatchObject({ ok: false, code: "unauthenticated" });
    expect(state.calls).toHaveLength(0);
  });

  it("reject non-staff and read-only viewers for writes", async () => {
    state.access = { status: "not_staff", email: null };
    expect(await actions.importBatchAction(ID, [row])).toMatchObject({ ok: false, code: "forbidden" });
    state.access = staff("viewer");
    expect(await actions.importBatchAction(ID, [row])).toMatchObject({ ok: false, code: "forbidden" });
    expect(await actions.addSuppressionAction(ID, { reason: "manual", notes: null })).toMatchObject({ ok: false, code: "forbidden" });
    expect(await actions.saveSegmentAction({ clientId: ID, name: "Test", description: null, filters: {} })).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
    // ...but viewers can still preview counts (read-only).
    expect((await actions.previewSegmentAction(ID, {})).ok).toBe(true);
  });

  it("re-validate import rows on the server and refuse tampered batches", async () => {
    state.access = staff("operator");
    for (const bad of [
      [{ ...row, eligibility_status: "verified_eligible" }],
      [{ ...row, email: "NOT-NORMALISED@Example.test" }],
      [{ ...row, client_id: "someone-else" }],
      [{ ...row, last_purchase_date: "2099-01-01" }],
      Array.from({ length: 501 }, (_, i) => ({ ...row, row_number: i + 2, email: `a${i}@example.test` })),
      [],
    ]) expect(await actions.importBatchAction(ID, bad)).toMatchObject({ ok: false, code: "invalid" });
    expect(await actions.importBatchAction("not-a-uuid", [row])).toMatchObject({ ok: false, code: "invalid" });
    expect(state.calls).toHaveLength(0);
  });

  it("sends only validated rows to the database import function", async () => {
    state.access = staff("operator");
    const res = await actions.importBatchAction(ID, [{ ...row, eligibility_status: "consent_recorded" }]);
    expect(res.ok).toBe(true);
    const call = state.calls.find((c) => c.kind === "rpc")!;
    expect(call.name).toBe("nrr_import_contacts_batch");
    // Unsupported evidence claim downgraded on the server.
    expect((call.args as { p_rows: { eligibility_status: string }[] }).p_rows[0].eligibility_status).toBe("pending_review");
  });

  it("only owners/admins can verify eligibility or lift suppressions", async () => {
    state.access = staff("operator");
    const evidence = {
      eligibility_status: "verified_eligible", permission_basis: "consent", consent_date: "2023-01-01", consent_source: "Form",
      evidence_reference: null, marketing_preference: null, opt_out_offered: null, opt_out_exercised: null, similar_products: null, eligibility_notes: null,
    };
    expect(await actions.updateEligibilityAction(ID, evidence)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await actions.liftSuppressionAction(ID, "Customer asked to resubscribe in writing")).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
    state.access = staff("owner");
    expect(await actions.liftSuppressionAction(ID, "short")).toMatchObject({ ok: false, code: "invalid" });
  });

  it("never lets contact edits change the client or email", async () => {
    state.access = staff("operator");
    expect(await actions.updateContactDetailsAction(ID, { client_id: ID })).toMatchObject({ ok: false, code: "invalid" });
    expect(await actions.updateContactDetailsAction(ID, { email: "x@example.test" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await actions.updateContactDetailsAction(ID, { last_purchase_date: "2099-12-31" })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("rejects unknown segment filter keys", async () => {
    state.access = staff("owner");
    expect(await actions.previewSegmentAction(ID, { sql: "true" })).toMatchObject({ ok: false, code: "invalid" });
    expect(await actions.saveSegmentAction({ clientId: ID, name: "X", description: null, filters: {} })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("refuses history entries without a date for past contacts", async () => {
    state.access = staff("operator");
    expect(await actions.recordContactHistoryAction(ID, { kind: "marketing_contact_recorded", date: null, campaign_reference: null, summary: "Emailed" }))
      .toMatchObject({ ok: false, code: "invalid" });
  });
});
