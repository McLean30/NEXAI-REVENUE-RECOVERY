import "server-only";
import { createHmac } from "node:crypto";

/**
 * Shared sign-in rate limiting, stored in Postgres (public.nrr_login_throttle)
 * so every Vercel server instance sees the same counts. Limits: 5 failed
 * attempts per client per 15 minutes, 50 overall per 15 minutes.
 *
 * Clients are keyed by an HMAC of their IP address (no raw IP is stored). The
 * database function only answers callers holding the server-only secret.
 */

export type ThrottleAction = "check" | "fail" | "success";

interface RpcClient {
  rpc(fn: "nrr_login_throttle", args: { p_secret: string; p_key: string; p_action: ThrottleAction }): PromiseLike<{ data: number | null; error: unknown }>;
}

export function throttleKey(secret: string, clientIp: string): string {
  return createHmac("sha256", secret).update(`nrr-login:${clientIp}`).digest("hex");
}

/** Seconds to wait before another attempt (0 = allowed). Throws if the limiter can't be reached (callers fail closed). */
export async function loginThrottle(db: RpcClient, secret: string, clientIp: string, action: ThrottleAction): Promise<number> {
  const { data, error } = await db.rpc("nrr_login_throttle", { p_secret: secret, p_key: throttleKey(secret, clientIp), p_action: action });
  if (error || typeof data !== "number") throw new Error("Sign-in rate limiter unavailable");
  return data;
}
