import type { ActivityEvent, Client, ClientInput } from "@/lib/types/domain";

/**
 * The contract every client data source must satisfy.
 *
 * Milestone 1 provides `demoClientRepository` (browser-only, fictional data).
 * Milestone 2 will add a Supabase implementation that runs on the SERVER
 * (Server Actions / Route Handlers) using the signed-in user's session, with
 * Row Level Security enforcing which clients that user can access. The UI
 * must never treat a client id supplied by the browser as proof of access.
 */
export interface ClientRepository {
  create(input: ClientInput): Promise<Client>;
  update(id: string, input: ClientInput): Promise<Client>;
  /** Soft-archive. Records are never hard-deleted by default. */
  archive(id: string): Promise<Client>;
  restore(id: string): Promise<Client>;
}

export interface ClientDataSnapshot {
  /** False until browser storage has been read (shows loading skeletons). */
  ready: boolean;
  clients: Client[];
  activity: ActivityEvent[];
}

export class ClientNotFoundError extends Error {
  constructor(id: string) {
    super(`Client ${id} was not found`);
    this.name = "ClientNotFoundError";
  }
}
