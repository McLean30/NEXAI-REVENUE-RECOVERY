"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { ActivityEvent, Campaign, Client, ClientInput, ClientPerformance, Priority } from "@/lib/types/domain";
import { DEMO_CAMPAIGNS, DEMO_PERFORMANCE, DEMO_PRIORITIES } from "@/lib/demo/seed";
import { archiveClientAction, createClientAction, restoreClientAction, updateClientAction } from "@/lib/actions/clients";
import type { ClientActionResult } from "@/lib/actions/result";
import { SIGN_IN_PATH } from "@/lib/auth/paths";
import type { ClientRepository } from "./client-repository";
import type { ClientSummary } from "@/lib/clients/metrics";
import { demoClientStore } from "./demo-client-store";

export interface ClientDataValue {
  mode: "demo" | "live";
  /** False while data is loading (skeletons are shown). */
  ready: boolean;
  clients: Client[];
  activity: ActivityEvent[];
  /** Demo: fictional data. Live: saved campaign drafts (performance and priorities stay empty). */
  campaigns: Campaign[];
  performance: ClientPerformance[];
  priorities: Priority[];
  repository: ClientRepository;
  canEdit: boolean;
  /** Live only: owner/admin may permanently delete a client. */
  canDelete?: boolean;
  /** Live only: per-client figures from saved replies and sales, used instead of the demo calculation. */
  summaries?: Record<string, ClientSummary>;
}

const ClientDataContext = createContext<ClientDataValue | null>(null);

export function useClientData(): ClientDataValue {
  const value = useContext(ClientDataContext);
  if (!value) throw new Error("useClientData must be used inside a client data provider");
  return value;
}

/* ----------------------------------------------------------------- demo */

/** Fictional data in this browser's localStorage. Never touches Supabase. */
export function DemoClientDataProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore(demoClientStore.subscribe, demoClientStore.getSnapshot, demoClientStore.getServerSnapshot);
  const value = useMemo<ClientDataValue>(
    () => ({
      mode: "demo",
      ready: snapshot.ready,
      clients: snapshot.clients,
      activity: snapshot.activity,
      campaigns: DEMO_CAMPAIGNS,
      performance: DEMO_PERFORMANCE,
      priorities: DEMO_PRIORITIES,
      repository: demoClientStore,
      canEdit: true,
    }),
    [snapshot],
  );
  return <ClientDataContext value={value}>{children}</ClientDataContext>;
}

/* ----------------------------------------------------------------- live */

export class ActionError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "ActionError";
  }
}

function unwrap(result: ClientActionResult): Client {
  if (result.ok) return result.client;
  if (result.code === "unauthenticated" && typeof window !== "undefined") {
    // Deliberately a full page load: it discards pages Next.js keeps mounted in
    // memory, which may still hold client data from the ended session.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`${SIGN_IN_PATH}?reason=expired&next=${encodeURIComponent(window.location.pathname)}`);
  }
  throw new ActionError(result.message, result.code);
}

interface LiveProps {
  clients?: Client[];
  campaigns?: Campaign[];
  summaries?: Record<string, ClientSummary>;
  activity?: ActivityEvent[];
  canEdit?: boolean;
  canDelete?: boolean;
  loading?: boolean;
  children: ReactNode;
}

/** Real Supabase data, loaded on the server and changed through Server Actions. */
const NO_CAMPAIGNS: Campaign[] = [];
const NO_SUMMARIES: Record<string, ClientSummary> = {};

export function LiveClientDataProvider({ clients = [], activity = [], campaigns = NO_CAMPAIGNS, summaries = NO_SUMMARIES, canEdit = false, canDelete = false, loading = false, children }: LiveProps) {
  const router = useRouter();
  const repository = useMemo<ClientRepository>(
    () => ({
      async create(input: ClientInput) {
        return unwrap(await createClientAction(input));
      },
      async update(id: string, input: ClientInput) {
        return unwrap(await updateClientAction(id, input));
      },
      async archive(id: string) {
        const c = unwrap(await archiveClientAction(id));
        router.refresh();
        return c;
      },
      async restore(id: string) {
        const c = unwrap(await restoreClientAction(id));
        router.refresh();
        return c;
      },
    }),
    [router],
  );
  const value = useMemo<ClientDataValue>(
    () => ({ mode: "live", ready: !loading, clients, activity, campaigns, performance: [], priorities: [], repository, canEdit, canDelete, summaries }),
    [loading, clients, activity, campaigns, summaries, repository, canEdit, canDelete],
  );
  return <ClientDataContext value={value}>{children}</ClientDataContext>;
}
