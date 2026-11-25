import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthLayout } from "@/components/auth/auth-layout";
import { SignInForm } from "@/components/auth/sign-in-form";
import { Skeleton } from "@/components/ui/misc";
import { IS_LIVE_MODE } from "@/lib/config";
import { parseSignInReason, safeNextPath } from "@/lib/auth/paths";
import { ButtonLink } from "@/components/ui/button";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <AuthLayout>
      <h1 className="text-2xl font-bold text-navy sm:text-[28px]">Sign in</h1>
      <p className="mt-1.5 mb-7 text-[15px] text-muted">Use your Nexai staff account to access Revenue Recovery.</p>
      {IS_LIVE_MODE ? (
        <Suspense fallback={<FormSkeleton />}>
          <SignInFormFromParams searchParams={searchParams} />
        </Suspense>
      ) : (
        <div className="rounded-2xl border border-[#f1d9a6] bg-[#fff8ea] p-4 text-sm leading-relaxed text-[#6b3d00]">
          <p>Supabase isn&apos;t configured for this build, so the app is running in demo mode without sign-in.</p>
          <ButtonLink href="/" className="mt-3">
            Open the demo
          </ButtonLink>
        </div>
      )}
      <p className="mt-8 text-xs leading-relaxed text-muted">
        Access is limited to authorised Nexai staff. Accounts are created by an administrator — there is no public registration.
      </p>
    </AuthLayout>
  );
}

async function SignInFormFromParams({ searchParams }: { searchParams: PageProps<"/sign-in">["searchParams"] }) {
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return <SignInForm next={safeNextPath(one(params.next))} reason={parseSignInReason(one(params.reason))} />;
}

function FormSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading sign-in form">
      <Skeleton className="h-16" />
      <Skeleton className="h-16" />
      <Skeleton className="h-12" />
    </div>
  );
}
