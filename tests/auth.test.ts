import { describe, expect, it } from "vitest";
import { isPublicPath, parseSignInReason, safeNextPath } from "@/lib/auth/paths";
import { describeAuthError } from "@/lib/auth/errors";
import { resolveStaffAccess, type StaffLookupClient } from "@/lib/auth/resolve-access";

describe("post-sign-in redirect safety", () => {
  it.each([
    ["/clients", "/clients"],
    ["/clients/abc?x=1", "/clients/abc?x=1"],
    ["https://evil.example", "/"],
    ["//evil.example/path", "/"],
    ["/\\evil.example", "/"],
    ["javascript:alert(1)", "/"],
    ["/sign-in", "/"],
    ["/access-denied", "/"],
    ["", "/"],
    [undefined, "/"],
    [["/clients"], "/"],
  ])("safeNextPath(%j) = %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it("knows which paths are public", () => {
    expect(isPublicPath("/sign-in")).toBe(true);
    expect(isPublicPath("/access-denied")).toBe(true);
    expect(isPublicPath("/")).toBe(false);
    expect(isPublicPath("/clients")).toBe(false);
    expect(isPublicPath("/sign-inx")).toBe(false);
  });

  it("only accepts known sign-in reasons", () => {
    expect(parseSignInReason("expired")).toBe("expired");
    expect(parseSignInReason("<script>")).toBeNull();
    expect(parseSignInReason(undefined)).toBeNull();
  });
});

describe("auth error messages", () => {
  it("never reveals whether an account exists", () => {
    expect(describeAuthError({ code: "invalid_credentials", status: 400 })).toBe("Incorrect email or password.");
    expect(describeAuthError({ status: 400 })).toBe("Incorrect email or password.");
  });
  it("explains rate limits and unconfirmed emails", () => {
    expect(describeAuthError({ code: "over_request_rate_limit", status: 429 })).toMatch(/too many/i);
    expect(describeAuthError({ status: 429 })).toMatch(/too many/i);
    expect(describeAuthError({ code: "email_not_confirmed" })).toMatch(/confirmed/i);
  });
  it("falls back to a generic message", () => {
    expect(describeAuthError({ status: 500, message: "internal stack trace" })).toBe("Sign-in is temporarily unavailable. Please try again shortly.");
  });
});

type StaffRowResult = Awaited<ReturnType<ReturnType<ReturnType<ReturnType<StaffLookupClient["from"]>["select"]>["eq"]>["maybeSingle"]>>;

function fakeClient(user: { id: string; email?: string } | null, row: StaffRowResult["data"], lookupError: unknown = null): StaffLookupClient & { lookedUp: string[] } {
  const lookedUp: string[] = [];
  return {
    lookedUp,
    auth: { getUser: async () => ({ data: { user }, error: user ? null : new Error("Auth session missing") }) },
    from: () => ({
      select: () => ({
        eq: (_col, value) => {
          lookedUp.push(value);
          return { maybeSingle: async () => ({ data: row, error: lookupError }) };
        },
      }),
    }),
  };
}

describe("staff access resolution", () => {
  const row = { user_id: "u1", full_name: "Kim Owner", email: "kim@nexai.test", role: "owner" as const, is_active: true };

  it("treats a missing or invalid session as unauthenticated", async () => {
    expect(await resolveStaffAccess(fakeClient(null, null))).toEqual({ status: "unauthenticated" });
  });

  it("does not grant access to an authenticated user without an nrr_staff row", async () => {
    expect(await resolveStaffAccess(fakeClient({ id: "u9", email: "someone@else.test" }, null))).toEqual({
      status: "not_staff",
      email: "someone@else.test",
    });
  });

  it("does not grant access to inactive staff", async () => {
    const result = await resolveStaffAccess(fakeClient({ id: "u1" }, { ...row, is_active: false }));
    expect(result.status).toBe("not_staff");
  });

  it("grants access to active staff, looked up by the verified user id", async () => {
    const client = fakeClient({ id: "u1" }, row);
    expect(await resolveStaffAccess(client)).toEqual({
      status: "staff",
      staff: { userId: "u1", fullName: "Kim Owner", email: "kim@nexai.test", role: "owner" },
    });
    expect(client.lookedUp).toEqual(["u1"]);
  });

  it("fails closed when the membership lookup errors", async () => {
    await expect(resolveStaffAccess(fakeClient({ id: "u1" }, null, new Error("db down")))).rejects.toThrow(/unable to verify/i);
  });
});
