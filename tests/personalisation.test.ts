// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { BREVO_FIRSTNAME_TOKEN, previewPersonalisation, withoutApprovedTokens } from "@/lib/campaigns/personalisation";
import { reviewFlags } from "@/lib/campaigns/review-checks";
import { parseNrr02Response } from "@/lib/integrations/nrr02-response";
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
      expect(flags.map((f) => f.message), other).toContain("Contains a placeholder that needs replacing.");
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
