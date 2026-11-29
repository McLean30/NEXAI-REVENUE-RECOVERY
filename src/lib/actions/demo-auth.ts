"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { IS_DEMO_MODE } from "@/lib/config";
import { SIGN_IN_PATH, safeNextPath } from "@/lib/auth/paths";
import {
  DEMO_SESSION_COOKIE, createDemoSessionToken, demoPasswordMatches, demoSessionCookieOptions, getDemoAccessPassword,
} from "@/lib/auth/demo-session";
import { demoLoginLimiter } from "@/lib/auth/rate-limit";

export interface DemoSignInState {
  error: string | null;
}

async function clientKey(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim().slice(0, 64);
}

/**
 * Password-only demo sign-in. The password is compared on the server against
 * NRR_DEMO_ACCESS_PASSWORD and never returned, logged or echoed back.
 */
export async function demoSignInAction(_prev: DemoSignInState, formData: FormData): Promise<DemoSignInState> {
  if (!IS_DEMO_MODE) return { error: "Password-only access is not enabled." };
  const secret = getDemoAccessPassword();
  if (!secret) return { error: "Demo access is not configured on the server. Ask an administrator to set NRR_DEMO_ACCESS_PASSWORD." };

  const key = await clientKey();
  const wait = demoLoginLimiter.retryAfter(key);
  if (wait > 0) {
    const minutes = Math.max(1, Math.ceil(wait / 60_000));
    return { error: `Too many incorrect attempts. Please wait ${minutes} minute${minutes === 1 ? "" : "s"} and try again.` };
  }

  const ok = await demoPasswordMatches(formData.get("password"), secret);
  if (!ok) {
    demoLoginLimiter.recordFailure(key);
    // Small fixed delay slows automated guessing.
    await new Promise((r) => setTimeout(r, 400));
    return { error: "Incorrect password. Please try again." };
  }

  demoLoginLimiter.recordSuccess(key);
  (await cookies()).set(DEMO_SESSION_COOKIE, await createDemoSessionToken(secret), demoSessionCookieOptions());
  redirect(safeNextPath(formData.get("next")));
}

export async function demoSignOutAction(): Promise<void> {
  (await cookies()).delete(DEMO_SESSION_COOKIE);
  redirect(`${SIGN_IN_PATH}?reason=signed-out`);
}
