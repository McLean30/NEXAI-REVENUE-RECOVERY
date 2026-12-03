// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/* Demo customer search: demo mode and a valid demo session only; fictional data never leaves except as matches. */

const state = vi.hoisted(() => ({ demo: true, valid: true }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), get IS_DEMO_MODE() { return state.demo; } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "token" }) }) }));
vi.mock("@/lib/auth/demo-session", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/demo-session")>()),
  getDemoAccessPassword: () => "placeholder",
  verifyDemoSessionToken: async () => (state.valid ? { valid: true, expiresAt: 0, sessionId: "s" } : { valid: false, reason: "expired" }),
}));

import { searchDemoLeadContactsAction } from "@/lib/actions/demo-leads";
import { getDemoContacts } from "@/lib/demo/customer-database";

describe("searchDemoLeadContactsAction", () => {
  beforeEach(() => { state.demo = true; state.valid = true; });
  const abc = "demo-client-abc-plumbing";

  it("matches a fictional customer exactly by email, without inventing details", async () => {
    const c = getDemoContacts(abc)[0];
    const res = await searchDemoLeadContactsAction(abc, c.email);
    expect(res.ok && res.data).toHaveLength(1);
    const lead = res.ok ? res.data[0] : null;
    expect(lead).toMatchObject({ id: c.id, phone: null, customerReference: null });
    expect(["not_eligible", "suppressed", "unsubscribed"]).toContain(lead?.marketing);
  });

  it("returns nothing for clients without a fictional database", async () => {
    expect(await searchDemoLeadContactsAction("demo-client-brightside-dental", "a@b.test")).toEqual({ ok: true, data: [] });
  });

  it("refuses outside demo mode or without a demo session", async () => {
    state.valid = false;
    expect((await searchDemoLeadContactsAction(abc, "x@y.test")).ok).toBe(false);
    state.valid = true;
    state.demo = false;
    expect((await searchDemoLeadContactsAction(abc, "x@y.test")).ok).toBe(false);
  });
});
