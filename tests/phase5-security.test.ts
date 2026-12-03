// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { callMakeWebhook, getMakeApiKey, MAKE_API_KEY_HEADER } from "@/lib/integrations/make-webhook";
import { isAllowedPushEndpoint } from "@/lib/push/endpoints";
import { handleInboundReply } from "@/lib/inbound/handler";
import nextConfig from "../next.config";

/*
 * Phase 5 security regressions. Mocked fetch only: no Make.com, Brevo or
 * database call leaves this process.
 */

const URL_ = new URL("https://hook.eu1.make.com/fictional-test-hook");
const KEY = "k".repeat(32);
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
const parse = (t: string) => ({ ok: true as const, value: JSON.parse(t) });

describe("Make.com webhook API key (optional)", () => {
  it("sends no key header when MAKE_WEBHOOK_API_KEY is unset (unchanged behaviour)", async () => {
    const fetchImpl = vi.fn(async () => ok());
    const r = await callMakeWebhook({ a: 1 }, { url: URL_, parse, fetchImpl, env: {} });
    expect(r.ok).toBe(true);
    const init = (fetchImpl.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(Object.keys(init.headers as Record<string, string>)).not.toContain(MAKE_API_KEY_HEADER);
    expect(init.redirect).toBe("error");
  });

  it("sends the key in x-make-apikey when configured, never in the body", async () => {
    const fetchImpl = vi.fn(async () => ok());
    await callMakeWebhook({ a: 1 }, { url: URL_, parse, fetchImpl, env: { MAKE_WEBHOOK_API_KEY: ` ${KEY} ` } });
    const init = (fetchImpl.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect((init.headers as Record<string, string>)[MAKE_API_KEY_HEADER]).toBe(KEY);
    expect(String(init.body)).not.toContain(KEY);
  });

  it("fails closed (sends nothing) when the key is set but malformed", async () => {
    for (const bad of ["short", "has space inside key", "line\nbreak-injection-attempt", "é".repeat(20)]) {
      const fetchImpl = vi.fn(async () => ok());
      const r = await callMakeWebhook({}, { url: URL_, parse, fetchImpl, env: { MAKE_WEBHOOK_API_KEY: bad } });
      expect(r).toMatchObject({ ok: false, code: "not_configured" });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
    expect(getMakeApiKey({})).toBeNull();
    expect(getMakeApiKey({ MAKE_WEBHOOK_API_KEY: KEY })).toBe(KEY);
  });

  it("a rejected key (Make answers 401) is reported without echoing the key", async () => {
    const fetchImpl = vi.fn(async () => new Response("Unauthorized", { status: 401 }));
    const r = await callMakeWebhook({}, { url: URL_, parse, fetchImpl, env: { MAKE_WEBHOOK_API_KEY: KEY } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
});

describe("security headers", () => {
  it("are applied to every path", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/:path*")!;
    const h = Object.fromEntries(all.headers.map((x) => [x.key, x.value]));
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Strict-Transport-Security"]).toMatch(/max-age=\d{8}/);
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["Content-Security-Policy"]).toContain("form-action 'self'");
    expect(h["Content-Security-Policy"]).not.toMatch(/script-src|default-src/); // must not break Next.js scripts
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

describe("push endpoint SSRF allowlist", () => {
  it("accepts real push services only", () => {
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://169.254.169.254/latest",
      "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://localhost/x", 42, null,
    ]) expect(isAllowedPushEndpoint(bad)).toBe(false);
  });
});

describe("automatic reply capture stays off", () => {
  it("answers 404 and touches nothing unless explicitly enabled, whatever else is configured", async () => {
    const rpc = vi.fn();
    for (const flag of [undefined, "", "false", "TRUE", "1", "yes"]) {
      const res = await handleInboundReply(new Request("http://localhost/api/inbound/reply", { method: "POST", body: "{}" }), {
        env: { NRR_INBOUND_REPLIES_ENABLED: flag, NRR_INBOUND_SIGNING_SECRET: "s".repeat(40), NRR_INBOUND_DB_SECRET: "d".repeat(40) },
        db: { rpc }, now: () => Date.now(),
      });
      expect(res.status).toBe(404);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});
