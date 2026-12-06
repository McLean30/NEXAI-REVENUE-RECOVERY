import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccess } from "@/lib/auth/resolve-access";
import { handleLiveCampaign, handleLivePrepare, type LiveDeps } from "@/lib/integrations/live-handlers";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { NRR02_INPUT_FIELDS } from "@/lib/demo/nrr02-payload";
import { audienceCsv } from "@/lib/segmentation/audience";
import { campaignFromRow, type CampaignRow } from "@/lib/data/workflow-mappers";

/*
 * Phase 6: segment campaigns. NRR 02 per segment (same 8-field contract),
 * owner review before saving, NRR 03 facts from the campaign's own segment,
 * and the reviewed audience export. Placeholder ids and text only.
 */

const CLIENT = "11111111-1111-4111-8111-111111111111";
const ANALYSIS_ID = "22222222-2222-4222-8222-222222222222";
const CAMPAIGN_ID = "33333333-3333-4333-8333-333333333333";
const SEG_WEB = "77777777-7777-4777-8777-777777777777";
const SEG_SOFT = "88888888-8888-4888-8888-888888888888";
const ENV = { MAKE_NRR02_WEBHOOK_URL: "https://hook.eu1.make.com/n2", MAKE_NRR03_WEBHOOK_URL: "https://hook.eu1.make.com/n3" };

type Result = { data: unknown; error: { code?: string; message?: string } | null };
interface Call { table: string; op: "select" | "insert" | "update"; payload?: unknown; filters: [string, string, unknown][] }

function fakeDb(onQuery: (c: Call) => Result, onRpc: (name: string, args: unknown) => Result = () => ({ data: null, error: null })) {
  const calls: Call[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];
  const builder = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    const run = () => { calls.push(call); return Promise.resolve(onQuery(call)); };
    const b = {
      select: () => b, insert: (p: unknown) => ((call.op = "insert"), (call.payload = p), b), update: (p: unknown) => ((call.op = "update"), (call.payload = p), b),
      eq: (k: string, v: unknown) => (call.filters.push(["eq", k, v]), b), is: (k: string, v: unknown) => (call.filters.push(["is", k, v]), b),
      order: () => b, limit: () => b, maybeSingle: run, single: run,
      then: (res: (r: Result) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
    };
    return b;
  };
  return { db: { from: builder, rpc: (name: string, args: unknown) => { rpcCalls.push({ name, args }); return Promise.resolve(onRpc(name, args)); } }, calls, rpcCalls };
}

const clientRow = { id: CLIENT, business_name: "Placeholder Digital Ltd", industry: "Digital", business_description: "Websites and software.", services_offered: ["Websites", "Software"], status: "active" };
const NRR01 = { recommended_segment: "Dormant website customers", reasoning: "Many are lapsed.", campaign_strategy: "Reconnect.", subject_lines: ["Hi"], email_draft: "Hello", follow_up_draft: null, call_to_action: "Reply", warnings: [] };
const NRR02 = { campaign_name: "Website refresh", target_segment: "Website customers", subject_lines: ["A", "B", "C"], email_body: "Hello [[NRR_FIRSTNAME]],\n\nIs your website still working for you?", follow_up_email: "Hi [[NRR_FIRSTNAME]], just checking in.", call_to_action: "Reply", warnings: [] };
const segRow = (id = SEG_WEB, name = "Website customers", over: object = {}) => ({ id, name, kind: "membership", archived_at: null, ...over });

const auth = (db: unknown) => vi.fn(async () => ({ ok: true as const, ctx: { userId: "user-1", role: "operator", db } }));
const deps = (db: unknown, f: unknown): LiveDeps => ({ auth: auth(db) as unknown as LiveDeps["auth"], fetchImpl: f as typeof fetch, env: ENV, guard: createAnalysisGuard() });
const req = (body: unknown) => new Request("https://dash.test/api/nrr02/campaign", { method: "POST", headers: { "content-type": "application/json", origin: "https://dash.test" }, body: JSON.stringify(body) });
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

function nrr02Db(segment: object | null = segRow()) {
  return fakeDb((c) => {
    if (c.table === "nrr_clients") return { data: clientRow, error: null };
    if (c.table === "nrr_segments") return { data: segment, error: null };
    if (c.table === "nrr_campaign_analyses") return { data: { id: ANALYSIS_ID, client_id: CLIENT, campaign_goal: "Win back customers", result: NRR01 }, error: null };
    return { data: { id: CAMPAIGN_ID }, error: null };
  });
}

describe("NRR 02 per segment", () => {
  const input = { client_id: CLIENT, analysis_id: ANALYSIS_ID, brand_tone: "Plain and friendly", segment_id: SEG_WEB, campaign_strategy: "Reconnect with website customers.", preview: true };

  it("sends the same 8 fields, with the segment's name and its own strategy, and saves nothing for a preview", async () => {
    const { db, calls } = nrr02Db();
    const f = vi.fn(async () => ok(NRR02));
    const r = await handleLiveCampaign(req(input), deps(db, f));
    const body = await r.json();
    expect(body).toMatchObject({ ok: true, preview: true, segment: { id: SEG_WEB, name: "Website customers" }, campaign_strategy: "Reconnect with website customers." });
    expect(body.campaign_id).toBeUndefined();
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(Object.keys(sent).sort()).toEqual([...NRR02_INPUT_FIELDS].sort());
    expect(sent).toMatchObject({ target_segment: "Website customers", campaign_strategy: "Reconnect with website customers.", test_mode: true });
    expect(JSON.stringify(sent)).not.toMatch(/@|\d{3,}/); // no emails, no counts
    expect(calls.some((c) => c.op === "insert")).toBe(false);
    // The segment is looked up for this client only.
    expect(calls.find((c) => c.table === "nrr_segments")!.filters).toContainEqual(["eq", "client_id", CLIENT]);
  });

  it("saves a non-preview draft permanently linked to its segment", async () => {
    const { db, calls } = nrr02Db();
    const r = await handleLiveCampaign(req({ ...input, preview: false }), deps(db, vi.fn(async () => ok(NRR02))));
    expect(await r.json()).toMatchObject({ ok: true, campaign_id: CAMPAIGN_ID });
    expect(calls.find((c) => c.op === "insert")!.payload).toMatchObject({ segment_id: SEG_WEB, target_segment: "Website customers", campaign_strategy: "Reconnect with website customers." });
  });

  it("keeps the original single-campaign flow unchanged (no segment fields)", async () => {
    const { db, calls } = nrr02Db();
    const f = vi.fn(async () => ok(NRR02));
    const rr = await handleLiveCampaign(req({ client_id: CLIENT, analysis_id: ANALYSIS_ID, brand_tone: "Plain" }), deps(db, f));
    expect(rr.status).toBe(200);
    const insert = calls.find((c) => c.op === "insert")!.payload as Record<string, unknown>;
    expect(insert).not.toHaveProperty("segment_id");
    expect(insert).not.toHaveProperty("campaign_strategy");
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).campaign_strategy).toBe("Reconnect.");
  });

  it("refuses an unknown, archived or filter segment before calling Make.com", async () => {
    for (const seg of [null, segRow(SEG_WEB, "x", { archived_at: "2026-12-01" }), segRow(SEG_WEB, "x", { kind: "filter" })]) {
      const { db } = nrr02Db(seg);
      const f = vi.fn();
      const r = await handleLiveCampaign(req(input), deps(db, f));
      expect(r.status).toBe(404);
      expect((await r.json()).code).toBe("unknown_segment");
      expect(f).not.toHaveBeenCalled();
    }
  });

  it("refuses contact details in the strategy", async () => {
    const { db } = nrr02Db();
    const r = await handleLiveCampaign(req({ ...input, campaign_strategy: "Call 07700 900123" }), deps(db, vi.fn()));
    expect((await r.json()).code).toBe("contact_details");
  });
});

describe("NRR 03 facts come from the campaign's own segment", () => {
  const T = '{{ contact.FIRSTNAME|default:"there" }}';
  const row = (over: object = {}) => ({
    id: CAMPAIGN_ID, client_id: CLIENT, analysis_id: null, name: "Website refresh", target_segment: "Website customers", campaign_goal: "", brand_tone: "",
    subject_lines: ["A"], subject: "A", email_body: `Hello ${T},\n\nHi.`, follow_up_email: "", call_to_action: "Reply", warnings: [], status: "draft",
    preparation: null, brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null, brevo_content_fingerprint: null, brevo_attempt: null,
    created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", nrr_clients: { business_name: "Placeholder Digital Ltd" }, ...over,
  });

  it("linked: segment size and its verified eligible count; never claims verification", async () => {
    const { db, rpcCalls } = fakeDb((c) => (c.op === "update" ? { data: null, error: null } : { data: row({ segment_id: SEG_WEB }), error: null }),
      (name) => (name === "nrr_campaign_audience" ? { data: { total: 74, eligible: 7 }, error: null } : { data: { marketing_eligible: 20 }, error: null }));
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "Campaign blocked: human approval is required" }), { status: 400 }));
    await handleLivePrepare(new Request("https://dash.test/api/nrr03/prepare", { method: "POST", headers: { "content-type": "application/json", origin: "https://dash.test" }, body: JSON.stringify({ campaign_id: CAMPAIGN_ID }) }), deps(db, f));
    expect(rpcCalls.map((r) => r.name)).toEqual(["nrr_campaign_audience"]);
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent).toMatchObject({ segment_contact_count: 74, verified_eligible_contacts: 7, marketing_eligibility_verified: false, human_approved: false, test_mode: true });
  });

  it("unlinked (older) campaign: unchanged behaviour", async () => {
    const { db, rpcCalls } = fakeDb((c) => (c.op === "update" ? { data: null, error: null } : { data: row(), error: null }), () => ({ data: { marketing_eligible: 3 }, error: null }));
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "blocked" }), { status: 400 }));
    await handleLivePrepare(new Request("https://dash.test/api/nrr03/prepare", { method: "POST", headers: { "content-type": "application/json", origin: "https://dash.test" }, body: JSON.stringify({ campaign_id: CAMPAIGN_ID }) }), deps(db, f));
    expect(rpcCalls.map((r) => r.name)).toEqual(["nrr_contact_stats"]);
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toMatchObject({ segment_contact_count: null, verified_eligible_contacts: 3 });
  });
});

describe("reviewed audience CSV", () => {
  it("uses Brevo's import columns and neutralises spreadsheet formulas", () => {
    const csv = audienceCsv([{ email: "a@example.test", first_name: "=HYPERLINK(1)", last_name: "O'Neil, Jr" }, { email: "b@example.test", first_name: null, last_name: null }]);
    expect(csv.split("\r\n")).toEqual(["EMAIL,FIRSTNAME,LASTNAME", `a@example.test,'=HYPERLINK(1),"O'Neil, Jr"`, "b@example.test,,", ""]);
  });
});

describe("campaign mapper keeps the segment link", () => {
  const base = {
    id: CAMPAIGN_ID, client_id: CLIENT, analysis_id: null, name: "N", target_segment: "Website customers", campaign_goal: "", brand_tone: "", subject_lines: [], subject: "",
    email_body: "x", follow_up_email: "", call_to_action: "", warnings: [], status: "draft", preparation: null, brevo_campaign_id: null, brevo_campaign_status: null,
    brevo_created_at: null, brevo_content_fingerprint: null, brevo_attempt: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
  } as CampaignRow;
  it("maps segment, strategy and the last audience record; older rows stay unlinked", () => {
    const d = campaignFromRow({ ...base, segment_id: SEG_SOFT, campaign_strategy: "S", audience: { csv_export: { exported_at: "2026-12-05T10:00:00Z", recipients: 4 } } }, "C");
    expect(d).toMatchObject({ segmentId: SEG_SOFT, campaignStrategy: "S", audienceExport: { recipients: 4 }, audienceSync: null });
    expect(campaignFromRow(base, "C")).toMatchObject({ segmentId: null, audienceExport: null });
  });
});

/* ------------------------------------------------------------- server actions */

const state: {
  access: StaffAccess;
  tables: Record<string, unknown>;
  rpc: Record<string, { data: unknown; error: { code: string; message?: string } | null }>;
  writes: { table: string; op: string; payload: unknown; filters: unknown[][] }[];
  errors: Record<string, { code: string; message?: string }>;
} = { access: { status: "unauthenticated" }, tables: {}, rpc: {}, writes: [], errors: {} };

vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), IS_LIVE_MODE: true, IS_DEMO_MODE: false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/staff", () => ({ getStaffAccess: async () => state.access, canEditClients: (role: string) => role !== "viewer", requireStaff: async () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: (table: string) => {
      let op = "select"; let payload: unknown = null;
      const filters: unknown[][] = [];
      const result = () => {
        if (op !== "select") state.writes.push({ table, op, payload, filters });
        const v = state.tables[`${table}:${op}`] ?? state.tables[table];
        const error = state.errors[`${table}:${op}`] ?? null;
        return Promise.resolve({ data: error ? null : v ?? null, error });
      };
      const b: Record<string, unknown> = {};
      const chain = () => b;
      const filter = (kind: string) => (...a: unknown[]) => { filters.push([kind, ...a]); return b; };
      Object.assign(b, {
        select: chain, eq: filter("eq"), is: filter("is"), not: chain, in: chain, order: chain, limit: chain, range: chain,
        insert: (p: unknown) => { op = "insert"; payload = p; return b; },
        update: (p: unknown) => { op = "update"; payload = p; return b; },
        maybeSingle: result, single: result,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => result().then(res, rej),
      });
      return b;
    },
    rpc: (name: string) => {
      const r = state.rpc[name] ?? { data: null, error: null };
      return Object.assign(Promise.resolve(r), { range: () => Promise.resolve(r) });
    },
  }),
}));

const staff = (role: "owner" | "operator" | "viewer"): StaffAccess => ({ status: "staff", staff: { userId: "u", fullName: "T", email: "t@nexai.test", role } });
const campaignActions = await import("@/lib/actions/segment-campaigns");
const segmentActions = await import("@/lib/actions/segments");

beforeEach(() => {
  state.access = staff("owner"); state.tables = {}; state.rpc = {}; state.writes = []; state.errors = {};
});

const draftInput = {
  clientId: CLIENT, analysisId: ANALYSIS_ID, segmentId: SEG_WEB, brandTone: "Plain", strategy: "Reconnect.",
  campaign: { campaign_name: "Website refresh", subject_lines: ["A", "B", "C"], email_body: "Hello", follow_up_email: null, call_to_action: "Reply", warnings: [] },
};

describe("saving a reviewed draft", () => {
  it("links it to its segment and saves the strategy", async () => {
    state.tables = { nrr_campaign_analyses: { id: ANALYSIS_ID, campaign_goal: "Win back" }, nrr_segments: segRow(), "nrr_campaigns:insert": { id: CAMPAIGN_ID } };
    const r = await campaignActions.saveSegmentCampaignAction(draftInput);
    expect(r).toEqual({ ok: true, data: { id: CAMPAIGN_ID } });
    expect(state.writes[0]).toMatchObject({ table: "nrr_campaigns", op: "insert", payload: { segment_id: SEG_WEB, target_segment: "Website customers", campaign_strategy: "Reconnect.", subject: "A", client_id: CLIENT } });
  });
  it("refuses viewers, other clients' segments and incomplete drafts", async () => {
    state.access = staff("viewer");
    expect((await campaignActions.saveSegmentCampaignAction(draftInput)).ok).toBe(false);
    state.access = staff("operator");
    state.tables = { nrr_campaign_analyses: { id: ANALYSIS_ID, campaign_goal: "" }, nrr_segments: null };
    expect(await campaignActions.saveSegmentCampaignAction(draftInput)).toMatchObject({ ok: false, code: "not_found" });
    expect(await campaignActions.saveSegmentCampaignAction({ ...draftInput, campaign: { ...draftInput.campaign, subject_lines: [] } })).toMatchObject({ ok: false, code: "invalid" });
    expect(state.writes).toHaveLength(0);
  });
});

describe("audience export", () => {
  const audience = { total: 74, eligible: 2, unverified: 70, ineligible: 0, suppressed: 2, excluded: 1, overlaps: [{ campaign_id: "c2", campaign_name: "Software", has_brevo_draft: true, overlap_total: 4, overlap_eligible: 1 }] };
  it("is owner only and needs the review confirmation", async () => {
    state.access = staff("operator");
    expect(await campaignActions.exportCampaignAudienceAction({ campaignId: CAMPAIGN_ID, skipCampaignIds: [], confirmed: true })).toMatchObject({ ok: false, code: "forbidden" });
    state.access = staff("owner");
    expect(await campaignActions.exportCampaignAudienceAction({ campaignId: CAMPAIGN_ID, skipCampaignIds: [] })).toMatchObject({ ok: false, code: "invalid" });
  });
  it("never exports for an unlinked campaign (no whole-database fallback)", async () => {
    state.tables = { nrr_campaigns: { id: CAMPAIGN_ID, name: "Old", client_id: CLIENT, segment_id: null } };
    const r = await campaignActions.exportCampaignAudienceAction({ campaignId: CAMPAIGN_ID, skipCampaignIds: [], confirmed: true });
    expect(r).toMatchObject({ ok: false, code: "invalid" });
  });
  it("exports eligible members only and records the counts on the campaign", async () => {
    state.tables = { nrr_campaigns: { id: CAMPAIGN_ID, name: "Website refresh!", client_id: CLIENT, status: "draft", segment_id: SEG_WEB, audience: null, nrr_segments: { name: "Website customers", archived_at: null } } };
    state.rpc = {
      nrr_campaign_audience: { data: audience, error: null },
      nrr_campaign_audience_export: { data: [{ email: "a@example.test", first_name: "A", last_name: null }], error: null },
    };
    const r = await campaignActions.exportCampaignAudienceAction({ campaignId: CAMPAIGN_ID, skipCampaignIds: ["99999999-9999-4999-8999-999999999999"], confirmed: true });
    expect(r).toMatchObject({ ok: true, data: { recipients: 1, fileName: "Website-refresh-reviewed-audience.csv" } });
    expect(state.writes[0]).toMatchObject({ table: "nrr_campaigns", op: "update", payload: { audience: { csv_export: { recipients: 1, eligible_now: 2, left_out_overlap: 1, segment_total: 74, segment_id: SEG_WEB } } } });
  });
  it("says so when nobody is verified eligible", async () => {
    state.tables = { nrr_campaigns: { id: CAMPAIGN_ID, name: "W", client_id: CLIENT, status: "draft", segment_id: SEG_WEB, nrr_segments: { name: "W", archived_at: null } } };
    state.rpc = { nrr_campaign_audience: { data: { ...audience, eligible: 0 }, error: null }, nrr_campaign_audience_export: { data: [], error: null } };
    expect(await campaignActions.exportCampaignAudienceAction({ campaignId: CAMPAIGN_ID, skipCampaignIds: [], confirmed: true })).toMatchObject({ ok: false, code: "empty" });
    expect(state.writes).toHaveLength(0);
  });
  it("reads counts and overlaps without personal data", async () => {
    state.access = staff("viewer");
    state.tables = { nrr_campaigns: { id: CAMPAIGN_ID, name: "W", client_id: CLIENT, segment_id: SEG_WEB, nrr_segments: { name: "Website customers", archived_at: null } } };
    state.rpc = { nrr_campaign_audience: { data: audience, error: null } };
    const r = await campaignActions.getCampaignAudienceAction(CAMPAIGN_ID);
    expect(r).toMatchObject({ ok: true, data: { linked: true, segmentName: "Website customers", total: 74, eligible: 2, overlaps: [{ campaignName: "Software", hasBrevoDraft: true, eligible: 1 }] } });
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });
});

describe("segment actions", () => {
  const facts = [
    { id: "a1", previous_service: "Website", previous_category: null, customer_type: null, last_purchase_date: "2024-01-01", bucket: "eligible" },
    { id: "a2", previous_service: "website; Software", previous_category: null, customer_type: null, last_purchase_date: null, bucket: "suppressed" },
    { id: "a3", previous_service: "Software", previous_category: null, customer_type: null, last_purchase_date: null, bucket: "unverified" },
  ];
  it("creates a membership segment and computes members on the server from stored records", async () => {
    state.rpc = { nrr_segmentation_facts: { data: facts, error: null }, nrr_segment_apply_membership: { data: { members: 2, added: 2, removed: 0, excluded: 0 }, error: null } };
    const r = await segmentActions.createSegmentAction({ clientId: CLIENT, name: "Website customers", rule: { version: 1, basis: "service", match: "values", values: ["Website"] }, opportunity: "reactivation" });
    expect(r).toMatchObject({ ok: true, data: { change: { members: 2 } } });
    expect(state.writes[0]).toMatchObject({ table: "nrr_segments", op: "insert", payload: { kind: "membership", rule: { values: ["website"] }, opportunity: "reactivation" } });
  });
  it("refuses viewers and invalid rules; exclusions need a reason", async () => {
    state.access = staff("viewer");
    expect((await segmentActions.createSegmentAction({ clientId: CLIENT, name: "X1", rule: { version: 1, basis: "service", match: "missing" } })).ok).toBe(false);
    state.access = staff("operator");
    expect(await segmentActions.createSegmentAction({ clientId: CLIENT, name: "X1", rule: { version: 1, basis: "email", match: "missing" } })).toMatchObject({ code: "invalid" });
    expect(await segmentActions.setMemberExclusionAction({ segmentId: SEG_WEB, contactId: CAMPAIGN_ID, exclude: true })).toMatchObject({ code: "invalid" });
    expect(state.writes).toHaveLength(0);
  });
  it("reports a missing Phase 6 database update plainly", async () => {
    state.rpc = { nrr_segmentation_facts: { data: null, error: { code: "PGRST202" } }, nrr_segment_apply_membership: { data: null, error: { code: "PGRST202" } } };
    state.tables = { "nrr_segments:insert": null };
    const r = await segmentActions.createSegmentAction({ clientId: CLIENT, name: "Website customers", rule: { version: 1, basis: "service", match: "missing" } });
    expect(r).toMatchObject({ ok: false, code: "not_ready" });
  });
});

/* ------------------------------------------------------- NRR 05 audience sync */

describe("Brevo audience sync (NRR 05)", () => {
  const HOOK = "https://hook.eu1.make.com/n5";
  const OTHER = "99999999-9999-4999-8999-999999999999";
  const audience = { total: 74, eligible: 3, unverified: 69, ineligible: 0, suppressed: 2, excluded: 1, overlaps: [{ campaign_id: OTHER, campaign_name: "Software", has_brevo_draft: false, has_synced_audience: true, overlap_total: 4, overlap_eligible: 1 }] };
  const camp = (extra: Record<string, unknown> = {}) => ({ id: CAMPAIGN_ID, name: "Website refresh", client_id: CLIENT, status: "draft", segment_id: SEG_WEB, audience: null, nrr_segments: { name: "Website customers", archived_at: null }, ...extra });
  // What the database export returns: eligible, non-excluded members only (verified in SQL).
  const exported = [
    { email: "Ann@Example.test", first_name: "Ann", last_name: "Lee" },
    { email: "ann@example.test", first_name: "Ann", last_name: "Lee" },
    { email: "bob@example.test", first_name: null, last_name: "Ray" },
  ];
  const input = { campaignId: CAMPAIGN_ID, skipCampaignIds: [OTHER], confirmed: true };
  let fetchMock: ReturnType<typeof vi.fn>;
  const okReply = (body: Record<string, unknown>) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const sent = () => JSON.parse((fetchMock.mock.calls[0] as [URL, RequestInit])[1].body as string);

  beforeEach(() => {
    process.env.MAKE_NRR05_WEBHOOK_URL = HOOK;
    fetchMock = vi.fn(async (_u: unknown, init: RequestInit) => okReply({ ok: true, sync_id: JSON.parse(init.body as string).sync_id, brevo_list_id: 41, list_name: "NRR | Nexai Digital | Website refresh", contacts_received: 2 }));
    vi.stubGlobal("fetch", fetchMock);
    state.tables = { nrr_campaigns: camp(), nrr_clients: { business_name: "Nexai Digital" }, "nrr_campaigns:update": [{ id: CAMPAIGN_ID }] };
    state.rpc = { nrr_campaign_audience: { data: audience, error: null }, nrr_campaign_audience_export: { data: exported, error: null } };
  });
  afterEach(() => { delete process.env.MAKE_NRR05_WEBHOOK_URL; vi.unstubAllGlobals(); });

  it("sends only the reviewed recipients, once per address, to the campaign's own new list, with no-send instructions", async () => {
    const r = await campaignActions.syncCampaignAudienceAction(input);
    expect(r).toEqual({ ok: true, data: { recipients: 2, listId: 41, listName: "NRR | Nexai Digital | Website refresh" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(HOOK);
    const body = sent();
    expect(body).toMatchObject({
      contract: "nrr05.audience_sync.v1", list_action: "create_list", brevo_list_id: null, client_id: CLIENT, campaign_id: CAMPAIGN_ID, segment_id: SEG_WEB,
      contact_count: 2, send_emails: false, schedule_emails: false, modify_campaigns: false, folder_name: "NRR | Nexai Digital",
      contacts: [{ email: "ann@example.test", attributes: { FIRSTNAME: "Ann", LASTNAME: "Lee" } }, { email: "bob@example.test", attributes: { FIRSTNAME: "", LASTNAME: "Ray" } }],
    });
    expect(body.list_name).toMatch(/^NRR \| Nexai Digital \| Website refresh \| Website customers \| 33333333$/);
    // Exactly the export the database prepared for this campaign, with the overlaps the owner chose to skip.
    expect(state.writes).toHaveLength(1);
    const w = state.writes[0];
    expect(w).toMatchObject({ table: "nrr_campaigns", op: "update", payload: { audience: { brevo_sync: { list_id: 41, recipients: 2, eligible_now: 3, left_out_overlap: 1, skipped_campaigns: 1, contacts_received: 2, segment_id: SEG_WEB } } } });
    expect(w.filters).toContainEqual(["is", "audience->brevo_sync", null]);
    expect(JSON.stringify(w.payload)).not.toMatch(/@/); // only ids and counts are stored
  });

  it("re-syncs into the same list and keeps the CSV record", async () => {
    const prev = { sync_id: "s0", synced_at: "2026-12-04T10:00:00Z", list_id: 41, list_name: "NRR | Old", folder_name: "NRR | Nexai Digital", recipients: 1 };
    const csv = { exported_at: "2026-12-03T10:00:00Z", recipients: 1 };
    state.tables.nrr_campaigns = camp({ audience: { brevo_sync: prev, csv_export: csv } });
    const r = await campaignActions.syncCampaignAudienceAction(input);
    expect(r.ok).toBe(true);
    expect(sent()).toMatchObject({ list_action: "replace_list", brevo_list_id: 41, list_name: "NRR | Old" });
    expect(state.writes[0].payload).toMatchObject({ audience: { csv_export: csv, brevo_sync: { list_id: 41 } } });
    expect(state.writes[0].filters).toContainEqual(["eq", "audience->brevo_sync->>list_id", "41"]);
  });

  it("refuses a reply that used a different list when re-syncing, and records nothing", async () => {
    state.tables.nrr_campaigns = camp({ audience: { brevo_sync: { list_id: 41, list_name: "L", folder_name: "F" } } });
    fetchMock.mockImplementation(async (_u: unknown, init: RequestInit) => okReply({ ok: true, sync_id: JSON.parse(init.body as string).sync_id, brevo_list_id: 42 }));
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "incomplete_response" });
    expect(state.writes).toHaveLength(0);
  });

  it("never syncs an unlinked campaign, for non-owners, without confirmation, or when nobody is eligible", async () => {
    state.tables.nrr_campaigns = camp({ segment_id: null });
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "invalid" });
    state.tables.nrr_campaigns = camp();
    state.access = staff("operator");
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "forbidden" });
    state.access = staff("owner");
    expect(await campaignActions.syncCampaignAudienceAction({ ...input, confirmed: false })).toMatchObject({ ok: false, code: "invalid" });
    state.tables.nrr_campaigns = camp({ status: "sent" });
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "invalid" });
    state.tables.nrr_campaigns = camp();
    state.rpc.nrr_campaign_audience_export = { data: [], error: null };
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "empty" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("falls back to the CSV when the webhook isn't configured (nothing is sent)", async () => {
    delete process.env.MAKE_NRR05_WEBHOOK_URL;
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "not_configured" });
    const view = await campaignActions.getCampaignAudienceAction(CAMPAIGN_ID);
    expect(view).toMatchObject({ ok: true, data: { syncConfigured: false, lastSync: null, overlaps: [{ hasSyncedAudience: true }] } });
    expect((await campaignActions.exportCampaignAudienceAction(input)).ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an audience that mixes controlled test inboxes with real customers", async () => {
    state.rpc.nrr_campaign_audience_export = { data: [{ email: "me@example.test", first_name: "Me", last_name: null, test_inbox: true }, { email: "real@example.test", first_name: "Real", last_name: null, test_inbox: false }], error: null };
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "mixed_audience", message: expect.stringMatching(/1 controlled test inbox with 1 real customer/) });
    expect(await campaignActions.exportCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "mixed_audience" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("a test-only audience syncs to a list labelled TEST, and eligibility changes show at the next sync", async () => {
    state.rpc.nrr_campaign_audience = { data: { ...audience, eligible: 2, test_inboxes: 2 }, error: null };
    state.rpc.nrr_campaign_audience_export = { data: [{ email: "me1@example.test", first_name: "A", last_name: null, test_inbox: true }, { email: "me2@example.test", first_name: "B", last_name: null, test_inbox: true }], error: null };
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: true, data: { recipients: 2 } });
    expect(sent().list_name).toMatch(/^NRR TEST \| Nexai Digital/);
    expect(sent().contacts).toHaveLength(2);
    // One of them is marked not eligible: the next sync replaces the list with just the other.
    fetchMock.mockClear();
    const prev = { sync_id: "s0", synced_at: "2026-12-06T10:00:00Z", list_id: 41, list_name: "NRR TEST | Nexai Digital | Website refresh", folder_name: "NRR | Nexai Digital", recipients: 2 };
    state.tables.nrr_campaigns = camp({ audience: { brevo_sync: prev } });
    state.rpc.nrr_campaign_audience_export = { data: [{ email: "me1@example.test", first_name: "A", last_name: null, test_inbox: true }], error: null };
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: true, data: { recipients: 1 } });
    expect(sent()).toMatchObject({ list_action: "replace_list", brevo_list_id: 41, contact_count: 1, contacts: [{ email: "me1@example.test" }] });
  });

  it("reports Make.com failures and list clashes without recording a list", async () => {
    fetchMock.mockResolvedValue(new Response("down", { status: 503 }));
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "unavailable" });
    expect(state.writes).toHaveLength(0);
    fetchMock.mockImplementation(async (_u: unknown, init: RequestInit) => okReply({ ok: true, sync_id: JSON.parse(init.body as string).sync_id, brevo_list_id: 41 }));
    state.errors["nrr_campaigns:update"] = { code: "23505" };
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "list_in_use" });
    delete state.errors["nrr_campaigns:update"];
    state.tables["nrr_campaigns:update"] = [];
    expect(await campaignActions.syncCampaignAudienceAction(input)).toMatchObject({ ok: false, code: "conflict" });
  });
});
