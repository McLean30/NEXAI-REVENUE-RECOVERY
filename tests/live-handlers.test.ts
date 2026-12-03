import { describe, expect, it, vi } from "vitest";
import {
  handleLiveAnalyse, handleLiveCampaign, handleLiveCreateDraft, handleLivePrepare, handleLiveReply, type LiveDeps,
} from "@/lib/integrations/live-handlers";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { DRAFT_CONFIRMATION_TOKEN } from "@/lib/campaigns/preparation";

/*
 * Live (database-backed) NRR 01–04 handlers, with an injected session and an
 * in-memory stand-in for the Supabase client. Placeholder ids and text only:
 * no real client, customer or contact data.
 */

const CLIENT = "11111111-1111-4111-8111-111111111111";
const ANALYSIS_ID = "22222222-2222-4222-8222-222222222222";
const CAMPAIGN_ID = "33333333-3333-4333-8333-333333333333";
const REPLY_ID = "44444444-4444-4444-8444-444444444444";
const ENV = {
  MAKE_NRR01_WEBHOOK_URL: "https://hook.eu1.make.com/n1", MAKE_NRR02_WEBHOOK_URL: "https://hook.eu1.make.com/n2",
  MAKE_NRR03_WEBHOOK_URL: "https://hook.eu1.make.com/n3", MAKE_NRR04_WEBHOOK_URL: "https://hook.eu1.make.com/n4",
};
const T = '{{ contact.FIRSTNAME|default:"there" }}';

type Result = { data: unknown; error: { code?: string; message?: string } | null };
interface Call { table: string; op: "select" | "insert" | "update"; payload?: unknown; filters: [string, string, unknown][] }

/** Minimal chainable stand-in for the supabase-js query builder. */
function fakeDb(onQuery: (c: Call) => Result, onRpc: (name: string, args: unknown) => Result = () => ({ data: null, error: null })) {
  const calls: Call[] = [];
  const builder = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    const run = () => {
      calls.push(call);
      return Promise.resolve(onQuery(call));
    };
    const b = {
      select: () => b,
      insert: (p: unknown) => ((call.op = "insert"), (call.payload = p), b),
      update: (p: unknown) => ((call.op = "update"), (call.payload = p), b),
      eq: (k: string, v: unknown) => (call.filters.push(["eq", k, v]), b),
      is: (k: string, v: unknown) => (call.filters.push(["is", k, v]), b),
      order: () => b,
      limit: () => b,
      maybeSingle: run,
      single: run,
      then: (res: (r: Result) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
    };
    return b;
  };
  const rpcCalls: { name: string; args: unknown }[] = [];
  const db = {
    from: builder,
    rpc: (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return Promise.resolve(onRpc(name, args));
    },
  };
  return { db, calls, rpcCalls };
}

const clientRow = (over: object = {}) => ({
  id: CLIENT, business_name: "Placeholder Heating Ltd", industry: "Plumbing", business_description: "Boiler servicing.",
  services_offered: ["Boiler servicing"], status: "active", ...over,
});
const campaignRow = (over: object = {}) => ({
  id: CAMPAIGN_ID, client_id: CLIENT, analysis_id: ANALYSIS_ID, name: "Winter service reminder", target_segment: "Past boiler customers",
  campaign_goal: "Book services", brand_tone: "Friendly", subject_lines: ["Is your boiler ready?"], subject: "Is your boiler ready?",
  email_body: `Hello ${T},\n\nIt has been a while since your last service.`, follow_up_email: "", call_to_action: "Reply to book",
  warnings: [], status: "draft", preparation: null, brevo_campaign_id: null, brevo_campaign_status: null, brevo_created_at: null,
  brevo_content_fingerprint: null, brevo_attempt: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
  nrr_clients: { business_name: "Placeholder Heating Ltd" }, ...over,
});
const AGG = { total: 40, eligible: 12, by_period: [{ period: "12_24m", total: 40, eligible: 12 }], by_category_period: [{ category: "Boiler", period: "12_24m", total: 40, eligible: 12 }] };
const NRR01 = {
  recommended_segment: "Past boiler customers", reasoning: "Many are overdue.", campaign_strategy: "Friendly reminder.",
  subject_lines: ["Is your boiler ready?"], email_draft: "Hello…", follow_up_draft: null, call_to_action: "Reply to book", warnings: [],
};
const NRR02 = {
  campaign_name: "Winter service reminder", target_segment: "Past boiler customers", subject_lines: ["Is your boiler ready?"],
  email_body: "Hello [[NRR_FIRSTNAME]],\n\nIt has been a while.", follow_up_email: null, call_to_action: "Reply to book", warnings: ["Check consent."],
};

const auth = (role = "operator", db: unknown) => vi.fn(async () => ({ ok: true as const, ctx: { userId: "user-1", role, db } }));
const deps = (db: unknown, fetchImpl: unknown = vi.fn(), extra: Partial<LiveDeps> = {}): LiveDeps => ({
  auth: auth("operator", db) as unknown as LiveDeps["auth"], fetchImpl: fetchImpl as typeof fetch, env: ENV, guard: createAnalysisGuard(), ...extra,
});
const req = (path: string, body: unknown) => new Request(`https://dash.test${path}`, {
  method: "POST", headers: { "content-type": "application/json", origin: "https://dash.test" }, body: JSON.stringify(body),
});
const res = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("live handlers: access", () => {
  it("refuses an unauthenticated request before reading anything or calling Make.com", async () => {
    const f = vi.fn();
    const r = await handleLiveAnalyse(req("/api/nrr01/analyse", {}), { auth: async () => ({ ok: false, reason: "unauthenticated" }), fetchImpl: f, env: ENV });
    expect(r.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses read-only viewers", async () => {
    const r = await handleLiveReply(req("/api/nrr04/analyse-reply", {}), { auth: async () => ({ ok: false, reason: "read_only" }), env: ENV });
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("read_only");
  });
});

describe("live NRR 01 (analyse a real client's database)", () => {
  const input = { client_id: CLIENT, target_customer: "Homeowners overdue a service", campaign_goal: "Book annual services", approved_offer: null };

  it("sends aggregates only, saves the analysis, and returns its id", async () => {
    const { db, calls, rpcCalls } = fakeDb(
      (c) => c.table === "nrr_clients" ? { data: clientRow(), error: null } : { data: { id: ANALYSIS_ID }, error: null },
      () => ({ data: AGG, error: null }),
    );
    const f = vi.fn(async () => res(NRR01));
    const r = await handleLiveAnalyse(req("/api/nrr01/analyse", input), deps(db, f));
    const body = await r.json();
    expect(r.status).toBe(200);
    expect(body).toMatchObject({ ok: true, analysis_id: ANALYSIS_ID, meta: { test_mode: true, contacts_summarised: 40 } });
    expect(rpcCalls[0]).toEqual({ name: "nrr_contact_analysis", args: { p_client_id: CLIENT } });
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(Object.keys(sent).sort()).toEqual(["approved_offer", "business_description", "business_name", "campaign_goal", "customer_segments", "services", "target_customer", "test_mode"].sort());
    expect(JSON.stringify(sent)).not.toMatch(/@|email_address|first_name/);
    const insert = calls.find((c) => c.op === "insert")!;
    expect(insert.table).toBe("nrr_campaign_analyses");
    expect(insert.payload).toMatchObject({ client_id: CLIENT, target_customer: input.target_customer, result: NRR01 });
  });

  it("refuses a client with no contacts without calling Make.com", async () => {
    const { db } = fakeDb(() => ({ data: clientRow(), error: null }), () => ({ data: { ...AGG, total: 0 }, error: null }));
    const f = vi.fn();
    const r = await handleLiveAnalyse(req("/api/nrr01/analyse", input), deps(db, f));
    expect((await r.json()).code).toBe("no_contacts");
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses archived clients, unknown clients and contact details in the inputs", async () => {
    const archived = fakeDb(() => ({ data: clientRow({ status: "archived" }), error: null }));
    expect((await (await handleLiveAnalyse(req("/api/nrr01/analyse", input), deps(archived.db))).json()).code).toBe("archived_client");
    const missing = fakeDb(() => ({ data: null, error: null }));
    expect((await handleLiveAnalyse(req("/api/nrr01/analyse", input), deps(missing.db))).status).toBe(404);
    const withEmail = { ...input, target_customer: "Write to someone@example.com" };
    expect((await (await handleLiveAnalyse(req("/api/nrr01/analyse", withEmail), deps(missing.db))).json()).code).toBe("contact_details");
  });

  it("reports a save failure honestly", async () => {
    const { db } = fakeDb(
      (c) => c.table === "nrr_clients" ? { data: clientRow(), error: null } : { data: null, error: { code: "42501" } },
      () => ({ data: AGG, error: null }),
    );
    const r = await handleLiveAnalyse(req("/api/nrr01/analyse", input), deps(db, vi.fn(async () => res(NRR01))));
    expect(r.status).toBe(500);
    expect((await r.json()).code).toBe("not_saved");
  });
});

describe("live NRR 02 (campaign draft from a saved analysis)", () => {
  const input = { client_id: CLIENT, analysis_id: ANALYSIS_ID, brand_tone: "Friendly and local" };

  it("loads the saved analysis under RLS and saves the campaign as a draft", async () => {
    const { db, calls } = fakeDb((c) => {
      if (c.table === "nrr_clients") return { data: clientRow(), error: null };
      if (c.table === "nrr_campaign_analyses") return { data: { id: ANALYSIS_ID, client_id: CLIENT, campaign_goal: "Book services", result: NRR01 }, error: null };
      return { data: { id: CAMPAIGN_ID }, error: null };
    });
    const r = await handleLiveCampaign(req("/api/nrr02/campaign", input), deps(db, vi.fn(async () => res(NRR02))));
    expect(await r.json()).toMatchObject({ ok: true, campaign_id: CAMPAIGN_ID });
    const insert = calls.find((c) => c.op === "insert")!;
    expect(insert.table).toBe("nrr_campaigns");
    expect(insert.payload).toMatchObject({ client_id: CLIENT, analysis_id: ANALYSIS_ID, brand_tone: "Friendly and local", subject: "Is your boiler ready?" });
    expect(insert.payload).not.toHaveProperty("status"); // the database default ('draft') applies; nothing can be approved
    expect(calls.find((c) => c.table === "nrr_campaign_analyses")!.filters).toContainEqual(["eq", "client_id", CLIENT]);
  });

  it("refuses an analysis that belongs to another client (or doesn't exist)", async () => {
    const { db } = fakeDb((c) => (c.table === "nrr_clients" ? { data: clientRow(), error: null } : { data: null, error: null }));
    const f = vi.fn();
    const r = await handleLiveCampaign(req("/api/nrr02/campaign", input), deps(db, f));
    expect((await r.json()).code).toBe("unknown_analysis");
    expect(f).not.toHaveBeenCalled();
  });
});

describe("live NRR 03 (test-mode preparation)", () => {
  it("sends the saved campaign with human_approved false, and saves the blocked result", async () => {
    const { db, calls } = fakeDb((c) => (c.op === "update" ? { data: null, error: null } : { data: campaignRow(), error: null }), () => ({ data: { marketing_eligible: 3 }, error: null }));
    const f = vi.fn(async () => res({ error: "Campaign blocked: human approval is required and marketing eligibility is not verified" }, 400));
    const r = await handleLivePrepare(req("/api/nrr03/prepare", { campaign_id: CAMPAIGN_ID }), deps(db, f));
    expect(await r.json()).toMatchObject({ ok: true, outcome: "blocked" });
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent).toMatchObject({ human_approved: false, test_mode: true, marketing_eligibility_verified: false });
    const update = calls.find((c) => c.op === "update")!;
    expect(update.payload).toMatchObject({ preparation: { outcome: "blocked" } });
  });

  it("refuses an archived or unknown campaign", async () => {
    const { db } = fakeDb(() => ({ data: null, error: null }));
    const r = await handleLivePrepare(req("/api/nrr03/prepare", { campaign_id: CAMPAIGN_ID }), deps(db));
    expect((await r.json()).code).toBe("unknown_campaign");
  });
});

describe("live NRR 03 (create one unsent Brevo draft)", () => {
  const body = { campaign_id: CAMPAIGN_ID, confirmation: DRAFT_CONFIRMATION_TOKEN };
  const GOOD = { ok: true, campaign_id: 123456, campaign_name: "Winter service reminder", campaign_status: "draft", provider: "brevo", test_mode: true, sent: false, scheduled: false, recipients_attached: false };

  it("needs the confirmation token", async () => {
    const f = vi.fn();
    const r = await handleLiveCreateDraft(req("/api/nrr03/create-draft", { campaign_id: CAMPAIGN_ID }), deps(fakeDb(() => ({ data: campaignRow(), error: null })).db, f));
    expect((await r.json()).code).toBe("not_confirmed");
    expect(f).not.toHaveBeenCalled();
  });

  it("records the Brevo draft id on the campaign", async () => {
    const { db, calls } = fakeDb((c) => (c.op === "update" ? { data: null, error: null } : { data: campaignRow(), error: null }), () => ({ data: { marketing_eligible: 0 }, error: null }));
    const r = await handleLiveCreateDraft(req("/api/nrr03/create-draft", body), deps(db, vi.fn(async () => res(GOOD))));
    expect(r.status).toBe(200);
    const update = calls.find((c) => c.op === "update")!;
    expect(update.payload).toMatchObject({ brevo_campaign_id: "123456", brevo_campaign_status: "draft", brevo_attempt: null });
  });

  it("refuses a second draft or an uncertain earlier attempt unless acknowledged", async () => {
    const f = vi.fn();
    const existing = fakeDb(() => ({ data: campaignRow({ brevo_campaign_id: "99", brevo_campaign_status: "draft", brevo_created_at: "2026-12-01T10:00:00Z" }), error: null }));
    expect((await (await handleLiveCreateDraft(req("/api/nrr03/create-draft", body), deps(existing.db, f))).json()).code).toBe("already_created");
    const uncertain = fakeDb(() => ({ data: campaignRow({ brevo_attempt: { state: "uncertain" } }), error: null }));
    expect((await (await handleLiveCreateDraft(req("/api/nrr03/create-draft", body), deps(uncertain.db, f))).json()).code).toBe("attempt_uncertain");
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses content that still has the temporary first-name marker", async () => {
    const { db } = fakeDb(() => ({ data: campaignRow({ email_body: "Hello [[NRR_FIRSTNAME]]," }), error: null }));
    const r = await handleLiveCreateDraft(req("/api/nrr03/create-draft", body), deps(db));
    expect((await r.json()).code).toBe("temporary_marker");
  });

  it("still returns the Brevo id if it couldn't be saved", async () => {
    const { db } = fakeDb((c) => (c.op === "update" ? { data: null, error: { code: "XX000" } } : { data: campaignRow(), error: null }), () => ({ data: { marketing_eligible: 0 }, error: null }));
    const out = await (await handleLiveCreateDraft(req("/api/nrr03/create-draft", body), deps(db, vi.fn(async () => res(GOOD))))).json();
    expect(out).toMatchObject({ saved: false });
    expect(out.save_warning).toContain("123456");
  });
});

describe("live NRR 04 (reply analysis saved as a lead)", () => {
  const input = { client_id: CLIENT, campaign_name: "Winter service reminder", reply_text: "I'd like to book a service please.", confirmed: true };
  const AI = { category: "interested", summary: "Wants a service.", recommended_action: "Call the customer personally.", requires_human: true, stop_followups: true, warnings: [] };

  it("needs the authorisation confirmation and refuses contact details", async () => {
    const { db } = fakeDb(() => ({ data: clientRow(), error: null }));
    expect((await (await handleLiveReply(req("/api/nrr04/analyse-reply", { ...input, confirmed: false }), deps(db))).json()).code).toBe("not_confirmed");
    expect((await (await handleLiveReply(req("/api/nrr04/analyse-reply", { ...input, reply_text: "Ring me on 07700 900123" }), deps(db))).json()).code).toBe("contact_details");
  });

  it("saves the reply as awaiting review and returns the saved record", async () => {
    const saved = {
      id: REPLY_ID, client_id: CLIENT, campaign_id: null, campaign_name: input.campaign_name, target_segment: null, reply_text: input.reply_text,
      category: "interested", summary: AI.summary, recommended_action: AI.recommended_action, warnings: [], lead_status: "awaiting_review", note: "",
      status_history: [{ status: "awaiting_review", at: "2026-12-02T10:00:00Z" }], created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-02T10:00:00Z",
    };
    const { db, calls } = fakeDb((c) => (c.table === "nrr_clients" ? { data: clientRow(), error: null } : c.op === "select" ? { data: null, error: null } : { data: saved, error: null }));
    const out = await (await handleLiveReply(req("/api/nrr04/analyse-reply", input), deps(db, vi.fn(async () => res(AI))))).json();
    expect(out).toMatchObject({ ok: true, record: { id: REPLY_ID, status: "awaiting_review", analysis: { category: "interested", requires_human: true, stop_followups: true } } });
    const insert = calls.find((c) => c.op === "insert")!;
    expect(insert.payload).toMatchObject({ lead_status: "awaiting_review", requires_human: true, stop_followups: true });
  });

  it("refuses an AI result without both safety flags, and saves nothing", async () => {
    const { db, calls } = fakeDb(() => ({ data: clientRow(), error: null }));
    const r = await handleLiveReply(req("/api/nrr04/analyse-reply", input), deps(db, vi.fn(async () => res({ ...AI, stop_followups: false }))));
    expect(r.ok).toBe(false);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });
});

describe("notification events from live handlers", () => {
  it("an uncertain Brevo draft outcome raises a campaign-error event (generic, owner-only)", async () => {
    const campaignError = vi.fn(async () => ({ status: "sent" }));
    const { db } = fakeDb((c) => (c.op === "update" ? { data: null, error: null } : { data: campaignRow(), error: null }), () => ({ data: { marketing_eligible: 0 }, error: null }));
    const r = await handleLiveCreateDraft(
      req("/api/nrr03/create-draft", { campaign_id: CAMPAIGN_ID, confirmation: DRAFT_CONFIRMATION_TOKEN }),
      deps(db, vi.fn(async () => { throw new TypeError("network down"); }), { notify: { campaignError } as unknown as LiveDeps["notify"] }),
    );
    expect(r.ok).toBe(false);
    await vi.waitFor(() => expect(campaignError).toHaveBeenCalledWith(db, expect.objectContaining({ campaignId: CAMPAIGN_ID, clientId: CLIENT }), ENV));
  });

  it("a reply pasted in by the owner is passed on as 'manual' (no alert is sent for it)", async () => {
    const replyAnalysed = vi.fn(async () => ({ status: "skipped_manual" }));
    const saved = {
      id: REPLY_ID, client_id: CLIENT, campaign_id: null, campaign_name: "Winter service reminder", target_segment: null, reply_text: "Yes please.",
      category: "interested", summary: "s", recommended_action: "a", warnings: [], lead_status: "awaiting_review", note: "",
      status_history: [], created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-02T10:00:00Z",
    };
    const { db } = fakeDb((c) => (c.table === "nrr_clients" ? { data: clientRow(), error: null } : c.op === "select" ? { data: null, error: null } : { data: saved, error: null }));
    const AI = { category: "interested", summary: "s", recommended_action: "a", requires_human: true, stop_followups: true, warnings: [] };
    await handleLiveReply(req("/api/nrr04/analyse-reply", { client_id: CLIENT, campaign_name: "Winter service reminder", reply_text: "Yes please.", confirmed: true }),
      deps(db, vi.fn(async () => res(AI)), { notify: { replyAnalysed } as unknown as LiveDeps["notify"] }));
    await vi.waitFor(() => expect(replyAnalysed).toHaveBeenCalledWith(db, expect.objectContaining({ id: REPLY_ID, category: "interested" }), "manual", ENV));
  });
});
