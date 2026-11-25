import "server-only";
import type { ReactNode } from "react";
import { canEditClients, requireStaff } from "@/lib/auth/staff";
import { LiveClientDataProvider } from "@/lib/data/client-data";
import { getClient, listClientActivity, listClients } from "@/lib/data/supabase-clients";

/*
 * Server Components that load live Supabase data for a page and hand it to
 * the (unchanged) client components through LiveClientDataProvider.
 * Each one verifies staff access itself before reading anything.
 */

export async function LiveAllClients({ children }: { children: ReactNode }) {
  const staff = await requireStaff();
  const clients = await listClients();
  return (
    <LiveClientDataProvider clients={clients} canEdit={canEditClients(staff.role)}>
      {children}
    </LiveClientDataProvider>
  );
}

export async function LiveOneClient({ clientId, withActivity = false, children }: { clientId: string; withActivity?: boolean; children: ReactNode }) {
  const staff = await requireStaff();
  const [client, activity] = await Promise.all([getClient(clientId), withActivity ? listClientActivity(clientId) : Promise.resolve([])]);
  return (
    <LiveClientDataProvider clients={client ? [client] : []} activity={activity} canEdit={canEditClients(staff.role)}>
      {children}
    </LiveClientDataProvider>
  );
}

export async function LiveNoClients({ children }: { children: ReactNode }) {
  const staff = await requireStaff();
  return <LiveClientDataProvider canEdit={canEditClients(staff.role)}>{children}</LiveClientDataProvider>;
}

/** Suspense fallback: renders the page's own loading skeletons. */
export function LiveLoading({ children }: { children: ReactNode }) {
  return <LiveClientDataProvider loading>{children}</LiveClientDataProvider>;
}
