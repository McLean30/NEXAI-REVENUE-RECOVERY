import { describe, expect, it } from "vitest";
import { activityFromAuditRow, clientFromRow, clientInputToRow } from "@/lib/data/client-mapper";
import { DEMO_CLIENTS } from "@/lib/demo/seed";
import type { NrrAuditEventRow, NrrClientRow } from "@/lib/types/database";

describe("database mapping", () => {
  it("round-trips a client through the nrr_clients row shape", () => {
    const client = DEMO_CLIENTS[0];
    const row: NrrClientRow = {
      id: client.id,
      ...clientInputToRow(client),
      status: client.status,
      status_before_archive: null,
      archived_at: null,
      created_by: null,
      created_at: client.createdAt,
      updated_at: client.updatedAt,
    };
    expect(clientFromRow(row)).toEqual(client);
  });

  it("never writes status through the generic update mapping", () => {
    expect(clientInputToRow(DEMO_CLIENTS[0])).not.toHaveProperty("status");
  });

  it("maps unknown industries to Other and numeric strings to numbers", () => {
    const row = { ...clientInputToRow(DEMO_CLIENTS[1]), id: "x", industry: "Space tourism", commission_rate: "5.00" } as unknown as NrrClientRow;
    const mapped = clientFromRow(row);
    expect(mapped.industry).toBe("Other");
    expect(mapped.commissionRate).toBe(5);
  });

  it("maps audit rows to activity events", () => {
    const row: NrrAuditEventRow = {
      id: 7, occurred_at: "2026-11-25T10:00:00Z", actor_id: "u", actor_name: "Kim", client_id: "c",
      entity: "client", entity_id: "c", action: "client_archived", summary: "Client archived.", changes: {},
    };
    expect(activityFromAuditRow(row)).toEqual({
      id: "7", clientId: "c", type: "client_archived", summary: "Client archived.", actor: "Kim", occurredAt: "2026-11-25T10:00:00Z",
    });
    expect(activityFromAuditRow({ ...row, action: "client_status_changed" }).type).toBe("status_changed");
  });
});
