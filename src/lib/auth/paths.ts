/** Routes reachable without a Revenue Recovery session. */
export const SIGN_IN_PATH = "/sign-in";
export const ACCESS_DENIED_PATH = "/access-denied";

const PUBLIC_PATHS = [SIGN_IN_PATH, ACCESS_DENIED_PATH];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Only allow redirects to local application paths after sign-in, so the
 * `next` parameter cannot be used to send users to another site.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  const v = value.trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || v.includes("\\")) return "/";
  if (/[\u0000-\u001f]/.test(v)) return "/";
  if (isPublicPath(v.split("?")[0])) return "/";
  return v;
}

export type SignInReason = "expired" | "signed-out" | "no-access" | "required";

export const SIGN_IN_REASON_MESSAGES: Record<SignInReason, { tone: "info" | "warning"; text: string }> = {
  expired: { tone: "warning", text: "Your session has expired. Please sign in again." },
  "signed-out": { tone: "info", text: "You have been signed out." },
  "no-access": { tone: "warning", text: "That account doesn't have access to Revenue Recovery. Ask a Nexai administrator to grant access." },
  required: { tone: "info", text: "Please sign in to continue." },
};

export function parseSignInReason(value: unknown): SignInReason | null {
  return typeof value === "string" && value in SIGN_IN_REASON_MESSAGES ? (value as SignInReason) : null;
}
