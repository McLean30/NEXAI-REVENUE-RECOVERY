import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { AccountSkeleton, LiveAccount } from "@/components/layout/live-account";
import { Skeleton } from "@/components/ui/misc";
import { IS_LIVE_MODE, IS_STAGING, LIVE_CONFIGURATION_MISSING, STAGING_DATABASE_PROBLEM } from "@/lib/config";
import { StagingBanner } from "@/components/layout/staging-banner";
import { ConfigurationRequired } from "@/components/layout/configuration-required";
import { getStaffAccess, requireStaff } from "@/lib/auth/staff";
import { DemoClientDataProvider } from "@/lib/data/client-data";
import { requireDemoSession } from "@/lib/auth/demo-gate";
import { DemoAccount } from "@/components/layout/demo-account";

/**
 * Dashboard layout. LIVE mode (default): every page is wrapped in a staff gate:
 * the session is verified with Supabase Auth and the user must be active
 * Revenue Recovery staff. (Pages that load data also re-check, and RLS
 * enforces access in the database.) DEMO mode (NRR_DEMO_MODE=true only):
 * fictional browser data behind a shared demo password.
 */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  if (!IS_LIVE_MODE) {
    // Password-only demo: fictional browser data, gated by a demo session.
    return (
      <AppShell mode="demo" account={<DemoAccount />}>
        <Suspense fallback={<PageSkeleton />}>
          <DemoGate>
            <DemoClientDataProvider>{children}</DemoClientDataProvider>
          </DemoGate>
        </Suspense>
      </AppShell>
    );
  }
  if (LIVE_CONFIGURATION_MISSING) return <ConfigurationRequired problem={STAGING_DATABASE_PROBLEM} />;
  return (
    <AppShell
      mode="live"
      account={
        <Suspense fallback={<AccountSkeleton />}>
          <AccountFromSession />
        </Suspense>
      }
    >
      <Suspense fallback={<PageSkeleton />}>
        <StaffGate>
          {IS_STAGING ? <StagingBanner /> : null}
          {children}
        </StaffGate>
      </Suspense>
    </AppShell>
  );
}

async function DemoGate({ children }: { children: ReactNode }) {
  await requireDemoSession();
  return <>{children}</>;
}

async function StaffGate({ children }: { children: ReactNode }) {
  await requireStaff();
  return <>{children}</>;
}

async function AccountFromSession() {
  const access = await getStaffAccess();
  if (access.status !== "staff") return null;
  const { fullName, email, role } = access.staff;
  return <LiveAccount account={{ fullName, email, role }} />;
}

function PageSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <Skeleton className="mb-3 h-8 w-64" />
      <Skeleton className="mb-8 h-4 w-96 max-w-full" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Skeleton className="h-32 rounded-2xl" />
        <Skeleton className="h-32 rounded-2xl" />
        <Skeleton className="h-32 rounded-2xl" />
      </div>
    </div>
  );
}
