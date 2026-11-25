"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { resolveStaffAccess, type StaffLookupClient } from "@/lib/auth/resolve-access";
import { SIGN_IN_PATH, safeNextPath } from "@/lib/auth/paths";
import { describeAuthError } from "@/lib/auth/errors";
import { IS_LIVE_MODE } from "@/lib/config";

export interface SignInState {
  error: string | null;
  email: string;
}

const credentialsSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email address."),
  password: z.string().min(1, "Enter your password.").max(200),
});

/**
 * Email + password sign-in. A correct password is not enough: the account must
 * also be active Revenue Recovery staff, otherwise it is signed straight out.
 */
export async function signInAction(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const email = String(formData.get("email") ?? "");
  if (!IS_LIVE_MODE) return { error: "Sign-in is unavailable because Supabase is not configured.", email };

  const parsed = credentialsSchema.safeParse({ email, password: formData.get("password") });
  if (!parsed.success) {
    // Report the email problem first, then the password.
    const issue = parsed.error.issues.find((i) => i.path[0] === "email") ?? parsed.error.issues[0];
    return { error: issue.message, email };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: describeAuthError(error), email: parsed.data.email };

  const access = await resolveStaffAccess(supabase as unknown as StaffLookupClient);
  if (access.status !== "staff") {
    await supabase.auth.signOut({ scope: "local" });
    return {
      error: "This account doesn't have access to Revenue Recovery. Ask a Nexai administrator to grant access.",
      email: parsed.data.email,
    };
  }

  redirect(safeNextPath(formData.get("next")));
}

export async function signOutAction(): Promise<void> {
  if (IS_LIVE_MODE) {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut({ scope: "local" });
  }
  redirect(`${SIGN_IN_PATH}?reason=signed-out`);
}
