import { describe, expect, it } from "vitest";
import { clientFromRows, clientInputToRow, primaryContactFromInput } from "@/lib/data/client-mapper";
import { DEMO_CLIENTS } from "@/lib/demo/seed";
import type { ClientRow, ClientContactRow } from "@/lib/types/database";

describe("database mapping", () => {
  it("round-trips a client through database row shapes", () => {
    const client = DEMO_CLIENTS[0];
    const row: ClientRow = {
      id: client.id,
      ...clientInputToRow(client),
      status_before_archive: null,
      archived_at: null,
      created_by: null,
      created_at: client.createdAt,
      updated_at: client.updatedAt,
    };
    const contact: ClientContactRow = {
      id: "contact-1",
      role_title: null,
      created_at: client.createdAt,
      updated_at: client.updatedAt,
      ...primaryContactFromInput(client, client.id),
    } as ClientContactRow;
    expect(clientFromRows(row, contact)).toEqual(client);
  });

  it("maps unknown industries to Other and numeric strings to numbers", () => {
    const row = { ...clientInputToRow(DEMO_CLIENTS[1]), industry: "Space tourism", commission_rate: "5.00" as unknown as number } as ClientRow;
    const mapped = clientFromRows(row, null);
    expect(mapped.industry).toBe("Other");
    expect(mapped.commissionRate).toBe(5);
    expect(mapped.contactName).toBe("");
  });
});
