"use client";

import { useSyncExternalStore } from "react";
import { demoClientStore } from "./demo-client-store";
import type { ClientDataSnapshot } from "./client-repository";

/**
 * Read client data. During server rendering and the first hydration pass this
 * returns `{ ready: false }` (render skeletons), then switches to the browser's
 * demo data without a hydration mismatch.
 */
export function useClientData(): ClientDataSnapshot {
  return useSyncExternalStore(
    demoClientStore.subscribe,
    demoClientStore.getSnapshot,
    demoClientStore.getServerSnapshot,
  );
}

/** The repository the UI should call for mutations. */
export const clientRepository = demoClientStore;
