// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { buildNrr03DraftCreationBody, buildNrr03DemoBody } from "@/lib/demo/nrr03-payload";
import { classifyDraftBody, classifyDraftClientError, validateDraftObject } from "@/lib/integrations/nrr03-draft-response";
import { handleCreateDraftRequest } from "@/lib/integrations/nrr03-draft-handler";
import { handlePrepareRequest } from "@/lib/integrations/nrr03-handler";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { createDemoSessionToken } from "@/lib/auth/demo-session";
import { demoDatabaseStats, getDemoContacts } from "@/lib/demo/customer-database";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";
import { DRAFT_CONFIRMATION_TOKEN } from "@/lib/campaigns/preparation";

const SECRET = "test-secret-not-real";
const HOOK = "https://hook.eu1.make.com/nrr03-test";
const ENV = { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR03_WEBHOOK_URL: HOOK, MAKE_NRR01_WEBHOOK_URL: "https://hook.eu1.make.com/n1", MAKE_NRR02_WEBHOOK_URL: "https://hook.eu1.make.com/n2", MAKE_NRR04_WEBHOOK_URL: "https://hook.eu1.make.com/n4", BREVO_API_KEY: "xkeysib-never-used" };
const T = '{{ contact.FIRSTNAME|default:"there" }}';
const DRAFT = {
  campaign_name: "Winter Boiler Service Reminder", subject_line: "Is your boiler ready for winter?",
  email_body: `Hello ${T},\n\nIt has been a while since we last serviced your boiler.\n\nKind regards,\nABC Plumbing & Heating`,
  follow_up_email: null, call_to_action: "Reply to this email to arrange a convenient time", target_segment: "Past boiler service customers",
};
const GOOD = { ok: true, campaign_id: 123456, campaign_name: DRAFT.campaign_name, campaign_status: "draft", provider: "brevo", test_mode: true, sent: false, scheduled: false, recipients_attached: false };
const res = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const BODY = { client_id: DEMO_CLIENT_IDS.abc, confirmation: DRAFT_CONFIRMATION_TOKEN, draft: DRAFT };

function req(body: unknown, cookie: string | null, origin: string | null = "https://dash.test", path = "/api/nrr03/create-draft") {
  const headers: Record<string, string> = { host: "dash.test", "content-type": "application/json" };
  if (cookie) headers.cookie = `nrr_demo_session=${cookie}`;
  if (origin) headers.origin = origin;
  return new Request(`https://dash.test${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}
const deps = (fetchImpl: unknown, extra: object = {}) => ({ fetchImpl: fetchImpl as typeof fetch, env: ENV, demoMode: true, guard: createAnalysisGuard(), ...extra });
const run = async (fetchImpl: unknown, body: unknown = BODY, extra: object = {}) => {
  const cookie = await createDemoSessionToken(SECRET);
  const r = await handleCreateDraftRequest(req(body, cookie), deps(fetchImpl, extra));
  return { status: r.status, data: await r.json() };
};

describe("draft-creation request", () => {
  const body = buildNrr03DraftCreationBody(DRAFT);
  it("maps the saved draft, server-derived segment figures and the exact safety booleans", () => {
    expect(body).toEqual({
      business_name: "ABC Plumbing & Heating", ...DRAFT, segment_contact_count: 30, verified_eligible_contacts: 0,
      human_approved: false, marketing_eligibility_verified: false, test_mode: true, draft_only: true, human_draft_approved: true,
    });
    for (const k of ["human_approved", "marketing_eligibility_verified", "test_mode", "draft_only", "human_draft_approved"] as const) expect(typeof body[k]).toBe("boolean");
  });
  it("keeps the Brevo placeholder, contains no recipients or personal data, and leaves eligibility unchanged", () => {
    expect(body.email_body.startsWith(`Hello ${T},`)).toBe(true);
    const json = JSON.stringify(body);
    expect(json).not.toContain("@");
    expect(json).not.toMatch(/recipient|contact_id|list_id|listIds|abc-demo-\d/i);
    for (const c of getDemoContacts()) expect(json).not.toContain(`${c.firstName} ${c.lastName}`);
    expect(demoDatabaseStats(getDemoContacts()).byIndicator).toEqual({ eligible: 0, unverified: 94, ineligible: 6 });
  });
  it("doesn't change the existing preparation (safety-block) request", () => {
    const prep = buildNrr03DemoBody(DRAFT) as unknown as Record<string, unknown>;
    expect(prep.draft_only).toBeUndefined();
    expect(prep.human_draft_approved).toBeUndefined();
  });
});

describe("draft response validation", () => {
  it("accepts only a fully confirmed unsent draft", () => {
    expect(validateDraftObject(GOOD)).toMatchObject({ kind: "created", draft: { campaign_id: "123456", campaign_status: "draft", sent: false, scheduled: false, recipients_attached: false } });
    expect(classifyDraftBody(JSON.stringify(JSON.stringify({ ...GOOD, campaign_id: "abc_123" })))).toMatchObject({ ok: true, value: { kind: "created", draft: { campaign_id: "abc_123" } } });
  });
  it("never treats a missing or invalid campaign ID as success", () => {
    for (const id of [undefined, null, "", "   ", "12 34", "<script>", "x".repeat(80)]) {
      expect(validateDraftObject({ ...GOOD, campaign_id: id })).toMatchObject({ kind: "uncertain", possible_campaign_id: null });
    }
  });
  it("flags any unconfirmed field as uncertain, and sent/scheduled/recipients as critical", () => {
    for (const [k, v] of [["ok", false], ["campaign_status", "scheduled"], ["provider", "mailchimp"], ["test_mode", false], ["campaign_name", ""], ["sent", "false"], ["recipients_attached", undefined]] as const) {
      expect(validateDraftObject({ ...GOOD, [k]: v }), String(k)).toMatchObject({ kind: "uncertain", critical: false, possible_campaign_id: "123456" });
    }
    for (const k of ["sent", "scheduled", "recipients_attached"]) {
      expect(validateDraftObject({ ...GOOD, [k]: true })).toMatchObject({ kind: "uncertain", critical: true });
    }
  });
  it("recognises existing NRR 03 routes as 'no draft created'", () => {
    expect(classifyDraftBody(JSON.stringify({ status: "blocked", reason: "approval missing" }))).toMatchObject({ ok: true, value: { kind: "blocked" } });
    expect(classifyDraftBody(JSON.stringify({ status: "simulated", simulated: true, draft: { name: "x" } }))).toMatchObject({ ok: true, value: { kind: "not_created" } });
    expect(classifyDraftBody("not json")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(classifyDraftClientError(400, JSON.stringify({ ok: false, error: "campaign_preparation_blocked", message: "human approval and/or verified marketing eligibility is missing" }))).toMatchObject({ kind: "blocked" });
    expect(classifyDraftClientError(400, JSON.stringify({ error: "invalid_request", missing_fields: ["subject_line"] }))).toBeNull();
    expect(classifyDraftClientError(400, JSON.stringify({ error: "x", campaign_id: 99 }))).toMatchObject({ kind: "uncertain", possible_campaign_id: "99" });
  });
});

describe("POST /api/nrr03/create-draft", () => {
  it("requires session, same origin and demo mode", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn();
    expect((await handleCreateDraftRequest(req(BODY, null), deps(f))).status).toBe(401);
    expect((await handleCreateDraftRequest(req(BODY, cookie, "https://evil.example"), deps(f))).status).toBe(403);
    expect((await handleCreateDraftRequest(req(BODY, cookie), deps(f, { demoMode: false }))).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it("requires the explicit confirmation and a clean draft before calling anything", async () => {
    const f = vi.fn();
    expect((await run(f, { ...BODY, confirmation: undefined })).data.code).toBe("not_confirmed");
    expect((await run(f, { ...BODY, confirmation: true })).data.code).toBe("not_confirmed");
    expect((await run(f, { ...BODY, client_id: DEMO_CLIENT_IDS.brightside })).data.code).toBe("unknown_client");
    expect((await run(f, { ...BODY, draft: { ...DRAFT, email_body: "Hello [[NRR_FIRSTNAME]]," } })).data.code).toBe("temporary_marker");
    expect((await run(f, { ...BODY, draft: { ...DRAFT, email_body: "Write to jane@realmail.com" } })).data.code).toBe("contact_details");
    expect((await run(f, { ...BODY, draft: { ...DRAFT, subject_line: "" } })).data.code).toBe("bad_request");
    expect(f).not.toHaveBeenCalled();
  });

  it("creates a draft, sends server-set booleans whatever the browser claims, and calls only NRR 03", async () => {
    const f = vi.fn(async () => res(GOOD));
    const { status, data } = await run(f, { ...BODY, human_approved: true, marketing_eligibility_verified: true, test_mode: false, draft_only: false, human_draft_approved: false, recipients: ["x"], draft: { ...DRAFT, human_approved: true } });
    expect(status).toBe(200);
    expect(data).toMatchObject({ ok: true, outcome: "created", draft: { campaign_id: "123456", campaign_status: "draft", sent: false, scheduled: false, recipients_attached: false, test_mode: true } });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(HOOK);
    const sent = JSON.parse(String(init.body));
    expect(sent).toMatchObject({ human_approved: false, marketing_eligibility_verified: false, test_mode: true, draft_only: true, human_draft_approved: true, segment_contact_count: 30, verified_eligible_contacts: 0 });
    expect(sent.email_body.startsWith(`Hello ${T},`)).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/recipients|xkeysib/);
    expect(JSON.stringify(init)).not.toContain("xkeysib-never-used");
  });

  it("missing campaign ID or invalid JSON → uncertain (draft may exist), never success", async () => {
    expect(await run(vi.fn(async () => res({ ...GOOD, campaign_id: undefined })))).toMatchObject({ status: 502, data: { ok: false, code: "uncertain_outcome", draft_may_exist: true } });
    expect(await run(vi.fn(async () => res("<html>Bad gateway</html>")))).toMatchObject({ status: 502, data: { code: "invalid_response", draft_may_exist: true } });
    expect(await run(vi.fn(async () => res({ ...GOOD, sent: true })))).toMatchObject({ data: { code: "uncertain_outcome", critical: true, possible_campaign_id: "123456" } });
  });

  it("maps HTTP 400 (safety block / invalid), 401, 403, 429 and 500 correctly", async () => {
    const blocked = await run(vi.fn(async () => res({ ok: false, error: "campaign_preparation_blocked", message: "human approval and/or verified marketing eligibility is missing" }, 400)));
    expect(blocked).toMatchObject({ status: 200, data: { ok: true, outcome: "blocked" } });
    const invalid = await run(vi.fn(async () => res({ error: "invalid_request", message: "subject_line is required" }, 400)));
    expect(invalid).toMatchObject({ status: 502, data: { code: "rejected", draft_may_exist: false, detail: "invalid_request — subject_line is required" } });
    for (const s of [401, 403]) expect((await run(vi.fn(async () => res("Unauthorized", s)))).data).toMatchObject({ code: "rejected", draft_may_exist: false });
    expect((await run(vi.fn(async () => res("Too many", 429)))).data).toMatchObject({ code: "rate_limited", draft_may_exist: false });
    expect((await run(vi.fn(async () => res("Scenario failed", 500)))).data).toMatchObject({ code: "unavailable", draft_may_exist: true });
  });

  it("network failure and timeout → uncertain", async () => {
    expect((await run(vi.fn(async () => { throw new TypeError("fetch failed"); }))).data).toMatchObject({ code: "unavailable", draft_may_exist: true });
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
    expect(await run(hang, BODY, { timeoutMs: 30 })).toMatchObject({ status: 504, data: { code: "timeout", draft_may_exist: true } });
  });

  it("prevents concurrent duplicates and applies stricter rate limits", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    let finish!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { finish = r; }));
    const d = deps(f, { guard: createAnalysisGuard({ perSession: 1 }) });
    const first = handleCreateDraftRequest(req(BODY, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect((await handleCreateDraftRequest(req(BODY, cookie), d)).status).toBe(409);
    finish(res(GOOD));
    expect((await first).status).toBe(200);
    expect((await handleCreateDraftRequest(req(BODY, cookie), d)).status).toBe(429);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("the existing NRR 03 safety-block preparation still behaves as before", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn(async () => res({ ok: false, error: "campaign_preparation_blocked", message: "human approval and/or verified marketing eligibility is missing" }, 400));
    const r = await handlePrepareRequest(req({ client_id: DEMO_CLIENT_IDS.abc, draft: DRAFT }, cookie, "https://dash.test", "/api/nrr03/prepare"), deps(f));
    expect(await r.json()).toMatchObject({ ok: true, outcome: "blocked" });
    const sent = JSON.parse(String((f.mock.calls[0] as unknown as [URL, RequestInit])[1].body));
    expect(sent.draft_only).toBeUndefined();
    expect(sent.human_draft_approved).toBeUndefined();
  });
});
