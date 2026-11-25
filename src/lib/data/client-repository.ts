import type { ActivityEvent, Client, ClientInput } from "@/lib/types/domain";

/**
 * The contract every client data source must satisfy.
 *
 * Two implementations exist:
 *  - demoClientStore (demo mode): fictional data in this browser only;
 *  - live mode: Server Actions in src/lib/actions/clients.ts, running as the
 *    signed-in user so Row Level Security decides which clients they can
 *    access. A client id supplied by the browser is never proof of access.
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
