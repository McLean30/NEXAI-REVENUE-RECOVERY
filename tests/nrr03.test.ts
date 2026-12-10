// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getDemoContacts, demoDatabaseStats } from "@/lib/demo/customer-database";
import { buildNrr03DemoBody, eligibilityFacts } from "@/lib/demo/nrr03-payload";
import { classifyNrr03Body, classifyNrr03ClientError } from "@/lib/integrations/nrr03-response";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { handlePrepareRequest, BLOCKED_MESSAGE } from "@/lib/integrations/nrr03-handler";
import { createDemoSessionToken } from "@/lib/auth/demo-session";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";
import { SIMULATED_LABEL, contentStatus } from "@/lib/campaigns/preparation";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SECRET = "test-secret-not-real";
const ENV = { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR03_WEBHOOK_URL: "https://hook.eu1.make.com/nrr03-test", BREVO_API_KEY: "should-never-be-used" };
const DRAFT = {
  campaign_name: "Winter boiler service reminder",
  subject_line: "Is your boiler ready for winter?",
  email_body: "Hello,\n\nIt has been a while since we last serviced your boiler.\n\nKind regards,\nABC Plumbing & Heating",
  follow_up_email: "Hello again,\n\nJust a gentle reminder.",
  call_to_action: "Reply to this email to arrange a convenient time",
  target_segment: "Past boiler service customers",
};
const res = (body: string, status = 200) => new Response(body, { status });

describe("NRR 03 payload", () => {
  const body = buildNrr03DemoBody(DRAFT);
  it("keeps eligibility figures truthful and unchanged", () => {
    const stats = demoDatabaseStats(getDemoContacts());
    expect(stats.byIndicator).toEqual({ eligible: 0, unverified: 94, ineligible: 6 });
    const f = eligibilityFacts(DRAFT.target_segment);
    expect(f).toMatchObject({ total: 100, verifiedEligible: 0, unverified: 94, ineligible: 6, segmentKey: "boiler_service", segmentCount: 30, segmentVerifiedEligible: 0 });
    expect(body.verified_eligible_contacts).toBe(0);
    expect(body.marketing_eligibility_verified).toBe(false);
    expect(body.segment_contact_count).toBe(30);
  });
  it("never fabricates approval and always uses test mode", () => {
    expect(body.human_approved).toBe(false);
    expect(body.test_mode).toBe(true);
  });
  it("contains the campaign and no personal customer data", () => {
    expect(body).toMatchObject({ business_name: "ABC Plumbing & Heating", ...DRAFT });
    const json = JSON.stringify(body);
    expect(json).not.toContain("@");
    expect(json).not.toMatch(/abc-demo-\d/);
    for (const c of getDemoContacts()) {
      expect(json).not.toContain(`${c.firstName} ${c.lastName}`);
      expect(json).not.toContain(c.lastServiceDate);
    }
  });
  it("handles an unknown segment without inventing counts", () => {
    const b = buildNrr03DemoBody({ ...DRAFT, target_segment: "Lapsed homeowners" });
    expect(b.segment_contact_count).toBeNull();
    expect(b.marketing_eligibility_verified).toBe(false);
    expect(b.verified_eligible_contacts).toBe(0);
  });
});

describe("NRR 03 response classification", () => {
  it("treats approval/eligibility refusals as an expected safety block (4xx and 200)", () => {
    expect(classifyNrr03ClientError(400, JSON.stringify({ error: "Campaign blocked: human approval is required and marketing eligibility is not verified" })))
      .toMatchObject({ kind: "blocked", reasons: ["Campaign blocked: human approval is required and marketing eligibility is not verified"] });
    expect(classifyNrr03ClientError(403, "Not approved: human_approved must be true")).toMatchObject({ kind: "blocked" });
    expect(classifyNrr03ClientError(400, JSON.stringify({ missing_fields: ["human_approved", "marketing_eligibility_verified"] }))).toMatchObject({ kind: "blocked" });
    const r = classifyNrr03Body(JSON.stringify({ status: "blocked", reason: "Marketing eligibility not verified" }));
    expect(r).toMatchObject({ ok: true, value: { kind: "blocked" } });
    expect(classifyNrr03Body(JSON.stringify({ success: false, message: "Final approval missing" }))).toMatchObject({ ok: true, value: { kind: "blocked" } });
  });
  it("treats other 4xx validation errors as invalid requests", () => {
    expect(classifyNrr03ClientError(400, JSON.stringify({ missing_fields: ["campaign_name", "human_approved"] }))).toBeNull();
    expect(classifyNrr03ClientError(400, "Missing required field: sender_email")).toBeNull();
    expect(classifyNrr03Body(JSON.stringify({ status: "error", message: "subject_line too long" }))).toMatchObject({ ok: true, value: { kind: "invalid", detail: "subject_line too long" } });
  });
  it("recognises a simulated draft and keeps only safe display fields", () => {
    const r = classifyNrr03Body(JSON.stringify({
      status: "simulated", message: "Test mode: simulated Brevo draft", draft: { name: "Winter boiler service reminder", subject: "Is your boiler ready?", list: "Demo list" },
      api_key: "xkeysib-should-not-show", preview_url: "https://app.brevo.com/x",
    }));
    expect(r.ok && r.value.kind).toBe("simulated");
    if (r.ok && r.value.kind === "simulated") {
      expect(r.value.marked_simulated).toBe(true);
      const text = JSON.stringify(r.value.fields);
      expect(text).toContain("Winter boiler service reminder");
      expect(text).not.toMatch(/xkeysib|brevo\.com|api key|preview url/i);
    }
    const unmarked = classifyNrr03Body(JSON.stringify({ campaign_name: "X", campaign_id: "123" }));
    expect(unmarked).toMatchObject({ ok: true, value: { kind: "simulated", marked_simulated: false } });
  });
  it("rejects invalid or empty responses", () => {
    expect(classifyNrr03Body("not json")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(classifyNrr03Body("Accepted")).toMatchObject({ ok: false, code: "no_ai_response" });
    expect(classifyNrr03Body("{}")).toMatchObject({ ok: false, code: "missing_fields" });
  });
  it("labels and content statuses never imply approval", () => {
    expect(SIMULATED_LABEL).toBe("SIMULATED DRAFT — NOT CREATED IN BREVO");
    expect(contentStatus({ dirty: false, flagCount: 0 })).toBe("ready_for_review");
    expect(contentStatus({ dirty: true, flagCount: 0 })).toBe("draft");
    expect(contentStatus({ dirty: false, flagCount: 2 })).toBe("draft");
  });
});

function req(body: unknown, cookie: string | null, origin: string | null = "https://dash.test") {
  const headers: Record<string, string> = { host: "dash.test", "content-type": "application/json" };
  if (cookie) headers.cookie = `nrr_demo_session=${cookie}`;
  if (origin) headers.origin = origin;
  return new Request("https://dash.test/api/nrr03/prepare", { method: "POST", headers, body: JSON.stringify(body) });
}
const deps = (fetchImpl: unknown, extra: object = {}) => ({ fetchImpl: fetchImpl as typeof fetch, env: ENV, demoMode: true, guard: createAnalysisGuard(), ...extra });
const BODY = { client_id: DEMO_CLIENT_IDS.abc, draft: DRAFT };

describe("POST /api/nrr03/prepare", () => {
  it("requires a session, same origin and demo mode, without calling Make.com", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn();
    expect((await handlePrepareRequest(req(BODY, null), deps(f))).status).toBe(401);
    expect((await handlePrepareRequest(req(BODY, cookie, "https://evil.example"), deps(f))).status).toBe(403);
    expect((await handlePrepareRequest(req(BODY, cookie), deps(f, { demoMode: false }))).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it("validates the draft and refuses contact details", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn();
    expect((await handlePrepareRequest(req({ ...BODY, client_id: DEMO_CLIENT_IDS.brightside }, cookie), deps(f))).status).toBe(404);
    expect((await handlePrepareRequest(req({ ...BODY, draft: { ...DRAFT, email_body: "" } }, cookie), deps(f))).status).toBe(400);
    expect((await handlePrepareRequest(req({ ...BODY, draft: { ...DRAFT, subject_line: "x".repeat(300) } }, cookie), deps(f))).status).toBe(400);
    const pii = await handlePrepareRequest(req({ ...BODY, draft: { ...DRAFT, email_body: "Contact jane@realmail.com" } }, cookie), deps(f));
    expect(pii.status).toBe(400);
    expect(await pii.json()).toMatchObject({ code: "contact_details" });
    expect((await handlePrepareRequest(req({ ...BODY, draft: { ...DRAFT, call_to_action: "Call 01632 960214" } }, cookie), deps(f))).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("reports missing configuration", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const r = await handlePrepareRequest(req(BODY, cookie), deps(vi.fn(), { env: { NRR_DEMO_ACCESS_PASSWORD: SECRET } }));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "not_configured" });
  });

  it("sends truthful values even if the browser claims approval, and never uses the Brevo key", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn(async () => res(JSON.stringify({ error: "Human approval and marketing eligibility verification are required" }), 400));
    const r = await handlePrepareRequest(req({ ...BODY, human_approved: true, marketing_eligibility_verified: true, test_mode: false, draft: { ...DRAFT, human_approved: true } }, cookie), deps(f));
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data).toMatchObject({ ok: true, outcome: "blocked", message: BLOCKED_MESSAGE, meta: { human_approved: false, marketing_eligibility_verified: false, verified_eligible_contacts: 0, test_mode: true, http_status: 400 } });
    const [calledUrl, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(calledUrl)).toBe(ENV.MAKE_NRR03_WEBHOOK_URL);
    const sent = JSON.parse(String(init.body));
    expect(sent).toMatchObject({ human_approved: false, marketing_eligibility_verified: false, test_mode: true, segment_contact_count: 30, verified_eligible_contacts: 0 });
    expect(JSON.stringify(init)).not.toContain("should-never-be-used");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("shows a 400 validation error clearly (invalid request)", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn(async () => res(JSON.stringify({ error: "Missing required field: sender_name. See https://hook.eu1.make.com/abc" }), 400));
    const r = await handlePrepareRequest(req(BODY, cookie), deps(f));
    expect(r.status).toBe(502);
    const data = await r.json();
    expect(data).toMatchObject({ ok: false, code: "rejected", missing_fields: ["sender_name"] });
    expect(data.detail).toContain("Missing required field: sender_name");
    expect(JSON.stringify(data)).not.toContain("hook.eu1.make.com");
  });

  it("returns a simulated draft labelled as simulated", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn(async () => res(JSON.stringify({ status: "simulated", simulated: true, draft: { campaign_name: DRAFT.campaign_name, subject: DRAFT.subject_line } })));
    const data = await (await handlePrepareRequest(req(BODY, cookie), deps(f))).json();
    expect(data).toMatchObject({ ok: true, outcome: "simulated", marked_simulated: true });
    expect(JSON.stringify(data.fields)).toContain(DRAFT.campaign_name);
  });

  it.each([[429, 503, "rate_limited"], [500, 502, "unavailable"]])("maps HTTP %i → %i %s", async (up, status, code) => {
    const cookie = await createDemoSessionToken(SECRET);
    const r = await handlePrepareRequest(req(BODY, cookie), deps(vi.fn(async () => res("internal", up))));
    expect(r.status).toBe(status);
    expect(await r.json()).toMatchObject({ code });
  });

  it("handles invalid JSON, network errors and timeouts", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    expect(await (await handlePrepareRequest(req(BODY, cookie), deps(vi.fn(async () => res("<html>"))))).json()).toMatchObject({ code: "invalid_response" });
    expect(await (await handlePrepareRequest(req(BODY, cookie), deps(vi.fn(async () => { throw new TypeError("fetch failed"); })))).json()).toMatchObject({ code: "unavailable" });
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
    expect((await handlePrepareRequest(req(BODY, cookie), deps(hang, { timeoutMs: 30 }))).status).toBe(504);
  });

  it("prevents duplicate concurrent requests and rate-limits", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    let finish!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { finish = r; }));
    const d = deps(f, { guard: createAnalysisGuard({ perSession: 2 }) });
    const first = handlePrepareRequest(req(BODY, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    const dup = await handlePrepareRequest(req(BODY, cookie), d);
    expect(dup.status).toBe(409);
    finish(res(JSON.stringify({ status: "blocked", reason: "approval required" })));
    expect((await first).status).toBe(200);
    const second = handlePrepareRequest(req(BODY, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    finish(res(JSON.stringify({ status: "blocked", reason: "approval required" })));
    await second;
    expect((await handlePrepareRequest(req(BODY, cookie), d)).status).toBe(429);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("Brevo key isolation", () => {
  it("only the server-only Brevo client reads the BREVO_API_KEY value (Settings only checks presence)", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(n) && /env(?:\.|\[\s*["'`])BREVO_API_KEY/.test(readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    walk("src");
    // Live delivery (verify senders/drafts, send an approved campaign) reads it in exactly one server-only module.
    expect(hits.map((h) => h.replace(/\\/g, "/"))).toEqual(["src/lib/brevo/api.ts"]);
    const client = readFileSync("src/lib/brevo/api.ts", "utf8");
    expect(client.startsWith('import "server-only";')).toBe(true);
    expect(client).toMatch(/BREVO_API_BASE = "https:\/\/api\.brevo\.com\/v3"/);
    expect(client).not.toMatch(/console\.[a-z]+\([^)]*key/i);
    expect(readFileSync("src/lib/config.ts", "utf8")).toMatch(/has\("BREVO_API_KEY"\)/);
  });
});
