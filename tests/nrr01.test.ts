// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getDemoContacts } from "@/lib/demo/customer-database";
import { buildNrr01DemoPayload, MIN_GROUP_SIZE, toNrr01WebhookBody } from "@/lib/demo/nrr01-payload";
import { parseNrr01Response } from "@/lib/integrations/nrr01-response";
import { callNrr01Webhook, getNrr01WebhookUrl } from "@/lib/integrations/nrr01-client";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { handleAnalyseRequest } from "@/lib/integrations/nrr01-handler";
import { createDemoSessionToken } from "@/lib/auth/demo-session";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";

const SECRET = "test-secret-not-real";
const HOOK = "https://hook.eu1.make.com/test-hook-id";
const ENV = { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR01_WEBHOOK_URL: HOOK };
const contacts = getDemoContacts();

const GOOD = {
  recommended_segment: "Past boiler service customers overdue an annual service",
  reasoning: "30 customers, most serviced over a year ago.",
  campaign_strategy: "Friendly annual-service reminder.",
  subject_lines: ["Is your boiler due a service?", "Winter-ready heating", "A quick reminder from ABC"],
  email_draft: "Hi there,\n\nIt's been a while since your last boiler service...",
  follow_up_draft: "Just a quick follow-up...",
  call_to_action: "Book your boiler service",
  warnings: ["No contacts are verified eligible for marketing."],
};

const textResponse = (body: string, init: ResponseInit = { status: 200 }) => new Response(body, init);
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const mockFetch = (impl: () => Response | Promise<Response>) => vi.fn(async (..._args: Parameters<typeof fetch>) => impl());

// --- Payload ---------------------------------------------------------------
describe("NRR 01 webhook body", () => {
  const body = toNrr01WebhookBody(buildNrr01DemoPayload(contacts));
  const json = JSON.stringify(body);

  it("is built from the 100 fictional contacts", () => {
    expect(contacts).toHaveLength(100);
    expect(body.customer_segments.reduce((t, s) => t + s.customer_count, 0)).toBe(100);
  });

  it("has exactly the fields the webhook expects, with the right types", () => {
    expect(Object.keys(body).sort()).toEqual(
      ["approved_offer", "business_description", "business_name", "campaign_goal", "customer_segments", "services", "target_customer", "test_mode"],
    );
    expect(body.business_name).toBe("ABC Plumbing & Heating");
    expect(Array.isArray(body.services)).toBe(true);
    expect(Array.isArray(body.customer_segments)).toBe(true);
    expect(body.test_mode).toBe(true);
    expect(body.approved_offer).toBeNull();
  });

  it("contains aggregate segments 30/20/15/35 with minimum-group protection", () => {
    expect(body.customer_segments.map((s) => [s.segment, s.customer_count])).toEqual([
      ["boiler_service", 30], ["bathroom_repair", 20], ["heating_installation", 15], ["other", 35],
    ]);
    for (const s of body.customer_segments) {
      expect(s.verified_eligible_count).toBe(0);
      for (const r of s.recency) expect(r.customer_count).toBeGreaterThanOrEqual(MIN_GROUP_SIZE);
      expect(s.recency.reduce((t, r) => t + r.customer_count, 0) + s.recency_withheld_small_groups).toBe(s.customer_count);
    }
  });

  it("contains no personal data", () => {
    expect(json).not.toContain("@");
    expect(json).not.toMatch(/abc-demo-\d/);
    for (const c of contacts) {
      expect(json).not.toContain(`${c.firstName} ${c.lastName}`);
      expect(json).not.toContain(c.email);
      expect(json).not.toContain(c.lastServiceDate);
    }
    for (const k of ["first_name", "last_name", "email", "phone", "contact_id", "last_service_date"]) expect(json).not.toContain(`"${k}"`);
  });

  it("keeps test_mode true and cleans the optional offer", () => {
    const b = toNrr01WebhookBody(buildNrr01DemoPayload(contacts, { approvedOffer: "  10% off\n\tservicing  " }));
    expect(b.test_mode).toBe(true);
    expect(b.approved_offer).toBe("10% off servicing");
    expect(toNrr01WebhookBody(buildNrr01DemoPayload(contacts, { approvedOffer: "x".repeat(500) })).approved_offer).toHaveLength(200);
  });
});

// --- Response parsing -------------------------------------------------------
describe("parseNrr01Response", () => {
  it("accepts a JSON object", () => {
    const r = parseNrr01Response(JSON.stringify(GOOD));
    expect(r).toMatchObject({ ok: true, analysis: { recommended_segment: GOOD.recommended_segment, subject_lines: GOOD.subject_lines } });
  });
  it("accepts JSON text, double-encoded JSON, fenced JSON and wrapped results", () => {
    for (const raw of [
      JSON.stringify(JSON.stringify(GOOD)),
      "```json\n" + JSON.stringify(GOOD, null, 2) + "\n```",
      "Here is the analysis:\n" + JSON.stringify(GOOD) + "\nThanks",
      JSON.stringify({ result: JSON.stringify(GOOD) }),
      JSON.stringify({ Result: GOOD }),
    ]) expect(parseNrr01Response(raw).ok).toBe(true);
  });
  it("normalises object and string values to text", () => {
    const r = parseNrr01Response(JSON.stringify({
      ...GOOD, email_draft: { subject: "Boiler check", body: "Hello" }, warnings: "Check consent", subject_lines: "1. One\n2. Two\n3. Three",
    }));
    expect(r.ok && r.analysis.email_draft).toBe("Subject: Boiler check\n\nHello");
    expect(r.ok && r.analysis.warnings).toEqual(["Check consent"]);
    expect(r.ok && r.analysis.subject_lines).toEqual(["One", "Two", "Three"]);
  });
  it("allows a missing follow-up and empty warnings", () => {
    const noFollowUp: Partial<typeof GOOD> = { ...GOOD };
    delete noFollowUp.follow_up_draft;
    const r = parseNrr01Response(JSON.stringify({ ...noFollowUp, warnings: [] }));
    expect(r.ok && r.analysis.follow_up_draft).toBeNull();
  });
  it("rejects invalid JSON, empty bodies and 'Accepted'", () => {
    expect(parseNrr01Response("not json at all")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseNrr01Response("{broken")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseNrr01Response("[1,2,3]")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseNrr01Response("   ")).toMatchObject({ ok: false, code: "empty_response" });
    expect(parseNrr01Response("Accepted")).toMatchObject({ ok: false, code: "no_ai_response" });
  });
  it("reports missing required fields", () => {
    const partial: Partial<typeof GOOD> = { ...GOOD };
    delete partial.reasoning;
    delete partial.call_to_action;
    expect(parseNrr01Response(JSON.stringify({ ...partial, subject_lines: [] }))).toMatchObject({
      ok: false, code: "missing_fields", missing: ["reasoning", "subject_lines", "call_to_action"],
    });
    const noWarnings: Partial<typeof GOOD> = { ...GOOD };
    delete noWarnings.warnings;
    expect(parseNrr01Response(JSON.stringify(noWarnings))).toMatchObject({ ok: false, missing: ["warnings"] });
  });
  it("ignores prototype tricks and returns plain text only", () => {
    const r = parseNrr01Response(`{"__proto__":{"reasoning":"x"},${JSON.stringify(GOOD).slice(1)}`);
    expect(r.ok).toBe(true);
    expect(({} as Record<string, unknown>).reasoning).toBeUndefined();
  });
});

// --- Webhook client -----------------------------------------------------------
describe("callNrr01Webhook", () => {
  const body = toNrr01WebhookBody(buildNrr01DemoPayload(contacts));
  const url = new URL(HOOK);

  it("only accepts https *.make.com URLs from the server env", () => {
    expect(getNrr01WebhookUrl({})).toBeNull();
    expect(getNrr01WebhookUrl({ MAKE_NRR01_WEBHOOK_URL: HOOK })?.href).toBe(HOOK);
    for (const bad of ["http://hook.eu1.make.com/x", "https://evil.example/x", "https://make.com.evil.example/x", "https://u:p@hook.make.com/x", "nonsense"]) {
      expect(getNrr01WebhookUrl({ MAKE_NRR01_WEBHOOK_URL: bad })).toBeNull();
    }
    expect(getNrr01WebhookUrl({ MAKE_NRR01_WEBHOOK_URL: "http://127.0.0.1:9/x" })).toBeNull();
    expect(getNrr01WebhookUrl({ MAKE_NRR01_WEBHOOK_URL: "http://127.0.0.1:9/x", NRR_TEST_ALLOW_LOCAL_WEBHOOK: "1" })).not.toBeNull();
  });

  it("POSTs the JSON body and parses a 200 response", async () => {
    const f = mockFetch(() => textResponse(JSON.stringify(GOOD)));
    const r = await callNrr01Webhook(body, { url, fetchImpl: f });
    expect(r.ok).toBe(true);
    const [calledUrl, init] = f.mock.calls[0];
    expect(String(calledUrl)).toBe(HOOK);
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it.each([
    [400, "rejected"], [404, "rejected"], [429, "rate_limited"], [500, "unavailable"], [503, "unavailable"],
  ])("maps HTTP %i to %s", async (status, code) => {
    const r = await callNrr01Webhook(body, { url, fetchImpl: mockFetch(() => textResponse("error detail", { status })) });
    expect(r).toMatchObject({ ok: false, code, status });
  });

  it("treats a 200 with invalid or incomplete JSON as a failure", async () => {
    expect(await callNrr01Webhook(body, { url, fetchImpl: mockFetch(() => textResponse("<html>oops</html>")) })).toMatchObject({ ok: false, code: "invalid_response" });
    expect(await callNrr01Webhook(body, { url, fetchImpl: mockFetch(() => textResponse(JSON.stringify({ reasoning: "x" }))) })).toMatchObject({ ok: false, code: "incomplete_response" });
    expect(await callNrr01Webhook(body, { url, fetchImpl: mockFetch(() => textResponse("Accepted")) })).toMatchObject({ ok: false, code: "no_ai_response" });
    expect(await callNrr01Webhook(body, { url, fetchImpl: mockFetch(() => textResponse("x".repeat(300_000))) })).toMatchObject({ ok: false, code: "invalid_response" });
  });

  it("handles network failures", async () => {
    const f = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect(await callNrr01Webhook(body, { url, fetchImpl: f })).toMatchObject({ ok: false, code: "unavailable" });
  });

  it("times out", async () => {
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    }));
    const r = await callNrr01Webhook(body, { url, fetchImpl: hang as unknown as typeof fetch, timeoutMs: 30 });
    expect(r).toMatchObject({ ok: false, code: "timeout" });
  });
});

// --- Guard -----------------------------------------------------------------
describe("analysis guard", () => {
  it("prevents concurrent duplicates per session", () => {
    const g = createAnalysisGuard();
    const a = g.acquire("s1", "ip", 0);
    expect(a.allowed).toBe(true);
    expect(g.acquire("s1", "ip", 1)).toMatchObject({ allowed: false, reason: "in_progress" });
    expect(g.acquire("s2", "ip", 1).allowed).toBe(true);
    if (a.allowed) a.release();
    expect(g.acquire("s1", "ip", 2).allowed).toBe(true);
  });
  it("rate-limits per session, per IP and globally", () => {
    const g = createAnalysisGuard({ perSession: 2, perIp: 3, global: 4, maxConcurrent: 10 });
    const run = (s: string, ip: string) => { const d = g.acquire(s, ip, 0); if (d.allowed) d.release(); return d; };
    expect(run("a", "1").allowed).toBe(true);
    expect(run("a", "1").allowed).toBe(true);
    expect(run("a", "1")).toMatchObject({ allowed: false, reason: "rate_limited" });
    expect(run("b", "1").allowed).toBe(true);
    expect(run("c", "1")).toMatchObject({ allowed: false, reason: "rate_limited" });
    expect(run("d", "2").allowed).toBe(true);
    expect(run("e", "3")).toMatchObject({ allowed: false, reason: "rate_limited" });
  });
  it("caps concurrent analyses overall", () => {
    const g = createAnalysisGuard({ maxConcurrent: 1 });
    expect(g.acquire("a", "1").allowed).toBe(true);
    expect(g.acquire("b", "2")).toMatchObject({ allowed: false, reason: "busy" });
  });
});

// --- Endpoint ------------------------------------------------------------------
async function request(opts: { cookie?: string | null; origin?: string | null; body?: unknown; contentType?: string } = {}) {
  const token = opts.cookie === undefined ? await createDemoSessionToken(SECRET) : opts.cookie;
  const headers: Record<string, string> = { host: "dash.test", "content-type": opts.contentType ?? "application/json" };
  if (token) headers.cookie = `other=1; nrr_demo_session=${token}`;
  if (opts.origin !== null) headers.origin = opts.origin ?? "https://dash.test";
  return new Request("https://dash.test/api/nrr01/analyse", {
    method: "POST", headers, body: JSON.stringify(opts.body ?? { client_id: DEMO_CLIENT_IDS.abc }),
  });
}
const deps = (fetchImpl: typeof fetch, extra: object = {}) => ({ fetchImpl, env: ENV, demoMode: true, guard: createAnalysisGuard(), ...extra });

describe("POST /api/nrr01/analyse", () => {
  it("requires a valid demo session and never calls Make.com without one", async () => {
    const f = mockFetch(() => textResponse(JSON.stringify(GOOD)));
    for (const cookie of [null, "garbage", await createDemoSessionToken("other-secret")]) {
      const res = await handleAnalyseRequest(await request({ cookie }), deps(f));
      expect(res.status).toBe(401);
    }
    const expired = await createDemoSessionToken(SECRET, Date.now() - 9 * 3600_000);
    expect((await handleAnalyseRequest(await request({ cookie: expired }), deps(f))).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("is refused outside demo mode, cross-origin, or with bad input", async () => {
    const f = mockFetch(() => textResponse(JSON.stringify(GOOD)));
    expect((await handleAnalyseRequest(await request(), deps(f, { demoMode: false }))).status).toBe(403);
    expect((await handleAnalyseRequest(await request({ origin: "https://evil.example" }), deps(f))).status).toBe(403);
    expect((await handleAnalyseRequest(await request({ origin: null }), deps(f))).status).toBe(403);
    expect((await handleAnalyseRequest(await request({ contentType: "text/plain" }), deps(f))).status).toBe(400);
    expect((await handleAnalyseRequest(await request({ body: { client_id: 5 } }), deps(f))).status).toBe(400);
    expect((await handleAnalyseRequest(await request({ body: { client_id: DEMO_CLIENT_IDS.brightside } }), deps(f))).status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });

  it("reports missing configuration without calling anything", async () => {
    const f = mockFetch(() => textResponse(JSON.stringify(GOOD)));
    const res = await handleAnalyseRequest(await request(), deps(f, { env: { NRR_DEMO_ACCESS_PASSWORD: SECRET } }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, code: "not_configured" });
    expect(f).not.toHaveBeenCalled();
  });

  it("sends the aggregate body server-side and returns the validated analysis", async () => {
    const f = mockFetch(() => textResponse(JSON.stringify(JSON.stringify(GOOD))));
    const res = await handleAnalyseRequest(await request({ body: { client_id: DEMO_CLIENT_IDS.abc, approved_offer: "10% off" } }), deps(f));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = await res.json();
    expect(data).toMatchObject({ ok: true, analysis: { call_to_action: GOOD.call_to_action }, meta: { test_mode: true, segments_sent: 4, contacts_summarised: 100, verified_eligible_contacts: 0 } });
    const sent = JSON.parse(String(f.mock.calls[0][1]?.body));
    expect(sent.test_mode).toBe(true);
    expect(sent.approved_offer).toBe("10% off");
    expect(JSON.stringify(sent)).not.toContain("@");
    expect(JSON.stringify(data)).not.toContain(HOOK);
  });

  it.each([
    [400, 502, "rejected"], [429, 503, "rate_limited"], [500, 502, "unavailable"],
  ])("maps Make.com HTTP %i to a %i '%s' error without internal details", async (upstream, status, code) => {
    const f = mockFetch(() => textResponse("internal stack trace hook.eu1.make.com", { status: upstream }));
    const res = await handleAnalyseRequest(await request(), deps(f));
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, code, retryable: true });
    expect(text).not.toMatch(/stack|make\.com|hook/i);
  });

  it("returns friendly errors for invalid JSON, missing fields and timeouts", async () => {
    expect(await (await handleAnalyseRequest(await request(), deps(mockFetch(() => textResponse("not json"))))).json()).toMatchObject({ code: "invalid_response" });
    expect(await (await handleAnalyseRequest(await request(), deps(mockFetch(() => textResponse("{}"))))).json()).toMatchObject({ code: "incomplete_response" });
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
    const res = await handleAnalyseRequest(await request(), deps(hang as unknown as typeof fetch, { timeoutMs: 30 }));
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ code: "timeout" });
  });

  it("prevents duplicate concurrent requests from the same session", async () => {
    let finish!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { finish = r; }));
    const d = deps(f as unknown as typeof fetch);
    const token = await createDemoSessionToken(SECRET);
    const first = handleAnalyseRequest(await request({ cookie: token }), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    const second = await handleAnalyseRequest(await request({ cookie: token }), d);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: "in_progress" });
    finish(textResponse(JSON.stringify(GOOD)));
    expect((await first).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    // After the first finishes, the same session may analyse again.
    const again = handleAnalyseRequest(await request({ cookie: token }), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    finish(textResponse(JSON.stringify(GOOD)));
    expect((await again).status).toBe(200);
  });

  it("rate-limits repeated analyses", async () => {
    const f = mockFetch(() => textResponse(JSON.stringify(GOOD)));
    const d = deps(f, { guard: createAnalysisGuard({ perSession: 2 }) });
    const token = await createDemoSessionToken(SECRET);
    expect((await handleAnalyseRequest(await request({ cookie: token }), d)).status).toBe(200);
    expect((await handleAnalyseRequest(await request({ cookie: token }), d)).status).toBe(200);
    const limited = await handleAnalyseRequest(await request({ cookie: token }), d);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
