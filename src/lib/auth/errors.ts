/** Turn a Supabase Auth error into a safe, user-friendly message. */
export function describeAuthError(error: { code?: string; status?: number; message?: string } | null | undefined): string {
  switch (error?.code) {
    case "invalid_credentials":
      // Deliberately generic: don't reveal whether the email has an account.
      return "Incorrect email or password.";
    case "email_not_confirmed":
      return "This email address hasn't been confirmed yet. Use the confirmation link sent to it, or ask an administrator.";
    case "user_banned":
      return "This account has been disabled. Contact a Nexai administrator.";
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "Too many sign-in attempts. Please wait a few minutes and try again.";
  }
  if (error?.status === 429) return "Too many sign-in attempts. Please wait a few minutes and try again.";
  if (error?.status === 400) return "Incorrect email or password.";
  return "Sign-in is temporarily unavailable. Please try again shortly.";
}
