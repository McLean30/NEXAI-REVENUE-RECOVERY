import { beforeEach, describe, expect, it } from "vitest";
import { createDemoClientStore, DEMO_STORAGE_KEY, type DemoClientStore } from "@/lib/data/demo-client-store";
import { ClientNotFoundError } from "@/lib/data/client-repository";
import { DEMO_CLIENTS, DEMO_CLIENT_IDS } from "@/lib/demo/seed";
import type { ClientInput } from "@/lib/types/domain";

const input: ClientInput = {
  businessName: "Fernbrook Florists",
  industry: "Retail",
  contactName: "Jo Fern",
  contactEmail: "jo@fernbrook.example",
  contactPhone: "",
  websiteUrl: "",
  businessDescription: "",
  servicesOffered: ["Bouquets"],
  approxDatabaseSize: 300,
  commissionRate: 6,
  status: "prospect",
  internalNotes: "",
};

let store: DemoClientStore;
let ids = 0;
const fixedNow = () => new Date("2026-11-25T12:00:00.000Z");

beforeEach(() => {
  window.localStorage.clear();
  ids = 0;
  store = createDemoClientStore({ storage: window.localStorage, now: fixedNow, newId: () => `test-${++ids}` });
});

describe("demo client store", () => {
  it("starts from the fictional seed data, never server data", () => {
    expect(store.getServerSnapshot().ready).toBe(false);
    const snap = store.getSnapshot();
    expect(snap.ready).toBe(true);
    expect(snap.clients).toHaveLength(DEMO_CLIENTS.length);
  });

  it("returns a stable snapshot between changes", () => {
    expect(store.getSnapshot()).toBe(store.getSnapshot());
  });

  it("adds a client, logs activity and persists to localStorage", async () => {
    let notified = 0;
    store.subscribe(() => notified++);
    const created = await store.create(input);
    expect(created).toMatchObject({ id: "test-1", businessName: "Fernbrook Florists", createdAt: "2026-11-25T12:00:00.000Z", archivedAt: null });
    expect(store.getSnapshot().clients[0].id).toBe("test-1");
    expect(store.getSnapshot().activity[0]).toMatchObject({ clientId: "test-1", type: "client_created" });
    expect(notified).toBe(1);

    const persisted = JSON.parse(window.localStorage.getItem(DEMO_STORAGE_KEY)!);
    expect(persisted.clients[0].businessName).toBe("Fernbrook Florists");

    // A fresh store (e.g. after a page refresh) reads the persisted data.
    const reloaded = createDemoClientStore({ storage: window.localStorage });
    expect(reloaded.getSnapshot().clients.some((c) => c.id === "test-1")).toBe(true);
  });

  it("edits a client and records a status change", async () => {
    const updated = await store.update(DEMO_CLIENT_IDS.lumen, { ...DEMO_CLIENTS[3], status: "onboarding", internalNotes: "Proposal sent" });
    expect(updated.status).toBe("onboarding");
    expect(updated.internalNotes).toBe("Proposal sent");
    const types = store.getSnapshot().activity.slice(0, 2).map((a) => a.type);
    expect(types).toEqual(["status_changed", "client_updated"]);
  });

  it("cannot archive or unarchive through a plain edit", async () => {
    const a = await store.update(DEMO_CLIENT_IDS.abc, { ...DEMO_CLIENTS[0], status: "archived" });
    expect(a.status).toBe("active");
    const k = await store.update(DEMO_CLIENT_IDS.kestrel, { ...DEMO_CLIENTS[4], status: "active" });
    expect(k.status).toBe("archived");
  });

  it("archives without deleting, then restores the previous status", async () => {
    const archived = await store.archive(DEMO_CLIENT_IDS.abc);
    expect(archived).toMatchObject({ status: "archived", statusBeforeArchive: "active", archivedAt: "2026-11-25T12:00:00.000Z" });
    expect(store.getSnapshot().clients).toHaveLength(DEMO_CLIENTS.length);

    const restored = await store.restore(DEMO_CLIENT_IDS.abc);
    expect(restored).toMatchObject({ status: "active", statusBeforeArchive: null, archivedAt: null });
    const types = store.getSnapshot().activity.slice(0, 2).map((a) => a.type);
    expect(types).toEqual(["client_restored", "client_archived"]);
  });

  it("throws a clear error for unknown clients", async () => {
    await expect(store.update("missing", input)).rejects.toBeInstanceOf(ClientNotFoundError);
    await expect(store.archive("missing")).rejects.toBeInstanceOf(ClientNotFoundError);
  });

  it("resets to the original seed data", async () => {
    await store.create(input);
    store.reset();
    expect(store.getSnapshot().clients).toHaveLength(DEMO_CLIENTS.length);
    expect(store.getSnapshot().clients.some((c) => c.id === "test-1")).toBe(false);
  });

  it("falls back to seed data when stored data is corrupt", () => {
    window.localStorage.setItem(DEMO_STORAGE_KEY, "{not json");
    const s = createDemoClientStore({ storage: window.localStorage });
    expect(s.getSnapshot().clients).toHaveLength(DEMO_CLIENTS.length);
  });

  it("keeps working in memory when storage is unavailable", async () => {
    const s = createDemoClientStore({ storage: null, newId: () => "mem-1" });
    await s.create(input);
    expect(s.getSnapshot().clients[0].id).toBe("mem-1");
  });

  it("never mutates the seed constants", async () => {
    const before = JSON.stringify(DEMO_CLIENTS);
    await store.update(DEMO_CLIENT_IDS.abc, { ...DEMO_CLIENTS[0], businessName: "Changed" });
    await store.archive(DEMO_CLIENT_IDS.brightside);
    expect(JSON.stringify(DEMO_CLIENTS)).toBe(before);
  });
});
