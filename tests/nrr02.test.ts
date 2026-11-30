// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getDemoContacts } from "@/lib/demo/customer-database";
import { buildNrr02DemoBody, matchSegment, NRR02_INPUT_FIELDS } from "@/lib/demo/nrr02-payload";
import { buildNrr01DemoPayload, toNrr01WebhookBody } from "@/lib/demo/nrr01-payload";
import { parseNrr02Response, splitWarnings } from "@/lib/integrations/nrr02-response";
import { missingFieldsFrom400 } from "@/lib/integrations/make-webhook";
import { signAnalysis, verifyAnalysis } from "@/lib/integrations/analysis-token";
import { canonicalAnalysis, type Nrr01Analysis } from "@/lib/integrations/nrr01-response";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { handleCampaignRequest } from "@/lib/integrations/nrr02-handler";
import { handleAnalyseRequest } from "@/lib/integrations/nrr01-handler";
import { reviewFlags } from "@/lib/campaigns/review-checks";
import { createDemoSessionToken, verifyDemoSessionToken } from "@/lib/auth/demo-session";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";

const SECRET = "test-secret-not-real";
const ENV = { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR01_WEBHOOK_URL: "https://hook.eu1.make.com/nrr01-test", MAKE_NRR02_WEBHOOK_URL: "https://hook.eu1.make.com/nrr02-test" };
const contacts = getDemoContacts();

const ANALYSIS: Nrr01Analysis = {
  recommended_segment: "boiler_service",
  reasoning: "17 customers are 24+ months since their last service.",
  campaign_strategy: "Friendly reminder; no discounts.",
  subject_lines: ["Time for your boiler service"],
  email_draft: "Hello…",
  follow_up_draft: null,
  call_to_action: "Reply to book",
  warnings: ["Eligibility not verified."],
};
const CAMPAIGN = {
  campaign_name: "Winter boiler service reminder",
  target_segment: "Past boiler service customers",
  subject_lines: ["Is your boiler ready for winter?", "A quick reminder about your boiler service", "Keeping your home warm this winter"],
  email_body: "Hello [[NRR_FIRSTNAME]],\n\nIt has been a while since we last serviced your boiler…\n\nKind regards,\nABC Plumbing & Heating",
  follow_up_email: "Hello [[NRR_FIRSTNAME]],\n\nJust a gentle reminder…",
  call_to_action: "Reply to this email to arrange a convenient time",
  warnings: ["Marketing eligibility is unverified.", "Check consent before any contact."],
};
const res = (body: string, status = 200) => new Response(body, { status });

// --- Hand-off token ---------------------------------------------------------
describe("NRR 01 → NRR 02 hand-off token", () => {
  it("verifies only the same session and unchanged analysis", async () => {
    const content = canonicalAnalysis(ANALYSIS);
    const t = await signAnalysis(SECRET, "sid-1", content);
    expect(await verifyAnalysis(t, SECRET, "sid-1", content)).toEqual({ valid: true });
    expect(await verifyAnalysis(t, SECRET, "sid-2", content)).toMatchObject({ valid: false, reason: "other_session" });
    expect(await verifyAnalysis(t, SECRET, "sid-1", canonicalAnalysis({ ...ANALYSIS, reasoning: "tampered" }))).toMatchObject({ valid: false, reason: "changed" });
    expect(await verifyAnalysis(t, "other-secret", "sid-1", content)).toMatchObject({ valid: false, reason: "invalid" });
    expect(await verifyAnalysis(t, SECRET, "sid-1", content, Date.now() + 3 * 3600_000)).toMatchObject({ valid: false, reason: "expired" });
    for (const bad of [undefined, "", "a.b.c", "x".repeat(2000)]) expect((await verifyAnalysis(bad, SECRET, "sid-1", content)).valid).toBe(false);
  });

  it("NRR 01 returns a token NRR 02 accepts", async () => {
    const token = await createDemoSessionToken(SECRET);
    const sid = ((await verifyDemoSessionToken(token, SECRET)) as { sessionId: string }).sessionId;
    const r1 = await handleAnalyseRequest(req("/api/nrr01/analyse", { client_id: DEMO_CLIENT_IDS.abc }, token), {
      env: ENV, demoMode: true, guard: createAnalysisGuard(), fetchImpl: vi.fn(async () => res(JSON.stringify(ANALYSIS))),
    });
    const d1 = await r1.json();
    expect(d1.ok).toBe(true);
    expect(await verifyAnalysis(d1.analysis_token, SECRET, sid, canonicalAnalysis(d1.analysis))).toEqual({ valid: true });
    const f2 = vi.fn(async () => res(JSON.stringify(CAMPAIGN)));
    const r2 = await handleCampaignRequest(req("/api/nrr02/campaign", { client_id: DEMO_CLIENT_IDS.abc, analysis: d1.analysis, analysis_token: d1.analysis_token }, token), deps(f2));
    expect(r2.status).toBe(200);
    expect(f2).toHaveBeenCalledTimes(1);
  });
});

// --- Input adapter ----------------------------------------------------------
describe("NRR 02 input adapter (contract from the live scenario's 400 response)", () => {
  const body = buildNrr02DemoBody(ANALYSIS);
  const json = JSON.stringify(body);

  it("sends exactly the 8 fields the scenario requires, nothing else", () => {
    expect(Object.keys(body).sort()).toEqual([...NRR02_INPUT_FIELDS].sort());
    expect(Object.keys(body).sort()).toEqual(
      ["brand_tone", "business_description", "business_name", "campaign_goal", "campaign_strategy", "services", "target_segment", "test_mode"],
    );
  });

  it("maps the NRR 01 recommendation to target_segment", () => {
    expect(matchSegment("boiler_service")).toBe("boiler_service");
    expect(matchSegment("Past boiler service customers (boiler_service)")).toBe("boiler_service");
    expect(matchSegment("Past bathroom repair customers")).toBe("bathroom_repair");
    expect(matchSegment("Heating installation customers")).toBe("heating_installation");
    expect(matchSegment("Something unrelated")).toBeNull();
    expect(body.target_segment).toBe("Past boiler service customers");
    expect(buildNrr02DemoBody({ ...ANALYSIS, recommended_segment: "Lapsed homeowners" }).target_segment).toBe("Lapsed homeowners");
  });

  it("includes the business context, NRR 01 strategy and the approved brand tone", () => {
    expect(body).toEqual({
      business_name: "ABC Plumbing & Heating",
      business_description: expect.stringContaining("Family-run plumbing and heating firm"),
      services: expect.arrayContaining(["Annual boiler servicing"]),
      target_segment: "Past boiler service customers",
      campaign_goal: "Reactivate past customers who are due or overdue a boiler service or heating check",
      campaign_strategy: ANALYSIS.campaign_strategy,
      brand_tone:
        "Friendly, professional and reassuring. Use clear, natural British English with a helpful, trustworthy local-business feel. Avoid jargon, pushy sales language, exaggerated claims and unapproved offers.",
      test_mode: true,
    });
    expect(Array.isArray(body.services)).toBe(true);
    expect(body.test_mode).toBe(true);
  });

  it("contains no personal data or customer counts", () => {
    expect(json).not.toContain("@");
    expect(json).not.toMatch(/abc-demo-\d/);
    for (const c of contacts) {
      expect(json).not.toContain(`${c.firstName} ${c.lastName}`);
      expect(json).not.toContain(c.lastServiceDate);
    }
    for (const k of ["first_name", "last_name", "email", "phone", "contact_id", "customer_count"]) expect(json).not.toContain(`"${k}"`);
  });

  it("does not change the NRR 01 request (no brand_tone there)", () => {
    const nrr01 = toNrr01WebhookBody(buildNrr01DemoPayload(contacts));
    expect(Object.keys(nrr01).sort()).toEqual(
      ["approved_offer", "business_description", "business_name", "campaign_goal", "customer_segments", "services", "target_customer", "test_mode"],
    );
  });
});

// --- Output adapter -----------------------------------------------------------
describe("NRR 02 output adapter", () => {
  it("accepts the expected JSON, JSON text and fenced JSON, and reports fields used", () => {
    for (const raw of [JSON.stringify(CAMPAIGN), JSON.stringify(JSON.stringify(CAMPAIGN)), "```json\n" + JSON.stringify(CAMPAIGN) + "\n```"]) {
      const r = parseNrr02Response(raw);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.campaign.campaign_name).toBe(CAMPAIGN.campaign_name);
        expect(r.campaign.subject_lines).toHaveLength(3);
        expect(r.fields_used.email_body).toBe("email_body");
        expect(r.response_fields).toContain("campaign_name");
      }
    }
  });
  it("maps documented alternative field names explicitly", () => {
    const r = parseNrr02Response(JSON.stringify({ name: "X", subjects: ["A"], main_email: "Hello [[NRR_FIRSTNAME]], body", cta: "Reply", considerations: "One. Two." }));
    expect(r).toMatchObject({ ok: true, fields_used: { campaign_name: "name", subject_lines: "subjects", email_body: "main_email", call_to_action: "cta", warnings: "considerations" } });
  });
  it("keeps optional fields empty rather than inventing them", () => {
    const r = parseNrr02Response(JSON.stringify({ campaign_name: "X", subject_lines: ["A"], email_body: "Hello [[NRR_FIRSTNAME]], B", call_to_action: "C" }));
    expect(r).toMatchObject({ ok: true, campaign: { target_segment: null, follow_up_email: null, warnings: [] } });
  });
  it("rejects malformed JSON and reports missing required fields", () => {
    expect(parseNrr02Response("Here is your campaign! Subject: hello")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseNrr02Response("Accepted")).toMatchObject({ ok: false, code: "no_ai_response" });
    expect(parseNrr02Response(JSON.stringify({ campaign_name: "X", subject_lines: [] }))).toMatchObject({
      ok: false, code: "missing_fields", missing: ["subject_lines", "email_body", "call_to_action"],
    });
  });
  it("splits a long warnings paragraph into readable items", () => {
    expect(splitWarnings(["Missing data: x is 0. Compliance considerations: check consent. Operational risks: capacity."])).toHaveLength(3);
    expect(splitWarnings(["Just one warning."])).toEqual(["Just one warning."]);
  });
  it("extracts field names from a Make.com 400 response", () => {
    expect(missingFieldsFrom400(JSON.stringify({ missing_fields: ["campaign_goal", "bad name!"] }))).toEqual(["campaign_goal"]);
    expect(missingFieldsFrom400("Missing required field: business_tone")).toEqual(["business_tone"]);
    expect(missingFieldsFrom400("Bad request")).toEqual([]);
  });
});

// --- Review checks ------------------------------------------------------------
describe("copy review checks", () => {
  const clean = { subject: "A quick reminder", emailBody: "Hello,\n\nIt's been a while.\n\nKind regards", followUpEmail: "", callToAction: "Reply to arrange a time" };
  it("passes clean copy", () => expect(reviewFlags(clean, { approvedOffer: null, ctaUrl: null })).toEqual([]));
  it("flags internal notes, unapproved offers, invented links and phone numbers", () => {
    const flags = reviewFlags({
      ...clean,
      emailBody: "There is no approved offer associated with this message. Get 10% off! Book at www.abc-book.example or call 01632 960214. Guaranteed.",
    }, { approvedOffer: null, ctaUrl: null }).map((f) => f.message);
    expect(flags.join(" ")).toMatch(/internal note/);
    expect(flags.join(" ")).toMatch(/discount or offer/);
    expect(flags.join(" ")).toMatch(/web link/);
    expect(flags.join(" ")).toMatch(/telephone/);
    expect(flags.join(" ")).toMatch(/guarantee/);
  });
  it("allows an approved offer and the supplied link, but not other sites", () => {
    const f = reviewFlags({ ...clean, emailBody: "10% off this month. Book at https://abc.example/book or https://other.example" }, { approvedOffer: "10% off", ctaUrl: "https://abc.example/book" });
    expect(f.map((x) => x.message)).toEqual(["Contains a link to a different website from the one supplied."]);
  });
});

// --- Endpoint -----------------------------------------------------------------
function req(path: string, body: unknown, cookie: string | null, origin: string | null = "https://dash.test") {
  const headers: Record<string, string> = { host: "dash.test", "content-type": "application/json" };
  if (cookie) headers.cookie = `nrr_demo_session=${cookie}`;
  if (origin) headers.origin = origin;
  return new Request(`https://dash.test${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}
const deps = (fetchImpl: unknown, extra: object = {}) => ({ fetchImpl: fetchImpl as typeof fetch, env: ENV, demoMode: true, guard: createAnalysisGuard(), ...extra });
async function setup() {
  const cookie = await createDemoSessionToken(SECRET);
  const sid = ((await verifyDemoSessionToken(cookie, SECRET)) as { sessionId: string }).sessionId;
  const analysis_token = await signAnalysis(SECRET, sid, canonicalAnalysis(ANALYSIS));
  const body = { client_id: DEMO_CLIENT_IDS.abc, analysis: ANALYSIS, analysis_token };
  return { cookie, body };
}

describe("POST /api/nrr02/campaign", () => {
  it("requires a valid session, same origin and demo mode, without calling Make.com", async () => {
    const { cookie, body } = await setup();
    const f = vi.fn(async () => res(JSON.stringify(CAMPAIGN)));
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", body, null), deps(f))).status).toBe(401);
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", body, "forged.token"), deps(f))).status).toBe(401);
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie, "https://evil.example"), deps(f))).status).toBe(403);
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(f, { demoMode: false }))).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it("selects only the fictional ABC client and requires a valid analysis hand-off", async () => {
    const { cookie, body } = await setup();
    const f = vi.fn(async () => res(JSON.stringify(CAMPAIGN)));
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", { ...body, client_id: DEMO_CLIENT_IDS.brightside }, cookie), deps(f))).status).toBe(404);
    const tampered = await handleCampaignRequest(req("/api/nrr02/campaign", { ...body, analysis: { ...ANALYSIS, reasoning: "Invented by the browser" } }, cookie), deps(f));
    expect(tampered.status).toBe(409);
    expect(await tampered.json()).toMatchObject({ code: "analysis_invalid" });
    const otherSession = await createDemoSessionToken(SECRET);
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", body, otherSession), deps(f))).status).toBe(409);
    expect((await handleCampaignRequest(req("/api/nrr02/campaign", { ...body, analysis: "x" }, cookie), deps(f))).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("reports missing configuration", async () => {
    const { cookie, body } = await setup();
    const r = await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(vi.fn(), { env: { NRR_DEMO_ACCESS_PASSWORD: SECRET } }));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "not_configured" });
  });

  it("sends only the 8 contract fields to NRR 02 and returns the validated campaign", async () => {
    const { cookie, body } = await setup();
    const f = vi.fn(async () => res(JSON.stringify(JSON.stringify(CAMPAIGN))));
    // Extra fields from the browser are ignored, never forwarded.
    const r = await handleCampaignRequest(req("/api/nrr02/campaign", { ...body, approved_offer: "50% off", cta_url: "https://abc.example/book", extra: "x" }, cookie), deps(f));
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data).toMatchObject({
      ok: true,
      campaign: { campaign_name: CAMPAIGN.campaign_name, subject_lines: CAMPAIGN.subject_lines },
      context: { client_name: "ABC Plumbing & Heating", recommended_segment: "Past boiler service customers" },
      meta: { test_mode: true },
    });
    const [calledUrl, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(calledUrl)).toBe(ENV.MAKE_NRR02_WEBHOOK_URL);
    const sent = JSON.parse(String(init.body));
    expect(Object.keys(sent).sort()).toEqual([...NRR02_INPUT_FIELDS].sort());
    expect(sent.test_mode).toBe(true);
    expect(sent.target_segment).toBe("Past boiler service customers");
    expect(sent.brand_tone).toMatch(/^Friendly, professional and reassuring/);
    expect(JSON.stringify(sent)).not.toMatch(/50% off|abc\.example|@/);
    expect(JSON.stringify(data)).not.toContain("hook.eu1.make.com");
  });

  it("reports the exact fields a Make.com 400 lists, without retrying", async () => {
    const { cookie, body } = await setup();
    const f = vi.fn(async () => res(JSON.stringify({ error: "Validation failed", missing_fields: ["business_tone", "sender_name"] }), 400));
    const r = await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(f));
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ code: "rejected", retryable: false, missing_fields: ["business_tone", "sender_name"] });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it.each([[429, 503, "rate_limited"], [500, 502, "unavailable"]])("maps HTTP %i → %i %s", async (up, status, code) => {
    const { cookie, body } = await setup();
    const r = await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(vi.fn(async () => res("internal detail", up))));
    expect(r.status).toBe(status);
    const text = await r.text();
    expect(JSON.parse(text)).toMatchObject({ code });
    expect(text).not.toContain("internal detail");
  });

  it("rejects malformed and incomplete AI output, and times out", async () => {
    const { cookie, body } = await setup();
    expect(await (await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(vi.fn(async () => res("Sure! Here's a campaign…"))))).json()).toMatchObject({ code: "invalid_response" });
    const inc = await (await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(vi.fn(async () => res(JSON.stringify({ campaign_name: "X" })))))).json();
    expect(inc).toMatchObject({ code: "incomplete_response", missing_fields: ["subject_lines", "email_body", "call_to_action"] });
    const hang = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
    const t = await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), deps(hang, { timeoutMs: 30 }));
    expect(t.status).toBe(504);
  });

  it("prevents duplicate concurrent requests and rate-limits", async () => {
    const { cookie, body } = await setup();
    let finish!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { finish = r; }));
    const d = deps(f, { guard: createAnalysisGuard({ perSession: 2 }) });
    const first = handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    const dup = await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), d);
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ code: "in_progress" });
    finish(res(JSON.stringify(CAMPAIGN)));
    expect((await first).status).toBe(200);
    const second = handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), d);
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    finish(res(JSON.stringify(CAMPAIGN)));
    expect((await second).status).toBe(200);
    const limited = await handleCampaignRequest(req("/api/nrr02/campaign", body, cookie), d);
    expect(limited.status).toBe(429);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
