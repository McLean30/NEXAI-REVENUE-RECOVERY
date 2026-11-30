// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { buildNrr04DemoBody } from "@/lib/demo/nrr04-payload";
import { parseNrr04Response } from "@/lib/integrations/nrr04-response";
import { handleReplyRequest } from "@/lib/integrations/nrr04-handler";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { createDemoSessionToken } from "@/lib/auth/demo-session";
import { normaliseCategory } from "@/lib/replies/categories";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";
import { getDemoContacts } from "@/lib/demo/customer-database";

const SECRET = "test-secret-not-real";
const HOOK = "https://hook.eu1.make.com/nrr04-test";
const ENV = { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR04_WEBHOOK_URL: HOOK, MAKE_NRR01_WEBHOOK_URL: "https://hook.eu1.make.com/n1", MAKE_NRR02_WEBHOOK_URL: "https://hook.eu1.make.com/n2", MAKE_NRR03_WEBHOOK_URL: "https://hook.eu1.make.com/n3", BREVO_API_KEY: "never-used" };
const ok = (category: string, over: Record<string, unknown> = {}) => JSON.stringify({ category, summary: `Summary for ${category}.`, recommended_action: "Contact the customer personally.", requires_human: true, stop_followups: true, warnings: [], ...over });
const res = (body: string, status = 200) => new Response(body, { status });
const INPUT = { client_id: DEMO_CLIENT_IDS.abc, campaign_name: "Winter Boiler Service Reminder", target_segment: "Past boiler service customers", reply_text: "Hi, I would be interested in booking a boiler service.", fictional_confirmed: true };

function req(body: unknown, cookie: string | null, origin: string | null = "https://dash.test") {
  const headers: Record<string, string> = { host: "dash.test", "content-type": "application/json" };
  if (cookie) headers.cookie = `nrr_demo_session=${cookie}`;
  if (origin) headers.origin = origin;
  return new Request("https://dash.test/api/nrr04/analyse-reply", { method: "POST", headers, body: JSON.stringify(body) });
}
const deps = (fetchImpl: unknown, extra: object = {}) => ({ fetchImpl: fetchImpl as typeof fetch, env: ENV, demoMode: true, guard: createAnalysisGuard(), ...extra });

describe("NRR 04 request", () => {
  it("matches the scenario contract with server-set business name and test_mode", () => {
    expect(buildNrr04DemoBody({ campaignName: "Winter Boiler Service Reminder", replyText: "Hi", targetSegment: "Past boiler service customers" })).toEqual({
      business_name: "ABC Plumbing & Heating", campaign_name: "Winter Boiler Service Reminder", reply_text: "Hi", target_segment: "Past boiler service customers", test_mode: true,
    });
    expect(buildNrr04DemoBody({ campaignName: "C", replyText: "R", targetSegment: null })).toEqual({ business_name: "ABC Plumbing & Heating", campaign_name: "C", reply_text: "R", test_mode: true });
  });
});

describe("NRR 04 response validation", () => {
  it.each(["interested", "question", "not_interested", "unsubscribe", "complaint", "other"])("accepts category %s", (c) => {
    expect(parseNrr04Response(ok(c))).toMatchObject({ ok: true, value: { analysis: { category: c, requires_human: true, stop_followups: true } } });
  });
  it("normalises category spelling and JSON text", () => {
    expect(normaliseCategory("Not Interested")).toBe("not_interested");
    expect(parseNrr04Response(JSON.stringify(ok("Interested")))).toMatchObject({ ok: true, value: { analysis: { category: "interested" } } });
    expect(parseNrr04Response(ok("complaint", { warnings: ["Escalate", "Check history"] }))).toMatchObject({ ok: true, value: { analysis: { warnings: ["Escalate", "Check history"] } } });
  });
  it("rejects malformed JSON and missing or unsupported fields", () => {
    expect(parseNrr04Response("Sure, the customer is interested!")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseNrr04Response("Accepted")).toMatchObject({ ok: false, code: "no_ai_response" });
    expect(parseNrr04Response(JSON.stringify({ category: "interested" }))).toMatchObject({ ok: false, code: "missing_fields", missing: ["summary", "recommended_action", "requires_human", "stop_followups"] });
    expect(parseNrr04Response(ok("hot_lead"))).toMatchObject({ ok: false, code: "missing_fields", missing: ["category (unsupported value)"] });
  });
  it("rejects responses whose safety flags are not both true", () => {
    expect(parseNrr04Response(ok("interested", { requires_human: false }))).toMatchObject({ ok: false, code: "unsafe_response", missing: ["requires_human must be true"] });
    expect(parseNrr04Response(ok("interested", { stop_followups: false }))).toMatchObject({ ok: false, code: "unsafe_response" });
    expect(parseNrr04Response(ok("interested", { requires_human: "true" }))).toMatchObject({ ok: false, code: "unsafe_response" });
  });
});

describe("POST /api/nrr04/analyse-reply", () => {
  it("requires session, same origin and demo mode, without calling Make.com", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn();
    expect((await handleReplyRequest(req(INPUT, null), deps(f))).status).toBe(401);
    expect((await handleReplyRequest(req(INPUT, cookie, "https://evil.example"), deps(f))).status).toBe(403);
    expect((await handleReplyRequest(req(INPUT, cookie), deps(f, { demoMode: false }))).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it("validates input: client, confirmation, required text, contact details", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn();
    const code = async (body: unknown) => (await (await handleReplyRequest(req(body, cookie), deps(f))).json()).code;
    expect(await code({ ...INPUT, client_id: DEMO_CLIENT_IDS.brightside })).toBe("unknown_client");
    expect(await code({ ...INPUT, fictional_confirmed: false })).toBe("not_confirmed");
    expect(await code({ ...INPUT, fictional_confirmed: "yes" })).toBe("not_confirmed");
    expect(await code({ ...INPUT, reply_text: "   " })).toBe("bad_request");
    expect(await code({ ...INPUT, campaign_name: "" })).toBe("bad_request");
    expect(await code({ ...INPUT, reply_text: "x".repeat(3001) })).toBe("bad_request");
    expect(await code({ ...INPUT, reply_text: "Email me at jane@realmail.com" })).toBe("contact_details");
    expect(await code({ ...INPUT, reply_text: "Call me on 07700 900123" })).toBe("contact_details");
    expect(f).not.toHaveBeenCalled();
  });

  it("reports missing configuration", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const r = await handleReplyRequest(req(INPUT, cookie), deps(vi.fn(), { env: { NRR_DEMO_ACCESS_PASSWORD: SECRET } }));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "not_configured" });
  });

  it("sends only the contract fields, ignores browser overrides, calls only NRR 04", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const f = vi.fn(async () => res(ok("interested")));
    const r = await handleReplyRequest(req({ ...INPUT, test_mode: false, business_name: "Spoofed Ltd", human_approved: true, send_reply: true }, cookie), deps(f));
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data).toMatchObject({ ok: true, analysis: { category: "interested", requires_human: true, stop_followups: true }, context: { client_name: "ABC Plumbing & Heating", campaign_name: INPUT.campaign_name } });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(HOOK);
    const sent = JSON.parse(String(init.body));
    expect(sent).toEqual({ business_name: "ABC Plumbing & Heating", campaign_name: INPUT.campaign_name, reply_text: INPUT.reply_text, target_segment: INPUT.target_segment, test_mode: true });
    const json = JSON.stringify(init);
    expect(json).not.toContain("never-used");
    for (const c of getDemoContacts().slice(0, 20)) expect(json).not.toContain(c.email);
    expect(JSON.stringify(data)).not.toContain("hook.eu1.make.com");
  });

  it.each(["unsubscribe", "complaint", "question", "not_interested"])("returns %s analyses", async (c) => {
    const cookie = await createDemoSessionToken(SECRET);
    const data = await (await handleReplyRequest(req(INPUT, cookie), deps(vi.fn(async () => res(ok(c)))))).json();
    expect(data).toMatchObject({ ok: true, analysis: { category: c } });
  });

  it("shows the scenario's 400 validation message as an invalid request", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const r = await handleReplyRequest(req(INPUT, cookie), deps(vi.fn(async () => res(JSON.stringify({ error: "invalid_request", message: "reply_text is required" }), 400))));
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ code: "rejected", detail: "invalid_request — reply_text is required" });
  });

  it.each([[429, 503, "rate_limited"], [500, 502, "unavailable"]])("maps HTTP %i → %i %s", async (up, status, code) => {
    const cookie = await createDemoSessionToken(SECRET);
    const r = await handleReplyRequest(req(INPUT, cookie), deps(vi.fn(async () => res("internal", up))));
    expect(r.status).toBe(status);
    expect(await r.json()).toMatchObject({ code });
  });

  it("refuses malformed, incomplete and unsafe AI output, and times out", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    const run = async (body: string) => (await (await handleReplyRequest(req(INPUT, cookie), deps(vi.fn(async () => res(body))))).json());
    expect(await run("not json")).toMatchObject({ ok: false, code: "invalid_response" });
    expect(await run(JSON.stringify({ category: "interested", summary: "x" }))).toMatchObject({ ok: false, code: "incomplete_response" });
    expect(await run(ok("interested", { requires_human: false }))).toMatchObject({ ok: false, code: "unsafe_response", missing_fields: ["requires_human must be true"] });
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
    expect((await handleReplyRequest(req(INPUT, cookie), deps(hang, { timeoutMs: 30 }))).status).toBe(504);
  });

  it("prevents duplicate concurrent requests and rate-limits", async () => {
    const cookie = await createDemoSessionToken(SECRET);
    let finish!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { finish = r; }));
    const d = deps(f, { guard: createAnalysisGuard({ perSession: 2 }) });
    const first = handleReplyRequest(req(INPUT, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect((await handleReplyRequest(req(INPUT, cookie), d)).status).toBe(409);
    finish(res(ok("interested")));
    expect((await first).status).toBe(200);
    const second = handleReplyRequest(req(INPUT, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    finish(res(ok("interested")));
    await second;
    expect((await handleReplyRequest(req(INPUT, cookie), d)).status).toBe(429);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
