import "server-only";
import type { ReactNode } from "react";
import { canDeleteClients, canEditClients, requireStaff } from "@/lib/auth/staff";
import { LiveClientDataProvider } from "@/lib/data/client-data";
import { getClient, listClientActivity, listClients } from "@/lib/data/supabase-clients";
import { listLiveCampaigns, listLiveReplies, listRevenueEntries } from "@/lib/data/workflow";
import { campaignsForClientPages, liveClientSummaries } from "@/lib/data/live-overview";
import { getLedgerTotals } from "@/lib/data/revenue-source";

/** Saved campaigns, replies and sales, summarised for the client pages. RLS limits them to clients the user may see. */
async function workflowFigures(clientId?: string) {
  const [campaigns, replies, revenue, ledger] = await Promise.all([listLiveCampaigns(), listLiveReplies(), listRevenueEntries(), getLedgerTotals().catch(() => "not_ready" as const)]);
  const only = <T extends { clientId: string }>(l: T[]) => (clientId ? l.filter((x) => x.clientId === clientId) : l);
  return {
    campaigns: campaignsForClientPages(only(campaigns), only(replies)),
    summaries: liveClientSummaries(only(campaigns), only(replies), only(revenue), ledger === "not_ready" ? null : only(ledger)),
  };
}

/*
 * Server Components that load live Supabase data for a page and hand it to
 * the (unchanged) client components through LiveClientDataProvider.
 * Each one verifies staff access itself before reading anything.
 */

export async function LiveAllClients({ children }: { children: ReactNode }) {
  const staff = await requireStaff();
  const [clients, figures] = await Promise.all([listClients(), workflowFigures()]);
  return (
    <LiveClientDataProvider clients={clients} campaigns={figures.campaigns} summaries={figures.summaries} canEdit={canEditClients(staff.role)}>
      {children}
    </LiveClientDataProvider>
  );
}

export async function LiveOneClient({ clientId, withActivity = false, children }: { clientId: string; withActivity?: boolean; children: ReactNode }) {
  const staff = await requireStaff();
  const [client, activity, figures] = await Promise.all([
    getClient(clientId), withActivity ? listClientActivity(clientId) : Promise.resolve([]), workflowFigures(clientId),
  ]);
  return (
    <LiveClientDataProvider
      clients={client ? [client] : []} activity={activity} campaigns={figures.campaigns} summaries={figures.summaries} canEdit={canEditClients(staff.role)}
      canDelete={canDeleteClients(staff.role)}
    >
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
