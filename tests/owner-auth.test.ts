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
  throttleSecret: "f".repeat(64) as string | null,
  throttleDown: false,
  throttleCalls: [] as { p_key: string; p_action: string }[],
  /** Shared counters, as the database would keep them across server instances. */
  failures: new Map<string, number>(),
};

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": state.ip }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("@/lib/config", () => ({
  IS_LIVE_MODE: true, LIVE_CONFIGURATION_MISSING: false, getOwnerEmail: () => state.ownerEmail, getLoginThrottleSecret: () => state.throttleSecret,
}));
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
    async rpc(_fn: string, args: { p_secret: string; p_key: string; p_action: string }) {
      state.throttleCalls.push({ p_key: args.p_key, p_action: args.p_action });
      if (state.throttleDown) return { data: null, error: { message: "unavailable" } };
      const n = state.failures.get(args.p_key) ?? 0;
      if (args.p_action === "fail") state.failures.set(args.p_key, n + 1);
      if (args.p_action === "success") state.failures.delete(args.p_key);
      return { data: (state.failures.get(args.p_key) ?? 0) >= 5 ? 900 : 0, error: null };
    },
  }),
}));

const { signInAction } = await import("@/lib/actions/auth");
const { resolveStaffAccess } = await import("@/lib/auth/resolve-access");
const { throttleKey } = await import("@/lib/auth/login-throttle");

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
    throttleSecret: "f".repeat(64), throttleDown: false, throttleCalls: [],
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

  it("records failures in the shared limiter and locks the IP after 5, before contacting Supabase again", async () => {
    state.signInError = { status: 400, code: "invalid_credentials" };
    for (let i = 0; i < 5; i++) await signIn("wrong");
    const calls = state.signInCalls.length;
    state.signInError = null;
    expect(await signIn("right")).toEqual({ error: "Too many sign-in attempts. Please wait a few minutes and try again." });
    expect(state.signInCalls).toHaveLength(calls);
    expect(state.throttleCalls.filter((c) => c.p_action === "fail")).toHaveLength(5);
  }, 10_000);

  it("keys the limiter by an HMAC of the IP, never the raw address", async () => {
    await signIn("pw");
    const key = state.throttleCalls[0].p_key;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).toBe(throttleKey("f".repeat(64), state.ip));
    expect(key).not.toContain(state.ip);
  });

  it("clears the IP's failures after a successful sign-in", async () => {
    await signIn("pw");
    expect(state.throttleCalls.map((c) => c.p_action)).toEqual(["check", "success"]);
  });

  it("fails closed when the shared limiter is unreachable or not configured", async () => {
    state.throttleDown = true;
    expect(await signIn("pw")).toEqual({ error: "Sign-in is temporarily unavailable. Please try again shortly." });
    state.throttleDown = false;
    state.throttleSecret = null;
    expect(await signIn("pw")).toMatchObject({ error: expect.stringContaining("isn't set up") });
    expect(state.signInCalls).toHaveLength(0);
  });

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

describe("session limits (30 days absolute, 7 days inactive)", () => {
  const owner = { user_id: "u1", full_name: "Owner", email: OWNER, role: "owner", is_active: true };
  const withSession = (row: { age_seconds: number; idle_seconds: number } | null, error: unknown = null) => {
    const signOut = vi.fn(async () => undefined);
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: "u1", email: OWNER } }, error: null }), signOut },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: owner, error: null }) }) }) }),
      rpc: async () => ({ data: row ? [row] : [], error }),
    } as unknown as Parameters<typeof resolveStaffAccess>[0];
    return { client, signOut };
  };
  const DAY = 86_400;
  const opts = { ownerEmail: OWNER, enforceSessionLimits: true };

  it("allows a session within both limits", async () => {
    const { client, signOut } = withSession({ age_seconds: 29 * DAY, idle_seconds: 6 * DAY });
    expect(await resolveStaffAccess(client, opts)).toMatchObject({ status: "staff" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("revokes and refuses a session older than 30 days", async () => {
    const { client, signOut } = withSession({ age_seconds: 30 * DAY + 1, idle_seconds: 60 });
    expect(await resolveStaffAccess(client, opts)).toEqual({ status: "unauthenticated" });
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("revokes and refuses a session unused for more than 7 days", async () => {
    const { client, signOut } = withSession({ age_seconds: 10 * DAY, idle_seconds: 7 * DAY + 1 });
    expect(await resolveStaffAccess(client, opts)).toEqual({ status: "unauthenticated" });
    expect(signOut).toHaveBeenCalled();
  });

  it("refuses a session that no longer exists in Supabase", async () => {
    expect(await resolveStaffAccess(withSession(null).client, opts)).toEqual({ status: "unauthenticated" });
  });

  it("fails closed (error, not access) when the check can't run", async () => {
    await expect(resolveStaffAccess(withSession(null, { message: "down" }).client, opts)).rejects.toThrow();
  });
});

describe("proxy's early absolute-age check (signed sign-in time)", async () => {
  const { isSessionTooOld, passwordSignInTime } = await import("@/lib/auth/session-policy");
  const now = 2_000_000_000;
  it("uses the password sign-in time from the verified amr claim", () => {
    expect(passwordSignInTime({ amr: [{ method: "password", timestamp: now - 5 }] })).toBe(now - 5);
    expect(isSessionTooOld({ amr: [{ method: "password", timestamp: now - 29 * 86_400 }] }, now)).toBe(false);
    expect(isSessionTooOld({ amr: [{ method: "password", timestamp: now - 31 * 86_400 }] }, now)).toBe(true);
  });
  it("defers to the server-side check when the sign-in time is missing", () => {
    expect(isSessionTooOld({}, now)).toBe(false);
    expect(isSessionTooOld({ amr: [{ method: "password" }] }, now)).toBe(false);
  });
});
