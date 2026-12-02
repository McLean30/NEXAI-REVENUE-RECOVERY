import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Live single-owner, password-only sign-in. Supabase Auth is stubbed: no real
 * account, password or email is used. Placeholder addresses only.
 */

const OWNER = "owner@example.test";
const state = {
  ownerEmail: OWNER as string | null,
  signInError: null as { status?: number; code?: string } | null,
  user: null as { id: string; email: string } | null,
  staff: null as { user_id: string; full_name: string; email: string; role: string; is_active: boolean } | null,
  signInCalls: [] as { email: string; password: string }[],
  signOuts: 0,
  ip: "203.0.113.1",
};

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": state.ip }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("@/lib/config", () => ({ IS_LIVE_MODE: true, LIVE_CONFIGURATION_MISSING: false, getOwnerEmail: () => state.ownerEmail }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      async signInWithPassword(c: { email: string; password: string }) {
        state.signInCalls.push(c);
        if (!state.signInError) state.user = { id: "u-owner", email: c.email };
        return { error: state.signInError };
      },
      async getUser() {
        return { data: { user: state.user }, error: null };
      },
      async signOut() {
        state.signOuts++;
        state.user = null;
      },
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.staff, error: null }) }) }) }),
  }),
}));

const { signInAction } = await import("@/lib/actions/auth");
const { resolveStaffAccess } = await import("@/lib/auth/resolve-access");
const { ownerLoginLimiter } = await import("@/lib/auth/rate-limit");

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const signIn = async (password: string, extra: Record<string, string> = {}) => {
  try {
    return await signInAction({ error: null }, form({ password, next: "/campaign-studio", ...extra }));
  } catch (e) {
    return { redirect: (e as Error).message.replace("REDIRECT:", "") };
  }
};

let ipCounter = 0;
beforeEach(() => {
  Object.assign(state, {
    ownerEmail: OWNER, signInError: null, user: null, signInCalls: [], signOuts: 0, ip: `203.0.113.${++ipCounter}`,
    staff: { user_id: "u-owner", full_name: "Owner", email: OWNER, role: "owner", is_active: true },
  });
});

describe("password-only owner sign-in", () => {
  it("signs in with the password alone; the server supplies the owner email", async () => {
    expect(await signIn("correct horse")).toEqual({ redirect: "/campaign-studio" });
    expect(state.signInCalls).toEqual([{ email: OWNER, password: "correct horse" }]);
  });

  it("ignores any email or username sent by the browser", async () => {
    await signIn("pw", { email: "attacker@example.test", username: "attacker@example.test" });
    expect(state.signInCalls[0].email).toBe(OWNER);
  });

  it("only redirects to safe in-app paths", async () => {
    expect(await signIn("pw", { next: "https://evil.example/" })).toEqual({ redirect: "/" });
  });

  it("gives one generic message for a wrong password", async () => {
    state.signInError = { status: 400, code: "invalid_credentials" };
    expect(await signIn("wrong")).toEqual({ error: "Incorrect password. Please try again." });
  });

  it("refuses an empty password without contacting Supabase", async () => {
    expect(await signIn("")).toEqual({ error: "Enter your password." });
    expect(state.signInCalls).toHaveLength(0);
  });

  it("is disabled (fails closed) when the owner account isn't configured", async () => {
    state.ownerEmail = null;
    expect((await signIn("pw")) as { error: string }).toMatchObject({ error: expect.stringContaining("isn't set up") });
    expect(state.signInCalls).toHaveLength(0);
  });

  it("signs straight back out if the account isn't an active owner in nrr_staff", async () => {
    for (const staff of [null, { ...state.staff!, is_active: false }, { ...state.staff!, role: "admin" }]) {
      state.staff = staff;
      state.user = null;
      const before = state.signOuts;
      expect(await signIn("pw")).toMatchObject({ error: expect.stringContaining("owner account") });
      expect(state.signOuts).toBe(before + 1);
    }
  });

  it("locks out an IP after 5 wrong passwords, before contacting Supabase again", async () => {
    state.signInError = { status: 400, code: "invalid_credentials" };
    for (let i = 0; i < 5; i++) await signIn("wrong");
    const calls = state.signInCalls.length;
    state.signInError = null;
    expect(await signIn("right")).toEqual({ error: "Too many sign-in attempts. Please wait a few minutes and try again." });
    expect(state.signInCalls).toHaveLength(calls);
    ownerLoginLimiter.recordSuccess(state.ip);
  }, 10_000);

  it("passes on Supabase's own rate limit without counting it as a wrong password", async () => {
    state.signInError = { status: 429, code: "over_request_rate_limit" };
    expect(await signIn("pw")).toEqual({ error: "Too many sign-in attempts. Please wait a few minutes and try again." });
  });
});

describe("single-owner access check (every page, action and API route)", () => {
  const client = (email: string | null, staff: typeof state.staff) => ({
    auth: { getUser: async () => ({ data: { user: email ? { id: "u1", email } : null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: staff, error: null }) }) }) }),
  }) as unknown as Parameters<typeof resolveStaffAccess>[0];
  const owner = { user_id: "u1", full_name: "Owner", email: OWNER, role: "owner", is_active: true };

  it("lets the configured owner in (email compared case-insensitively)", async () => {
    expect(await resolveStaffAccess(client("Owner@Example.TEST", owner), { ownerEmail: OWNER })).toMatchObject({ status: "staff" });
  });

  it("refuses any other account, even active staff with a Supabase session", async () => {
    const other = { ...owner, email: "admin@example.test", role: "admin" };
    expect(await resolveStaffAccess(client("admin@example.test", other), { ownerEmail: OWNER })).toMatchObject({ status: "not_staff" });
  });

  it("refuses the owner's email if its staff role isn't owner", async () => {
    expect(await resolveStaffAccess(client(OWNER, { ...owner, role: "operator" }), { ownerEmail: OWNER })).toMatchObject({ status: "not_staff" });
  });

  it("refuses everyone when the owner isn't configured", async () => {
    expect(await resolveStaffAccess(client(OWNER, owner), { ownerEmail: null })).toMatchObject({ status: "not_staff" });
  });

  it("still treats no session as unauthenticated", async () => {
    expect(await resolveStaffAccess(client(null, null), { ownerEmail: OWNER })).toEqual({ status: "unauthenticated" });
  });
});
