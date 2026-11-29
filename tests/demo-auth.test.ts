// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEMO_SESSION_COOKIE, createDemoSessionToken, demoPasswordMatches, demoSessionCookieOptions, verifyDemoSessionToken,
} from "@/lib/auth/demo-session";
import { createLoginRateLimiter } from "@/lib/auth/rate-limit";

// Test-only secret; the real demo password is never written in code or tests.
const SECRET = "test-secret-not-real";

describe("demo password check", () => {
  it("accepts only the exact secret", async () => {
    expect(await demoPasswordMatches(SECRET, SECRET)).toBe(true);
    expect(await demoPasswordMatches("wrong", SECRET)).toBe(false);
    expect(await demoPasswordMatches(SECRET.toUpperCase(), SECRET)).toBe(false);
    expect(await demoPasswordMatches(`${SECRET} `, SECRET)).toBe(false);
    expect(await demoPasswordMatches("", SECRET)).toBe(false);
    expect(await demoPasswordMatches(null, SECRET)).toBe(false);
    expect(await demoPasswordMatches("x".repeat(500), SECRET)).toBe(false);
  });
});

describe("demo session token", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  it("verifies a fresh token and contains no password", async () => {
    const t = await createDemoSessionToken(SECRET, now);
    expect(t).not.toContain(SECRET);
    expect(atob(t.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))).not.toContain(SECRET);
    const r = await verifyDemoSessionToken(t, SECRET, now + 1000);
    expect(r.valid).toBe(true);
  });
  it("expires after 8 hours", async () => {
    const t = await createDemoSessionToken(SECRET, now);
    expect((await verifyDemoSessionToken(t, SECRET, now + 8 * 3600_000 - 1000)).valid).toBe(true);
    expect(await verifyDemoSessionToken(t, SECRET, now + 8 * 3600_000)).toEqual({ valid: false, reason: "expired" });
  });
  it("rejects tampered, foreign and malformed tokens", async () => {
    const t = await createDemoSessionToken(SECRET, now);
    const [body, sig] = t.split(".");
    const forged = btoa(JSON.stringify({ v: 1, iat: now / 1000, exp: now / 1000 + 10 ** 9, sid: "x" })).replace(/=+$/, "");
    expect((await verifyDemoSessionToken(`${forged}.${sig}`, SECRET, now)).valid).toBe(false);
    expect((await verifyDemoSessionToken(`${body}.${sig.slice(0, -2)}AA`, SECRET, now)).valid).toBe(false);
    expect((await verifyDemoSessionToken(t, "another-secret", now)).valid).toBe(false);
    for (const bad of ["", "abc", "a.b.c", "!!.??", "x".repeat(2000)]) {
      expect((await verifyDemoSessionToken(bad, SECRET, now)).valid).toBe(false);
    }
  });
  it("denies everything when no secret is configured", async () => {
    const t = await createDemoSessionToken(SECRET, now);
    expect(await verifyDemoSessionToken(t, null, now)).toEqual({ valid: false, reason: "not_configured" });
  });
  it("uses HttpOnly, SameSite cookies", () => {
    expect(demoSessionCookieOptions()).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 8 * 3600 });
  });
});

describe("login rate limiter", () => {
  it("locks a client after 5 failures until the window ends", () => {
    const l = createLoginRateLimiter({ windowMs: 1000 });
    for (let i = 0; i < 5; i++) {
      expect(l.retryAfter("a", 0)).toBe(0);
      l.recordFailure("a", 0);
    }
    expect(l.retryAfter("a", 10)).toBe(990);
    expect(l.retryAfter("b", 10)).toBe(0);
    expect(l.retryAfter("a", 1000)).toBe(0);
  });
  it("success clears a client's failures", () => {
    const l = createLoginRateLimiter();
    for (let i = 0; i < 4; i++) l.recordFailure("a", 0);
    l.recordSuccess("a");
    l.recordFailure("a", 0);
    expect(l.retryAfter("a", 0)).toBe(0);
  });
  it("applies a global cap across clients", () => {
    const l = createLoginRateLimiter({ global: 3 });
    l.recordFailure("a", 0); l.recordFailure("b", 0); l.recordFailure("c", 0);
    expect(l.retryAfter("d", 0)).toBeGreaterThan(0);
  });
});

// --- Server Action, with Next.js request APIs mocked ---------------------------
const jar = new Map<string, { value: string; opts: unknown }>();
const redirectMock = vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); });
let ip = "203.0.113.1";
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (n: string, value: string, opts: unknown) => jar.set(n, { value, opts }),
    delete: (n: string) => jar.delete(n),
  }),
  headers: async () => new Headers({ "x-forwarded-for": ip }),
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => redirectMock(u) }));

async function loadAction(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) vi.stubEnv(k, ""); else vi.stubEnv(k, v);
  }
  return import("@/lib/actions/demo-auth");
}
const form = (password: string, next = "/clients") => {
  const f = new FormData(); f.set("password", password); f.set("next", next); return f;
};

describe("demoSignInAction", () => {
  beforeEach(() => { jar.clear(); redirectMock.mockClear(); vi.unstubAllEnvs(); ip = `203.0.113.${Math.floor(Math.random() * 250)}`; });

  it("signs in with the correct password and sets the session cookie", async () => {
    const { demoSignInAction } = await loadAction({ NRR_DEMO_MODE: "true", NRR_DEMO_ACCESS_PASSWORD: SECRET });
    await expect(demoSignInAction({ error: null }, form(SECRET))).rejects.toThrow("REDIRECT:/clients");
    const c = jar.get(DEMO_SESSION_COOKIE)!;
    expect(c.value).not.toContain(SECRET);
    expect(c.opts).toMatchObject({ httpOnly: true, sameSite: "lax" });
    expect((await verifyDemoSessionToken(c.value, SECRET)).valid).toBe(true);
  });

  it("rejects a wrong password without echoing anything secret", async () => {
    const { demoSignInAction } = await loadAction({ NRR_DEMO_MODE: "true", NRR_DEMO_ACCESS_PASSWORD: SECRET });
    const r = await demoSignInAction({ error: null }, form("nope"));
    expect(r.error).toBe("Incorrect password. Please try again.");
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(jar.size).toBe(0);
  });

  it("rate-limits after repeated failures, even for the right password", async () => {
    const { demoSignInAction } = await loadAction({ NRR_DEMO_MODE: "true", NRR_DEMO_ACCESS_PASSWORD: SECRET });
    for (let i = 0; i < 5; i++) await demoSignInAction({ error: null }, form("nope"));
    const r = await demoSignInAction({ error: null }, form(SECRET));
    expect(r.error).toMatch(/too many incorrect attempts/i);
    expect(jar.size).toBe(0);
  }, 10_000);

  it("denies access when the secret is not configured", async () => {
    const { demoSignInAction } = await loadAction({ NRR_DEMO_MODE: "true", NRR_DEMO_ACCESS_PASSWORD: undefined });
    const r = await demoSignInAction({ error: null }, form("anything"));
    expect(r.error).toMatch(/not configured/i);
    expect(jar.size).toBe(0);
  });

  it("ignores unsafe redirect targets", async () => {
    const { demoSignInAction } = await loadAction({ NRR_DEMO_MODE: "true", NRR_DEMO_ACCESS_PASSWORD: SECRET });
    await expect(demoSignInAction({ error: null }, form(SECRET, "https://evil.example"))).rejects.toThrow("REDIRECT:/");
  });

  it("sign-out deletes the session cookie", async () => {
    const { demoSignOutAction } = await loadAction({ NRR_DEMO_MODE: "true", NRR_DEMO_ACCESS_PASSWORD: SECRET });
    jar.set(DEMO_SESSION_COOKIE, { value: "x", opts: {} });
    await expect(demoSignOutAction()).rejects.toThrow("REDIRECT:/sign-in?reason=signed-out");
    expect(jar.has(DEMO_SESSION_COOKIE)).toBe(false);
  });
});
