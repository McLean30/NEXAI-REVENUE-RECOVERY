"use client";

import { CircleAlert, Eye, EyeOff, FlaskConical, Info, LogIn } from "lucide-react";
import { useActionState, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form-controls";
import { demoSignInAction, type DemoSignInState } from "@/lib/actions/demo-auth";
import { SIGN_IN_REASON_MESSAGES, type SignInReason } from "@/lib/auth/paths";
import { cn } from "@/lib/utils";

/** Password-only sign-in for the fictional demo dashboard (NRR_DEMO_MODE=true). */
export function DemoSignInForm({ next, reason, configured }: { next: string; reason: SignInReason | null; configured: boolean }) {
  const [state, formAction, pending] = useActionState<DemoSignInState, FormData>(demoSignInAction, { error: null });
  const [show, setShow] = useState(false);
  const id = useId();
  const notice = !state.error && reason && reason !== "no-access" ? SIGN_IN_REASON_MESSAGES[reason] : null;

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <input type="hidden" name="next" value={next} />
      <p className="flex items-start gap-2.5 rounded-xl border border-[#f1d9a6] bg-[#fff8ea] p-3.5 text-sm text-[#6b3d00]">
        <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          <strong className="font-bold tracking-wide">DEMO MODE</strong> — fictional demonstration data only. No real client or customer
          information is available here.
        </span>
      </p>

      {!configured && (
        <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-[#f3c4bf] bg-[#fef3f2] p-3.5 text-sm text-[#912018]">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          Demo access is not configured on the server, so sign-in is disabled.
        </div>
      )}
      {state.error && (
        <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-[#f3c4bf] bg-[#fef3f2] p-3.5 text-sm text-[#912018]">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {state.error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className={cn(
            "flex items-start gap-2.5 rounded-xl border p-3.5 text-sm",
            notice.tone === "warning" ? "border-[#f1d9a6] bg-[#fff8ea] text-[#6b3d00]" : "border-[#c4dcf7] bg-brand-50 text-brand-700",
          )}
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          {notice.text}
        </div>
      )}

      <Field id={`${id}-password`} label="Password" required>
        <div className="relative">
          <Input
            id={`${id}-password`}
            name="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            required
            autoFocus
            disabled={!configured}
            className="pr-12"
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="absolute top-1/2 right-1 grid size-10 -translate-y-1/2 place-items-center rounded-lg text-muted transition-colors hover:bg-canvas hover:text-navy"
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
          >
            {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          </button>
        </div>
      </Field>

      <Button type="submit" size="lg" className="w-full" loading={pending} disabled={!configured} icon={<LogIn className="size-4" aria-hidden />}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
