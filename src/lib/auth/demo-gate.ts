import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SIGN_IN_PATH } from "./paths";
import { DEMO_SESSION_COOKIE, getDemoAccessPassword, verifyDemoSessionToken } from "./demo-session";

/**
 * Server-side check for demo pages (defence in depth behind the proxy).
 * Redirects to sign-in unless the request carries a valid demo session.
 */
export async function requireDemoSession(): Promise<void> {
  const token = (await cookies()).get(DEMO_SESSION_COOKIE)?.value;
  const check = await verifyDemoSessionToken(token, getDemoAccessPassword());
  if (!check.valid) redirect(`${SIGN_IN_PATH}?reason=${check.reason === "expired" || check.reason === "invalid" ? "expired" : "required"}`);
}
