import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthLayout } from "@/components/auth/auth-layout";
import { SignInForm } from "@/components/auth/sign-in-form";
import { Skeleton } from "@/components/ui/misc";
import { IS_DEMO_MODE, LIVE_CONFIGURATION_MISSING, getLoginThrottleSecret, getOwnerEmail } from "@/lib/config";
import { DemoSignInForm } from "@/components/auth/demo-sign-in-form";
import { getDemoAccessPassword } from "@/lib/auth/demo-session";
import { parseSignInReason, safeNextPath } from "@/lib/auth/paths";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <AuthLayout>
      <h1 className="text-2xl font-bold text-navy sm:text-[28px]">Sign in</h1>
      <p className="mt-1.5 mb-7 text-[15px] text-muted">
        {IS_DEMO_MODE ? "Enter the demo password to open the Revenue Recovery dashboard." : "Enter your password to open the Revenue Recovery dashboard."}
      </p>
      <Suspense fallback={<FormSkeleton />}>
        <SignInFormFromParams searchParams={searchParams} />
      </Suspense>
      <p className="mt-8 text-xs leading-relaxed text-muted">
        {IS_DEMO_MODE
          ? "Development preview with fictional data. The password is checked on the server and never stored in your browser."
          : "Private dashboard for the Nexai owner account. You stay signed in on this device until you sign out."}
      </p>
    </AuthLayout>
  );
}

async function SignInFormFromParams({ searchParams }: { searchParams: PageProps<"/sign-in">["searchParams"] }) {
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const next = safeNextPath(one(params.next));
  const reason = parseSignInReason(one(params.reason));
  if (IS_DEMO_MODE) return <DemoSignInForm next={next} reason={reason} configured={getDemoAccessPassword() !== null} />;
  if (LIVE_CONFIGURATION_MISSING) {
    return <p role="alert" className="rounded-xl border border-[#fbdca4] bg-[#fff6e5] p-4 text-sm text-[#6b3a00]">Sign-in is unavailable: the dashboard database isn&rsquo;t configured yet.</p>;
  }
  return <SignInForm next={next} reason={reason} configured={getOwnerEmail() !== null && getLoginThrottleSecret() !== null} />;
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
