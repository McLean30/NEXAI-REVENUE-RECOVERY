import { describe, expect, it, vi } from "vitest";
import { PRODUCTION_SUPABASE_REF, stagingDatabaseProblem } from "@/lib/environment";
import { getMakeWebhookUrl } from "@/lib/integrations/make-webhook";
import { makeApiConfig } from "@/lib/integrations/make-api";
import { brevoApiKey, getMarketingOptOut, listTransactionalBlocked, sendCampaignNow } from "@/lib/brevo/api";
import { sendTransactional } from "@/lib/live/brevo-transactional";
import { getVapidConfig } from "@/lib/push/config";
import { providerFor } from "@/lib/sms/provider";
import { readSmsConfig } from "@/lib/sms/config";

const REF = "abcdefghijklmnopqrst";
const STAGING = { NRR_ENVIRONMENT: "staging", NRR_STAGING_SUPABASE_REF: REF, NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co` };
const LIVE_SECRETS = {
  BREVO_API_KEY: "fictional-brevo-key-0123456789abcdef",
  MAKE_API_ZONE: "eu2.make.com", MAKE_API_TOKEN: "fictional-make-api-token-0123456789",
  MAKE_NRR03_WEBHOOK_URL: "https://hook.eu2.make.com/live-nrr03-fictional",
  NRR_MAKE_SMS_SEND_WEBHOOK_URL: "https://hook.eu2.make.com/live-nrr07-fictional",
  NRR_SMS_ENABLED: "true", NRR_SMS_MAKE_ENABLED: "true", NRR_SMS_SEND_ENABLED: "true",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "B".repeat(87), VAPID_PRIVATE_KEY: "p".repeat(43), VAPID_SUBJECT: "mailto:ops@example.test",
};

describe("staging can't reach Production's database", () => {
  it("accepts only the declared staging project", () => {
    expect(stagingDatabaseProblem(STAGING)).toBeNull();
    expect(stagingDatabaseProblem({ ...STAGING, NEXT_PUBLIC_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co` })).toMatch(/Production project/);
    expect(stagingDatabaseProblem({ ...STAGING, NRR_STAGING_SUPABASE_REF: PRODUCTION_SUPABASE_REF, NEXT_PUBLIC_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co` })).toMatch(/Production/);
    expect(stagingDatabaseProblem({ ...STAGING, NRR_STAGING_SUPABASE_REF: "" })).toMatch(/isn.t set/);
    expect(stagingDatabaseProblem({ ...STAGING, NEXT_PUBLIC_SUPABASE_URL: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co" })).toMatch(/isn't the declared staging project/);
  });
  it("the public names (enforced in the browser bundle too) work the same way", () => {
    const pub = { NEXT_PUBLIC_NRR_ENVIRONMENT: "staging", NEXT_PUBLIC_NRR_STAGING_SUPABASE_REF: REF };
    expect(stagingDatabaseProblem(pub, `https://${REF}.supabase.co`)).toBeNull();
    expect(stagingDatabaseProblem(pub, `https://${PRODUCTION_SUPABASE_REF}.supabase.co`)).toMatch(/Production project/);
    expect(getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", { ...LIVE_SECRETS, ...pub })).toBeNull();
  });
  it("does nothing outside staging (Production unchanged)", () => {
    expect(stagingDatabaseProblem({ NEXT_PUBLIC_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_REF}.supabase.co` })).toBeNull();
    expect(getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", LIVE_SECRETS)?.href).toBe(LIVE_SECRETS.MAKE_NRR03_WEBHOOK_URL);
    expect(makeApiConfig(LIVE_SECRETS)).not.toBeNull();
    expect(brevoApiKey(LIVE_SECRETS)).not.toBeNull();
  });
});

describe("staging keeps every outbound integration off", () => {
  const env = { ...LIVE_SECRETS, ...STAGING };
  it("Make webhooks: off, except exact allow-listed test scenarios", () => {
    expect(getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", env)).toBeNull();
    expect(getMakeWebhookUrl("NRR_MAKE_SMS_SEND_WEBHOOK_URL", env)).toBeNull();
    const test = { ...env, MAKE_NRR03_WEBHOOK_URL: "https://hook.eu2.make.com/test-nrr03", NRR_STAGING_OUTBOUND_ALLOWLIST: "https://hook.eu2.make.com/test-nrr03" };
    expect(getMakeWebhookUrl("MAKE_NRR03_WEBHOOK_URL", test)?.href).toBe("https://hook.eu2.make.com/test-nrr03");
    expect(getMakeWebhookUrl("NRR_MAKE_SMS_SEND_WEBHOOK_URL", test)).toBeNull();
  });
  it("SMS always simulates", () => {
    expect(providerFor(readSmsConfig(env), env).name).toBe("simulation");
  });
  it("Make API, web push and bulk Brevo sends: never", async () => {
    expect(makeApiConfig(env)).toBeNull();
    expect(getVapidConfig(env).ok).toBe(false);
    const f = vi.fn();
    const r = await sendCampaignNow("12", { env: { ...env, NRR_STAGING_EMAIL_ALLOWLIST: "qa@nexai.test" }, fetchImpl: f as unknown as typeof fetch });
    expect(r.ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("Brevo transactional: off; with an allow-list, only to those exact internal addresses", async () => {
    expect(brevoApiKey(env)).toBeNull();
    const f = vi.fn(async () => Response.json({ messageId: "<m1@brevo>" }, { status: 201 }));
    const msg = { requestId: "00000000-0000-4000-8000-000000000001", to: "customer@example.test", toName: null, senderEmail: "hello@client.test", senderName: "Client",
      replyTo: null, subject: "Hello", text: "Hi", tags: [] };
    expect(await sendTransactional(msg, { env, fetchImpl: f as unknown as typeof fetch })).toMatchObject({ outcome: "failed", errorCode: "not_configured" });
    const allow = { ...env, NRR_STAGING_EMAIL_ALLOWLIST: "qa@nexai.test" };
    expect(await sendTransactional(msg, { env: allow, fetchImpl: f as unknown as typeof fetch })).toMatchObject({ outcome: "failed", errorCode: "staging_blocked" });
    expect(f).not.toHaveBeenCalled();
    expect(await sendTransactional({ ...msg, to: "QA@nexai.test" }, { env: allow, fetchImpl: f as unknown as typeof fetch })).toMatchObject({ outcome: "accepted" });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("existing opt-outs held in Brevo", () => {
  const env = { BREVO_API_KEY: LIVE_SECRETS.BREVO_API_KEY };
  it("marketing unsubscribe flag; 404 means not a Brevo contact; errors are errors", async () => {
    const yes = vi.fn(async () => Response.json({ email: "a@example.test", emailBlacklisted: true }));
    expect(await getMarketingOptOut("A@example.test", { env, fetchImpl: yes as unknown as typeof fetch })).toMatchObject({ ok: true, data: { found: true, blacklisted: true } });
    expect(String((yes.mock.calls[0] as unknown as [string])[0])).toBe("https://api.brevo.com/v3/contacts/a%40example.test");
    const none = vi.fn(async () => Response.json({ code: "document_not_found" }, { status: 404 }));
    expect(await getMarketingOptOut("b@example.test", { env, fetchImpl: none as unknown as typeof fetch })).toMatchObject({ ok: true, data: { found: false, blacklisted: false } });
    const down = vi.fn(async () => new Response("", { status: 503 }));
    expect((await getMarketingOptOut("c@example.test", { env, fetchImpl: down as unknown as typeof fetch })).ok).toBe(false);
    const odd = vi.fn(async () => Response.json({ email: "d@example.test" }));
    expect((await getMarketingOptOut("d@example.test", { env, fetchImpl: odd as unknown as typeof fetch })).ok).toBe(false);
  });
  it("transactional blocklist: every page read, lower-cased; a failed page fails the whole check", async () => {
    const page = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ email: `Blocked${from + i}@Example.test`, reason: { code: "unsubscribedViaEmail" } }));
    const f = vi.fn(async (url: string) => {
      const offset = Number(new URL(url).searchParams.get("offset"));
      return Response.json({ count: 130, contacts: offset === 0 ? page(100, 0) : page(30, 100) });
    });
    const r = await listTransactionalBlocked({ env, fetchImpl: f as unknown as typeof fetch });
    expect(r.ok && r.data.size).toBe(130);
    expect(r.ok && r.data.has("blocked129@example.test")).toBe(true);
    expect(f).toHaveBeenCalledTimes(2);
    let n = 0;
    const flaky = vi.fn(async () => (n++ === 0 ? Response.json({ count: 200, contacts: page(100, 0) }) : new Response("", { status: 500 })));
    expect((await listTransactionalBlocked({ env, fetchImpl: flaky as unknown as typeof fetch })).ok).toBe(false);
  });
});
