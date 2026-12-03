import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccess } from "@/lib/auth/resolve-access";
import { changeProblems, changeSchema, selectionSchema, toDatabaseChange } from "@/lib/contacts/bulk-review";

/* Phase 2 Server Actions: staged import, extended matching and bulk eligibility review. */

const state: {
  access: StaffAccess;
  calls: { kind: string; name: string; args?: unknown }[];
  rpcResult: unknown;
  rpcError: { code: string; message: string } | null;
} = { access: { status: "unauthenticated" }, calls: [], rpcResult: null, rpcError: null };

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
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: "x" }], error: null }).then(resolve),
    });
    return {
      from: (name: string) => { state.calls.push({ kind: "from", name }); return builder; },
      rpc: (name: string, args: unknown) => {
        state.calls.push({ kind: "rpc", name, args });
        return Promise.resolve({ data: state.rpcResult, error: state.rpcError });
      },
    };
  },
}));

const actions = await import("@/lib/actions/contacts");
const staff = (role: "owner" | "operator" | "viewer"): StaffAccess => ({
  status: "staff", staff: { userId: "11111111-1111-4111-8111-111111111111", fullName: "T", email: "t@nexai.test", role },
});
const ID = "22222222-2222-4222-8222-222222222222";
const C1 = "33333333-3333-4333-8333-333333333333";
const row = (over: Record<string, unknown> = {}) => ({
  row_number: 2, email: "a@example.test", first_name: null, last_name: null, customer_reference: null, phone: null,
  previous_service: null, previous_category: null, customer_type: null, last_purchase_date: null, notes: null,
  additional_fields: {}, eligibility_status: "unknown", permission_basis: "not_recorded", consent_date: null,
  consent_source: null, marketing_preference: null, opt_out_exercised: null, last_marketing_contact_at: null, suppress_reason: null,
  ...over,
});

const softOptIn = {
  action: "record_evidence",
  route: "soft_opt_in",
  evidence_source: "Till system sales records",
  confirmations: { reviewed_evidence: true, details_from_sale: true, opt_out_offered: true, similar_products: true, no_opt_outs: true },
  confirmed_by_owner: true,
};

beforeEach(() => {
  state.access = { status: "unauthenticated" };
  state.calls = [];
  state.rpcResult = null;
  state.rpcError = null;
});

describe("staged import actions", () => {
  it("reject unauthenticated and read-only callers before any database call", async () => {
    for (const r of [
      await actions.stageRowsAction(ID, [row()]),
      await actions.commitImportAction(ID, 1),
      await actions.matchContactsExtendedAction(ID, { emails: [], phones: [], references: [] }),
    ]) expect(r).toMatchObject({ ok: false, code: "unauthenticated" });
    state.access = staff("viewer");
    expect(await actions.stageRowsAction(ID, [row()])).toMatchObject({ ok: false, code: "forbidden" });
    expect(await actions.commitImportAction(ID, 1)).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
  });

  it("stages phone-only rows but refuses rows with neither email nor phone", async () => {
    state.access = staff("operator");
    state.rpcResult = 1;
    const ok = await actions.stageRowsAction(ID, [row({ email: null, phone: "+447700900123" })]);
    expect(ok).toEqual({ ok: true, data: { staged: 1 } });
    expect(state.calls.at(-1)).toMatchObject({ kind: "rpc", name: "nrr_stage_import_rows" });

    state.calls = [];
    const bad = await actions.stageRowsAction(ID, [row({ email: null, phone: null })]);
    expect(bad).toMatchObject({ ok: false, code: "invalid" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses more than 500 rows per staging request and formula-like phone values", async () => {
    state.access = staff("operator");
    const many = Array.from({ length: 501 }, (_, i) => row({ row_number: i + 2, email: `p${i}@example.test` }));
    expect(await actions.stageRowsAction(ID, many)).toMatchObject({ ok: false, code: "invalid" });
    expect(await actions.stageRowsAction(ID, [row({ phone: "=HYPERLINK(1)" })])).toMatchObject({ ok: false, code: "invalid" });
    expect(state.calls).toHaveLength(0);
  });

  it("commits with the expected row count and reports a timeout as nothing imported", async () => {
    state.access = staff("operator");
    state.rpcResult = { created: 3, updated: 0, skipped_existing: 1, suppressions_added: 0 };
    const ok = await actions.commitImportAction(ID, 4);
    expect(ok).toMatchObject({ ok: true, data: { created: 3 } });
    expect(state.calls.at(-1)).toMatchObject({ name: "nrr_commit_import", args: { p_import_id: ID, p_expected_rows: 4 } });

    state.rpcError = { code: "57014", message: "canceling statement due to statement timeout" };
    const slow = await actions.commitImportAction(ID, 4);
    expect(slow).toMatchObject({ ok: false, code: "timeout" });
    expect((slow as { message: string }).message).toMatch(/Nothing was imported/);

    state.rpcError = { code: "P0001", message: "Only 3 of 4 rows reached the server. Nothing was imported; please try again." };
    expect(await actions.commitImportAction(ID, 4)).toMatchObject({ ok: false, message: expect.stringMatching(/Only 3 of 4/) });
  });

  it("records provenance (format, sheet, date order, mapping confidence, health counts) when starting", async () => {
    state.access = staff("operator");
    const res = await actions.startImportAction({
      clientId: ID, fileName: "list.xlsx", fileSize: 1000, sha256: "a".repeat(64),
      columnMapping: { Email: "email" }, existingStrategy: "skip", includeReviewRows: true,
      counts: { total: 1, valid: 1, review: 0, rejected: 0, duplicate: 0 }, issues: [],
      sourceFormat: "xlsx", sourceSheet: "Customers", dateFormat: "dmy",
      mappingDetails: { Email: { target: "email", confidence: "high" } }, health: { total: 1, phone_only: 0 }, skipSuspectedDuplicates: true,
    });
    expect(res.ok).toBe(true);
    const insert = state.calls.find((c) => c.kind === "insert")!.args as Record<string, unknown>;
    expect(insert).toMatchObject({ source_format: "xlsx", source_sheet: "Customers", date_format: "dmy", skip_suspected_duplicates: true });
    expect(insert.mapping_details).toEqual({ Email: { target: "email", confidence: "high" } });
  });

  it("refuses health reports carrying anything but counts", async () => {
    state.access = staff("operator");
    const res = await actions.startImportAction({
      clientId: ID, fileName: "a.csv", fileSize: 10, sha256: "a".repeat(64), columnMapping: {}, existingStrategy: "skip",
      includeReviewRows: true, counts: { total: 1, valid: 1, review: 0, rejected: 0, duplicate: 0 }, issues: [],
      sourceFormat: "csv", health: { first_email: "ava@example.test" },
    });
    expect(res).toMatchObject({ ok: false, code: "invalid" });
  });

  it("matches by email, phone and reference for the selected client", async () => {
    state.access = staff("operator");
    state.rpcResult = [
      { kind: "email", value: "a@example.test", contact_exists: true, suppression_reason: "unsubscribed" },
      { kind: "phone", value: "+447700900123", contact_exists: true, suppression_reason: null },
      { kind: "reference", value: "R1", contact_exists: true, suppression_reason: null },
    ];
    const res = await actions.matchContactsExtendedAction(ID, { emails: ["A@Example.test"], phones: ["+447700900123"], references: ["R1"] });
    expect(res).toEqual({
      ok: true,
      data: { emails: ["a@example.test"], phones: ["+447700900123"], references: ["R1"], suppressed: [{ email: "a@example.test", reason: "unsubscribed" }] },
    });
    expect(state.calls.at(-1)).toMatchObject({ args: { p_client_id: ID, p_emails: ["a@example.test"] } });
  });
});

describe("adding an email to a phone-only contact", () => {
  it("validates and only ever fills a blank email", async () => {
    state.access = staff("operator");
    expect(await actions.addContactEmailAction(ID, "not an email")).toMatchObject({ ok: false, code: "invalid" });
    expect(state.calls).toHaveLength(0);
    expect(await actions.addContactEmailAction(ID, " New@Example.TEST ")).toEqual({ ok: true, data: undefined });
    expect(state.calls.find((c) => c.kind === "update")?.args).toEqual({ email: "new@example.test" });
  });
});

describe("bulk eligibility review actions", () => {
  it("allow any staff member to preview but only the owner to apply", async () => {
    state.access = staff("operator");
    state.rpcResult = { selected: 2, apply: 2, unchanged: 0, by_outcome: { apply: 2 }, not_applied: [] };
    const preview = await actions.previewEligibilityBatchAction({ clientId: ID, selection: { mode: "ids", ids: [C1] }, change: softOptIn });
    expect(preview).toMatchObject({ ok: true, data: { apply: 2 } });

    state.calls = [];
    const apply = await actions.applyEligibilityBatchAction({ clientId: ID, selection: { mode: "ids", ids: [C1] }, change: softOptIn, expectedCount: 2 });
    expect(apply).toMatchObject({ ok: false, code: "forbidden" });
    expect(state.calls).toHaveLength(0);
  });

  it("refuses to apply when evidence or confirmations are missing, before reaching the database", async () => {
    state.access = staff("owner");
    const noEvidence = { ...softOptIn, evidence_source: undefined };
    expect(await actions.applyEligibilityBatchAction({ clientId: ID, selection: { mode: "ids", ids: [C1] }, change: noEvidence, expectedCount: 1 }))
      .toMatchObject({ ok: false, message: expect.stringMatching(/evidence is held/) });
    const unconfirmed = { ...softOptIn, confirmations: { ...softOptIn.confirmations, no_opt_outs: false } };
    expect(await actions.applyEligibilityBatchAction({ clientId: ID, selection: { mode: "ids", ids: [C1] }, change: unconfirmed, expectedCount: 1 }))
      .toMatchObject({ ok: false, message: expect.stringMatching(/refused or opted out/) });
    const notOwnerConfirmed = { ...softOptIn, confirmed_by_owner: false };
    expect(await actions.applyEligibilityBatchAction({ clientId: ID, selection: { mode: "ids", ids: [C1] }, change: notOwnerConfirmed, expectedCount: 1 }))
      .toMatchObject({ ok: false });
    expect(state.calls).toHaveLength(0);
  });

  it("passes the confirmed count to the database, which refuses if the selection changed", async () => {
    state.access = staff("owner");
    state.rpcResult = { batch_id: C1, applied: 5 };
    const sel = { mode: "filter", filters: { activity: "any", eligibility: ["unknown"] }, exclude_ids: [C1] };
    const ok = await actions.applyEligibilityBatchAction({ clientId: ID, selection: sel, change: softOptIn, expectedCount: 5 });
    expect(ok).toEqual({ ok: true, data: { batch_id: C1, applied: 5 } });
    const call = state.calls.at(-1)!;
    expect(call.name).toBe("nrr_apply_eligibility_batch");
    // Default filter values are dropped before reaching SQL.
    expect(call.args).toMatchObject({ p_expected_count: 5, p_selection: { mode: "filter", filters: { eligibility: ["unknown"] }, exclude_ids: [C1] } });

    state.rpcError = { code: "P0001", message: "The selection changed since you reviewed it (5 expected, 4 now). Nothing was changed; please review again." };
    expect(await actions.applyEligibilityBatchAction({ clientId: ID, selection: sel, change: softOptIn, expectedCount: 5 }))
      .toMatchObject({ ok: false, message: expect.stringMatching(/selection changed/) });
  });

  it("rejects malformed selections", async () => {
    state.access = staff("owner");
    for (const selection of [{ mode: "ids", ids: [] }, { mode: "ids", ids: ["not-a-uuid"] }, { mode: "all" }, { mode: "filter", filters: { evil: "1" } }]) {
      expect(await actions.previewEligibilityBatchAction({ clientId: ID, selection, change: softOptIn })).toMatchObject({ ok: false, code: "invalid" });
    }
    expect(state.calls).toHaveLength(0);
  });
});

describe("bulk review rules (shared with the UI)", () => {
  const parse = (c: unknown) => changeSchema.parse(c);

  it("require a lawful basis, corporate classification and an LIA for the corporate-subscriber route", () => {
    const base = { action: "verify_eligible", route: "corporate_subscriber", evidence_reference: "CRM export", confirmed_by_owner: true,
      confirmations: { reviewed_evidence: true, not_sole_traders: true, opt_out_in_every_message: true } };
    const p = changeProblems(parse(base));
    expect(p).toContain("Confirm these are corporate subscribers.");
    expect(p).toContain("Record the UK GDPR lawful basis.");
    const withLi = changeProblems(parse({ ...base, subscriber_type: "corporate", lawful_basis: "legitimate_interests" }));
    expect(withLi.join(" ")).toMatch(/legitimate interests assessment/);
    expect(changeProblems(parse({ ...base, subscriber_type: "corporate", lawful_basis: "legitimate_interests",
      confirmations: { ...base.confirmations, lia_completed: true } }))).toEqual([]);
  });

  it("need a written reason and suppression reason for suppressing", () => {
    expect(changeProblems(parse({ action: "suppress", notes: "short", confirmed_by_owner: true, confirmations: { reviewed_evidence: true } })))
      .toEqual(["Explain the reason (at least 10 characters).", "Choose a suppression reason."]);
  });

  it("refuse future evidence dates", () => {
    const p = changeProblems(parse({ ...softOptIn, evidence_date: "2099-01-01" }), new Date("2026-12-03"));
    expect(p).toContain("The evidence date can't be in the future.");
  });

  it("send only fields relevant to the action", () => {
    const db = toDatabaseChange(parse({ action: "mark_pending_review", route: "consent", evidence_source: "x", confirmed_by_owner: true,
      confirmations: { reviewed_evidence: true } }));
    expect(db).not.toHaveProperty("route");
    expect(db).not.toHaveProperty("evidence_source");
  });

  it("cap a selection at 5,000 ids", () => {
    const ids = Array.from({ length: 5001 }, () => C1);
    expect(selectionSchema.safeParse({ mode: "ids", ids }).success).toBe(false);
  });
});
