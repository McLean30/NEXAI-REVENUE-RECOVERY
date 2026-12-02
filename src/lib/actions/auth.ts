"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { resolveStaffAccess, type StaffLookupClient } from "@/lib/auth/resolve-access";
import { SIGN_IN_PATH, safeNextPath } from "@/lib/auth/paths";
import { loginThrottle } from "@/lib/auth/login-throttle";
import { IS_LIVE_MODE, LIVE_CONFIGURATION_MISSING, getLoginThrottleSecret, getOwnerEmail } from "@/lib/config";

export interface SignInState {
  error: string | null;
}

const INCORRECT = "Incorrect password. Please try again.";
const TOO_MANY = "Too many sign-in attempts. Please wait a few minutes and try again.";
const UNAVAILABLE = "Sign-in is temporarily unavailable. Please try again shortly.";

async function clientKey(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim().slice(0, 64);
}

/**
 * Single-owner, password-only sign-in.
 *
 * The password belongs to the owner's Supabase Auth account and is checked by
 * Supabase (stored there as a salted hash; never in this app, its code or its
 * settings). The server supplies the owner's email from NRR_OWNER_EMAIL, so it
 * is never typed and never sent to the browser. The result is a normal Supabase
 * session, so Row Level Security and staff roles apply unchanged. The account
 * must be an active nrr_staff OWNER; anything else is signed straight out.
 *
 * Attempts are rate limited in the database, shared by every server instance
 * (5 failures per client, 50 overall, per 15 minutes). If the limiter isn't
 * configured or can't be reached, sign-in is refused (fails closed).
 */
export async function signInAction(_prev: SignInState, formData: FormData): Promise<SignInState> {
  if (!IS_LIVE_MODE || LIVE_CONFIGURATION_MISSING) return { error: "Sign-in is unavailable: the dashboard isn't configured yet." };
  const ownerEmail = getOwnerEmail();
  const throttleSecret = getLoginThrottleSecret();
  if (!ownerEmail || !throttleSecret) return { error: "Sign-in isn't set up on the server yet. Ask the administrator to finish the owner account setup." };

  const password = formData.get("password");
  if (typeof password !== "string" || password.length === 0) return { error: "Enter your password." };
  if (password.length > 200) return { error: INCORRECT };

  const ip = await clientKey();
  const supabase = await createSupabaseServerClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rpcClient = supabase as any;
  try {
    if ((await loginThrottle(rpcClient, throttleSecret, ip, "check")) > 0) return { error: TOO_MANY };
  } catch {
    return { error: UNAVAILABLE };
  }

  const { error } = await supabase.auth.signInWithPassword({ email: ownerEmail, password });
  if (error) {
    if (error.status === 429 || error.code === "over_request_rate_limit") return { error: TOO_MANY };
    if (error.status && error.status >= 500) return { error: UNAVAILABLE };
    await loginThrottle(rpcClient, throttleSecret, ip, "fail").catch(() => undefined);
    // Small fixed delay slows automated guessing.
    await new Promise((r) => setTimeout(r, 400));
    return { error: INCORRECT };
  }

  const access = await resolveStaffAccess(supabase as unknown as StaffLookupClient, { ownerEmail });
  if (access.status !== "staff") {
    await supabase.auth.signOut({ scope: "local" });
    return { error: "The owner account isn't set up for Revenue Recovery yet. Ask the administrator to grant owner access." };
  }

  await loginThrottle(rpcClient, throttleSecret, ip, "success").catch(() => undefined);
  redirect(safeNextPath(formData.get("next")));
}

export async function signOutAction(): Promise<void> {
  if (IS_LIVE_MODE && !LIVE_CONFIGURATION_MISSING) {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut({ scope: "local" });
  }
  redirect(`${SIGN_IN_PATH}?reason=signed-out`);
}
