// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * The proxy lets POST /api/inbound/reply through without a session only when
 * automatic capture is explicitly enabled. Live mode with a mocked Supabase
 * client and no session; nothing real is called.
 */

vi.mock("@/lib/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/config")>()),
  IS_DEMO_MODE: false, IS_LIVE_MODE: true, LIVE_CONFIGURATION_MISSING: false,
  SUPABASE_URL: "https://placeholder.supabase.test", SUPABASE_PUBLISHABLE_KEY: "placeholder",
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims: async () => ({ data: null }), signOut: async () => ({}) } }),
}));

import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

const post = (path: string) => new NextRequest(`https://app.test${path}`, { method: "POST", body: "{}" });

describe("proxy: inbound reply route", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("requires a session while capture is not enabled (default)", async () => {
    vi.stubEnv("NRR_INBOUND_REPLIES_ENABLED", "");
    expect((await proxy(post("/api/inbound/reply"))).status).toBe(401);
  });

  it("passes only that route through when enabled (the handler then checks the signature)", async () => {
    vi.stubEnv("NRR_INBOUND_REPLIES_ENABLED", "true");
    expect((await proxy(post("/api/inbound/reply"))).status).toBe(200);
    expect((await proxy(post("/api/nrr04/analyse-reply"))).status).toBe(401);
    expect((await proxy(new NextRequest("https://app.test/api/inbound/reply"))).status).toBe(401);
  });

  it("passes the reply-tracking endpoints (classification, retry list) the same way, and nothing else under /api/inbound", async () => {
    vi.stubEnv("NRR_INBOUND_REPLIES_ENABLED", "");
    for (const p of ["/api/inbound/classification", "/api/inbound/pending"]) expect((await proxy(post(p))).status).toBe(401);
    vi.stubEnv("NRR_INBOUND_REPLIES_ENABLED", "true");
    for (const p of ["/api/inbound/classification", "/api/inbound/pending"]) expect((await proxy(post(p))).status).toBe(200);
    expect((await proxy(post("/api/inbound/other"))).status).toBe(401);
    expect((await proxy(new NextRequest("https://app.test/api/inbound/pending"))).status).toBe(401);
  });
});

describe("proxy: Make.com relay routes", () => {
  afterEach(() => vi.unstubAllEnvs());
  const RELAY = ["/api/inbound/relay/reply", "/api/inbound/relay/classification"];

  it("stay behind the session check until a relay key of the right length is set", async () => {
    for (const key of ["", "too-short"]) {
      vi.stubEnv("NRR_RELAY_API_KEY", key);
      for (const p of RELAY) expect((await proxy(post(p))).status).toBe(401);
    }
  });
  it("then pass only those two POST routes to the route (which checks the key); nothing else opens", async () => {
    vi.stubEnv("NRR_RELAY_API_KEY", "k".repeat(43));
    vi.stubEnv("NRR_INBOUND_REPLIES_ENABLED", "");
    for (const p of RELAY) expect((await proxy(post(p))).status).toBe(200);
    for (const p of ["/api/inbound/reply", "/api/inbound/pending", "/api/inbound/relay/pending", "/api/inbound/relay", "/api/nrr04/analyse-reply"]) {
      expect((await proxy(post(p))).status).toBe(401);
    }
    expect((await proxy(new NextRequest("https://app.test/api/inbound/relay/reply"))).status).toBe(401);
  });
});

describe("proxy: follow-up scheduler (NRR 11S)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const PATH = "/api/internal/followups/dispatch";

  it("stays behind the session check until NRR_INTERNAL_API_SECRET is set with a valid length", async () => {
    for (const key of ["", "too-short"]) {
      vi.stubEnv("NRR_INTERNAL_API_SECRET", key);
      expect((await proxy(post(PATH))).status).toBe(401);
    }
  });
  it("then passes only that POST route to the route (which checks the bearer); other routes and methods stay closed", async () => {
    vi.stubEnv("NRR_INTERNAL_API_SECRET", "s".repeat(32));
    expect((await proxy(post(PATH))).status).toBe(200);
    expect((await proxy(new NextRequest(`https://app.test${PATH}`))).status).toBe(401);
    for (const p of ["/api/internal/alerts/dispatch", "/api/internal/reply-delivery", "/api/internal/followups/dispatch/x", "/api/internal/followups"])
      expect((await proxy(post(p))).status).toBe(401);
    // Dashboard pages still redirect to sign-in.
    expect((await proxy(new NextRequest("https://app.test/campaign-studio/follow-ups"))).status).toBe(307);
  });
});
