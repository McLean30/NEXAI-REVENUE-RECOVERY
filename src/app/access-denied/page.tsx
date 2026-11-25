import type { Metadata } from "next";
import { LogOut, ShieldAlert } from "lucide-react";
import { AuthLayout } from "@/components/auth/auth-layout";
import { Button } from "@/components/ui/button";
import { signOutAction } from "@/lib/actions/auth";

export const metadata: Metadata = { title: "Access not granted" };

export default function AccessDeniedPage() {
  return (
    <AuthLayout>
      <span className="grid size-12 place-items-center rounded-2xl bg-[#fdeeee] text-[#b42318]" aria-hidden>
        <ShieldAlert className="size-6" />
      </span>
      <h1 className="mt-5 text-2xl font-bold text-navy">Access not granted</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-muted">
        You&apos;re signed in, but this account isn&apos;t an active Revenue Recovery staff member. Ask a Nexai administrator to
        grant access, then sign in again.
      </p>
      <form action={signOutAction} className="mt-6">
        <Button type="submit" variant="secondary" icon={<LogOut className="size-4" aria-hidden />}>
          Sign out
        </Button>
      </form>
    </AuthLayout>
  );
}
