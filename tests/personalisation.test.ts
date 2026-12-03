// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { BREVO_FIRSTNAME_TOKEN, previewPersonalisation, withoutApprovedTokens } from "@/lib/campaigns/personalisation";
import { reviewFlags } from "@/lib/campaigns/review-checks";
import { parseNrr02Response } from "@/lib/integrations/nrr02-response";
import { handleCampaignRequest } from "@/lib/integrations/nrr02-handler";
import { signAnalysis } from "@/lib/integrations/analysis-token";
import { canonicalAnalysis } from "@/lib/integrations/nrr01-response";
import { verifyDemoSessionToken } from "@/lib/auth/demo-session";
import { buildNrr03DemoBody } from "@/lib/demo/nrr03-payload";
import { handlePrepareRequest } from "@/lib/integrations/nrr03-handler";
import { createAnalysisGuard } from "@/lib/integrations/analysis-guard";
import { createDemoSessionToken } from "@/lib/auth/demo-session";
import { getDemoContacts } from "@/lib/demo/customer-database";
import { DEMO_CLIENT_IDS } from "@/lib/demo/seed";

const T = '{{ contact.FIRSTNAME|default:"there" }}';
const EMAIL = `Hello ${T},\n\nIt has been a while since we last serviced your boiler.\n\nKind regards,\nABC Plumbing & Heating`;
const FOLLOW = `Hello ${T},\n\nJust a gentle reminder about your boiler service.`;

describe("Brevo first-name placeholder", () => {
  it("is exactly Brevo's official token", () => expect(BREVO_FIRSTNAME_TOKEN).toBe(T));

  it("previews for a fictional Sarah and for a contact with no first name, without changing the original", () => {
    expect(previewPersonalisation(EMAIL, "Sarah").split("\n")[0]).toBe("Hello Sarah,");
    expect(previewPersonalisation(EMAIL, null).split("\n")[0]).toBe("Hello there,");
    expect(previewPersonalisation(EMAIL, "  ").split("\n")[0]).toBe("Hello there,");
    expect(previewPersonalisation(`${T} and ${T}`, "Sarah")).toBe("Sarah and Sarah");
    expect(EMAIL.startsWith(`Hello ${T},`)).toBe(true);
  });

  it("is not flagged, but other placeholders still are", () => {
    const clean = { subject: "A quick reminder", emailBody: EMAIL, followUpEmail: FOLLOW, callToAction: "Reply to arrange a time" };
    expect(reviewFlags(clean, { approvedOffer: null, ctaUrl: null })).toEqual([]);
    expect(withoutApprovedTokens(EMAIL)).not.toContain("{{");
    for (const other of [
      "{{ contact.LASTNAME }}",
      "{{ first_name }}",
      '{{ contact.FIRSTNAME|default:"friend" }}',
      "{{contact.FIRSTNAME|default:\"there\"}}",
      "[Customer name]",
      `${T} {{ unknown }}`,
    ]) {
      const flags = reviewFlags({ ...clean, emailBody: `Hello ${other},` }, { approvedOffer: null, ctaUrl: null });
      expect(flags.some((f) => /(unresolved|unsupported first-name) placeholder/.test(f.message)), other).toBe(true);
    }
  });

  it("is preserved exactly when an NRR 02 response is parsed (JSON and JSON text)", () => {
    const campaign = { campaign_name: "Winter reminder", subject_lines: ["A"], email_body: EMAIL, follow_up_email: FOLLOW, call_to_action: "Reply" };
    for (const raw of [JSON.stringify(campaign), JSON.stringify(JSON.stringify(campaign))]) {
      const r = parseNrr02Response(raw);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.campaign.email_body).toBe(EMAIL);
        expect(r.campaign.follow_up_email).toBe(FOLLOW);
      }
    }
  });

  it("reaches NRR 03 unchanged, with no personal customer data", async () => {
    const draft = { campaign_name: "Winter reminder", subject_line: "A quick reminder", email_body: EMAIL, follow_up_email: FOLLOW, call_to_action: "Reply to arrange a time", target_segment: "Past boiler service customers" };
    expect(buildNrr03DemoBody(draft)).toMatchObject({ email_body: EMAIL, follow_up_email: FOLLOW, human_approved: false, test_mode: true });

    const SECRET = "test-secret-not-real";
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "campaign_preparation_blocked", message: "human approval and verified marketing eligibility missing" }), { status: 400 }));
    const cookie = await createDemoSessionToken(SECRET);
    const req = new Request("https://dash.test/api/nrr03/prepare", {
      method: "POST",
      headers: { host: "dash.test", origin: "https://dash.test", "content-type": "application/json", cookie: `nrr_demo_session=${cookie}` },
      body: JSON.stringify({ client_id: DEMO_CLIENT_IDS.abc, draft }),
    });
    const res = await handlePrepareRequest(req, { fetchImpl: f as unknown as typeof fetch, env: { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR03_WEBHOOK_URL: "https://hook.eu1.make.com/x" }, demoMode: true, guard: createAnalysisGuard() });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "blocked" });
    const sent = JSON.parse(String((f.mock.calls[0] as unknown as [URL, RequestInit])[1].body));
    expect(sent.email_body).toBe(EMAIL);
    expect(sent.follow_up_email).toBe(FOLLOW);
    const json = JSON.stringify(sent);
    expect(json).not.toContain("@");
    expect(json).not.toContain("Sarah");
    for (const c of getDemoContacts()) expect(json).not.toContain(`${c.firstName} ${c.lastName}`);
  });
});

describe("NRR 02 [[NRR_FIRSTNAME]] marker", () => {
  const M = "[[NRR_FIRSTNAME]]";
  const camp = (over: Record<string, unknown> = {}) => JSON.stringify({
    campaign_name: "Winter reminder", subject_lines: ["Is your boiler ready for winter?"],
    email_body: `Hello ${M},\n\nIt has been a while.\n\nKind regards,\nABC Plumbing & Heating`,
    follow_up_email: `Hello ${M},\n\nJust a gentle reminder.`, call_to_action: "Reply to arrange a time", warnings: [], ...over,
  });

  it("converts the marker to the exact Brevo placeholder in both emails (JSON and JSON text)", () => {
    for (const raw of [camp(), JSON.stringify(camp())]) {
      const r = parseNrr02Response(raw);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.campaign.email_body.startsWith(`Hello ${T},`)).toBe(true);
        expect(r.campaign.follow_up_email!.startsWith(`Hello ${T},`)).toBe(true);
        expect(JSON.stringify(r.campaign)).not.toContain(M);
      }
    }
    const twice = parseNrr02Response(camp({ email_body: `Hello ${M}, thanks ${M}.` }));
    expect(twice.ok && twice.campaign.email_body).toBe(`Hello ${T}, thanks ${T}.`);
  });

  it("allows a missing follow-up, and accepts the exact Brevo token if already present", () => {
    const r = parseNrr02Response(camp({ follow_up_email: null }));
    expect(r.ok && r.campaign.follow_up_email).toBeNull();
    expect(parseNrr02Response(camp({ email_body: `Hello ${T}, hi` })).ok).toBe(true);
  });

  it("rejects a missing marker instead of creating an unpersonalised campaign", () => {
    expect(parseNrr02Response(camp({ email_body: "Hello,\n\nIt has been a while." }))).toMatchObject({
      ok: false, code: "invalid_personalisation", missing: ["email_body: [[NRR_FIRSTNAME]] marker missing"],
    });
    expect(parseNrr02Response(camp({ follow_up_email: "Hello again," }))).toMatchObject({
      ok: false, code: "invalid_personalisation", missing: ["follow_up_email: [[NRR_FIRSTNAME]] marker missing"],
    });
  });

  it("rejects unknown placeholders and marker variants, and the marker outside the emails", () => {
    for (const bad of ["[[NRR_LASTNAME]]", "[[ NRR_FIRSTNAME ]]", "[[nrr_firstname]]", "{{ contact.LASTNAME }}", '{{ contact.FIRSTNAME|default:"friend" }}']) {
      const r = parseNrr02Response(camp({ email_body: `Hello ${M}, ${bad}` }));
      expect(r, bad).toMatchObject({ ok: false, code: "invalid_personalisation" });
      expect(!r.ok && r.missing!.join(" "), bad).toContain("unknown placeholder");
    }
    expect(parseNrr02Response(camp({ subject_lines: [`${M}, is your boiler ready?`] }))).toMatchObject({ ok: false, code: "invalid_personalisation" });
    expect(parseNrr02Response(camp({ call_to_action: `Reply ${M}` }))).toMatchObject({ ok: false, code: "invalid_personalisation" });
  });

  it("the endpoint returns a clear validation error (no draft) when the marker is missing", async () => {
    const SECRET = "test-secret-not-real";
    const cookie = await createDemoSessionToken(SECRET);
    const sid = ((await verifyDemoSessionToken(cookie, SECRET)) as { sessionId: string }).sessionId;
    const analysis = { recommended_segment: "boiler_service", reasoning: "r", campaign_strategy: "s", subject_lines: ["x"], email_draft: "e", follow_up_draft: null, call_to_action: "c", warnings: [] };
    const token = await signAnalysis(SECRET, sid, canonicalAnalysis(analysis));
    const call = (body: string) => handleCampaignRequest(new Request("https://dash.test/api/nrr02/campaign", {
      method: "POST",
      headers: { host: "dash.test", origin: "https://dash.test", "content-type": "application/json", cookie: `nrr_demo_session=${cookie}` },
      body: JSON.stringify({ client_id: DEMO_CLIENT_IDS.abc, analysis, analysis_token: token }),
    }), { fetchImpl: vi.fn(async () => new Response(body)) as unknown as typeof fetch, env: { NRR_DEMO_ACCESS_PASSWORD: SECRET, MAKE_NRR02_WEBHOOK_URL: "https://hook.eu1.make.com/x" }, demoMode: true, guard: createAnalysisGuard() });

    const bad = await call(camp({ email_body: "Hello,\n\nNo marker here." }));
    expect(bad.status).toBe(502);
    const err = await bad.json();
    expect(err).toMatchObject({ ok: false, code: "invalid_personalisation", missing_fields: ["email_body: [[NRR_FIRSTNAME]] marker missing"] });
    expect(err.message).toContain("[[NRR_FIRSTNAME]]");

    const good = await (await call(camp())).json();
    expect(good.ok).toBe(true);
    expect(good.campaign.email_body.startsWith(`Hello ${T},`)).toBe(true);
    expect(good.campaign.follow_up_email.startsWith(`Hello ${T},`)).toBe(true);
    expect(JSON.stringify(good)).not.toContain(M);
  });
});
