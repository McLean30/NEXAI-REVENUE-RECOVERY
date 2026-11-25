import { DEMO_ACTIVITY, DEMO_CLIENTS } from "@/lib/demo/seed";
import { CLIENT_STATUS_LABELS, type ActivityEvent, type ActivityType, type Client, type ClientInput } from "@/lib/types/domain";
import { ClientNotFoundError, type ClientDataSnapshot, type ClientRepository } from "./client-repository";

/**
 * DEMO-ONLY client store.
 *
 * - Holds FICTIONAL client records in memory, in this browser tab.
 * - Persists changes to this browser's `localStorage` so they survive a page
 *   refresh. Nothing is sent to any server or database.
 * - "Reset demo data" restores the original fictional dataset.
 *
 * localStorage is NOT secure storage. Real client data must only be stored in
 * the Supabase database introduced in Milestone 2.
 */

export const DEMO_STORAGE_KEY = "nexai-rr:demo-data:v1";
const DEMO_ACTOR = "Nexai Demo User";

interface PersistedState {
  version: 1;
  clients: Client[];
  activity: ActivityEvent[];
}

export interface DemoStoreOptions {
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** Artificial delay so the UI's saving states are exercised. */
  latencyMs?: number;
  now?: () => Date;
  newId?: () => string;
}

export interface DemoClientStore extends ClientRepository {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ClientDataSnapshot;
  getServerSnapshot(): ClientDataSnapshot;
  reset(): void;
}

const SERVER_SNAPSHOT: ClientDataSnapshot = { ready: false, clients: [], activity: [] };

function seedState(): PersistedState {
  return { version: 1, clients: structuredClone(DEMO_CLIENTS), activity: structuredClone(DEMO_ACTIVITY) };
}

function isPersistedState(value: unknown): value is PersistedState {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<PersistedState>;
  return v.version === 1 && Array.isArray(v.clients) && Array.isArray(v.activity);
}

export function createDemoClientStore(options: DemoStoreOptions = {}): DemoClientStore {
  const storage = options.storage ?? null;
  const latency = options.latencyMs ?? 0;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? (() => `demo-${crypto.randomUUID()}`);

  const listeners = new Set<() => void>();
  let state: PersistedState | null = null;
  let snapshot: ClientDataSnapshot = SERVER_SNAPSHOT;

  function load(): PersistedState {
    if (state) return state;
    let loaded: PersistedState | null = null;
    try {
      const raw = storage?.getItem(DEMO_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (isPersistedState(parsed)) loaded = parsed;
      }
    } catch {
      // Corrupt or inaccessible storage: fall back to the seed data.
    }
    state = loaded ?? seedState();
    snapshot = { ready: true, clients: state.clients, activity: state.activity };
    return state;
  }

  function commit(next: PersistedState) {
    state = next;
    snapshot = { ready: true, clients: next.clients, activity: next.activity };
    try {
      storage?.setItem(DEMO_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked (e.g. private browsing): changes stay in memory only.
    }
    listeners.forEach((l) => l());
  }

  const wait = () => (latency > 0 ? new Promise((r) => setTimeout(r, latency)) : Promise.resolve());

  function event(clientId: string, type: ActivityType, summary: string, at: string): ActivityEvent {
    return { id: newId(), clientId, type, summary, actor: DEMO_ACTOR, occurredAt: at };
  }

  function findOrThrow(current: PersistedState, id: string): Client {
    const client = current.clients.find((c) => c.id === id);
    if (!client) throw new ClientNotFoundError(id);
    return client;
  }

  function replace(current: PersistedState, updated: Client, events: ActivityEvent[]): PersistedState {
    return {
      ...current,
      clients: current.clients.map((c) => (c.id === updated.id ? updated : c)),
      activity: [...events, ...current.activity],
    };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getSnapshot() {
      load();
      return snapshot;
    },

    getServerSnapshot() {
      return SERVER_SNAPSHOT;
    },

    reset() {
      try {
        storage?.removeItem(DEMO_STORAGE_KEY);
      } catch {
        // ignore
      }
      commit(seedState());
    },

    async create(input: ClientInput) {
      await wait();
      const current = load();
      const at = now().toISOString();
      const client: Client = {
        ...input,
        id: newId(),
        status: input.status === "archived" ? "prospect" : input.status,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        statusBeforeArchive: null,
      };
      commit({
        ...current,
        clients: [client, ...current.clients],
        activity: [event(client.id, "client_created", `Client added as ${CLIENT_STATUS_LABELS[client.status].toLowerCase()}.`, at), ...current.activity],
      });
      return client;
    },

    async update(id: string, input: ClientInput) {
      await wait();
      const current = load();
      const existing = findOrThrow(current, id);
      const at = now().toISOString();
      // Archiving/restoring is only possible through archive()/restore().
      const status = existing.status === "archived" ? "archived" : input.status === "archived" ? existing.status : input.status;
      const updated: Client = { ...existing, ...input, status, updatedAt: at };
      const events = [event(id, "client_updated", "Client details updated.", at)];
      if (status !== existing.status) {
        events.unshift(
          event(id, "status_changed", `Status changed from ${CLIENT_STATUS_LABELS[existing.status]} to ${CLIENT_STATUS_LABELS[status]}.`, at),
        );
      }
      commit(replace(current, updated, events));
      return updated;
    },

    async archive(id: string) {
      await wait();
      const current = load();
      const existing = findOrThrow(current, id);
      if (existing.status === "archived") return existing;
      const at = now().toISOString();
      const updated: Client = { ...existing, status: "archived", statusBeforeArchive: existing.status, archivedAt: at, updatedAt: at };
      commit(replace(current, updated, [event(id, "client_archived", "Client archived. Records are kept and can be restored.", at)]));
      return updated;
    },

    async restore(id: string) {
      await wait();
      const current = load();
      const existing = findOrThrow(current, id);
      if (existing.status !== "archived") return existing;
      const at = now().toISOString();
      const status = existing.statusBeforeArchive ?? "paused";
      const updated: Client = { ...existing, status, statusBeforeArchive: null, archivedAt: null, updatedAt: at };
      commit(replace(current, updated, [event(id, "client_restored", `Client restored as ${CLIENT_STATUS_LABELS[status].toLowerCase()}.`, at)]));
      return updated;
    },
  };
}

function browserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The single demo store used by the running application. */
export const demoClientStore: DemoClientStore = createDemoClientStore({
  storage: browserStorage(),
  latencyMs: 350,
});
