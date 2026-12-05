import { describe, expect, it } from "vitest";
import { nexaiDigitalContacts } from "./fixtures/nexai-digital";
import { suggestSegments } from "@/lib/segmentation/engine";
import {
  brevoFolderName, brevoListName, defaultSkippedOverlaps, readAudienceState, uniqueRecipients, writeAudienceState,
} from "@/lib/segmentation/audience";
import { buildNrr05Body, parseNrr05Response } from "@/lib/integrations/nrr05-audience-sync";

/*
 * Phase 6 follow-up: segment counts reconciled against the 200 unique
 * fictional Nexai Digital customers, and the NRR 05 Brevo audience-sync
 * helpers (recipient list, list naming, request and response contract).
 */

const TODAY = "2026-12-05";

/** Independent recount straight from the raw fixture values (no engine code). */
function rawCounts() {
  const norm = (v: string) => v.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
  const by = new Map<string, Set<string>>();
  let multi = 0, missing = 0;
  for (const c of nexaiDigitalContacts()) {
    const vals = [...new Set((c.service ?? "").split(/[;|]/).map(norm).filter(Boolean))];
    if (vals.length === 0) missing += 1;
    if (vals.length > 1) multi += 1;
    for (const v of vals) by.set(v, (by.get(v) ?? new Set()).add(c.id));
  }
  return { by, multi, missing };
}

describe("segment counts against the 200 fictional customers", () => {
  const contacts = nexaiDigitalContacts();
  const result = suggestSegments(contacts, { today: TODAY });
  const size = (name: string) => result.suggestions.find((s) => s.name === name)!.memberIds.length;

  it("has 200 unique customers (ids and stored values)", () => {
    expect(contacts).toHaveLength(200);
    expect(new Set(contacts.map((c) => c.id)).size).toBe(200);
    expect(result.reconciliation.unique).toBe(200);
  });

  it("each group size matches an independent recount of the raw records", () => {
    const raw = rawCounts();
    expect(size("Professional Website customers")).toBe(raw.by.get("professional website")!.size);
    expect(size("Custom Business Software customers")).toBe(raw.by.get("custom business software")!.size);
    expect(size("AI Agents & Automation customers")).toBe(raw.by.get("ai agents and automation")!.size);
    expect(size("Other Digital Services customers")).toBe(raw.by.get("other digital services")!.size);
    expect(size("Customers with more than one service")).toBe(raw.multi);
    expect(size("Service information missing")).toBe(raw.missing);
    expect([74, 50, 43, 35, 6, 4]).toEqual([
      size("Professional Website customers"), size("Custom Business Software customers"), size("AI Agents & Automation customers"),
      size("Other Digital Services customers"), size("Customers with more than one service"), size("Service information missing"),
    ]);
  });

  it("explains exactly why the group sizes add up to more than 200", () => {
    const r = result.reconciliation;
    expect(r).toMatchObject({ unique: 200, singleValue: 190, multiValue: 6, missing: 4, groupedOnce: 194, groupedMoreThanOnce: 6, ungrouped: 0 });
    // 74 + 50 + 43 + 35 + 6 + 4 = 212: the 6 multi-service customers are each counted 3 times (two services + the "more than one" group).
    expect(r.sumOfGroups).toBe(212);
    expect(r.extraCounts).toBe(12);
    expect(r.groupedOnce + r.groupedMoreThanOnce + r.ungrouped).toBe(r.unique);
    expect(r.combinations).toEqual([
      { keys: expect.any(Array), names: expect.arrayContaining(["Professional Website customers", "AI Agents & Automation customers", "Customers with more than one service"]), count: 4 },
      { keys: expect.any(Array), names: expect.arrayContaining(["Professional Website customers", "Custom Business Software customers", "Customers with more than one service"]), count: 2 },
    ]);
    expect(r.combinations.reduce((t, c) => t + c.count, 0)).toBe(r.groupedMoreThanOnce);
  });

  it("every customer is in at least one group, and the union is exactly the 200", () => {
    const union = new Set(result.suggestions.flatMap((s) => s.memberIds));
    expect(union.size).toBe(200);
  });

  it("eligibility counts are per person and independent of group overlaps", () => {
    const eligible = contacts.filter((c) => c.bucket === "eligible").length;
    const suppressed = contacts.filter((c) => c.bucket === "suppressed").length;
    // Summing groups would double-count the multi-service customers; the per-group counts still never include a suppressed person as eligible.
    for (const s of result.suggestions) {
      const members = contacts.filter((c) => s.memberIds.includes(c.id));
      expect(s.counts.eligible).toBe(members.filter((c) => c.bucket === "eligible").length);
      expect(s.counts.suppressed).toBe(members.filter((c) => c.bucket === "suppressed").length);
      expect(s.counts.total).toBe(s.counts.eligible + s.counts.unverified + s.counts.ineligible + s.counts.suppressed);
    }
    expect(eligible + suppressed).toBeLessThan(200);
  });

  it("reports a database with nothing to group honestly", () => {
    const blank = contacts.slice(0, 5).map((c) => ({ ...c, service: null }));
    const r = suggestSegments(blank, { today: TODAY }).reconciliation;
    expect(r).toMatchObject({ unique: 5, missing: 5, groupedOnce: 5, groupedMoreThanOnce: 0, extraCounts: 0, combinations: [] });
  });
});

describe("audience recipients", () => {
  it("keeps one entry per address, drops malformed ones and never adds anyone", () => {
    const r = uniqueRecipients([
      { email: " Ann@Example.TEST ", first_name: " Ann ", last_name: "Lee" },
      { email: "ann@example.test", first_name: "A", last_name: null },
      { email: "not-an-email", first_name: "X", last_name: null },
      { email: "bob@example.test", first_name: "Bob\u0007", last_name: "" },
    ]);
    expect(r).toEqual({
      recipients: [{ email: "ann@example.test", first_name: "Ann", last_name: "Lee" }, { email: "bob@example.test", first_name: "Bob", last_name: null }],
      duplicates: 1, invalid: 1,
    });
  });

  it("names one Brevo folder per client and one list per campaign", () => {
    const a = brevoListName({ businessName: "Nexai | Digital", campaignName: "Website refresh", segmentName: "Website customers", campaignId: "33333333-3333-4333-8333-333333333333" });
    const b = brevoListName({ businessName: "Nexai | Digital", campaignName: "Website refresh", segmentName: "Website customers", campaignId: "44444444-4444-4444-8444-444444444444" });
    expect(a).toBe("NRR | Nexai Digital | Website refresh | Website customers | 33333333");
    expect(a).not.toBe(b);
    expect(brevoFolderName("Other Client Ltd")).toBe("NRR | Other Client Ltd");
    expect(brevoListName({ businessName: "x".repeat(200), campaignName: "y".repeat(200), segmentName: "z".repeat(200), campaignId: "33333333-3333-4333-8333-333333333333" }).length).toBeLessThanOrEqual(150);
  });

  it("by default leaves out overlaps with campaigns that already have a Brevo list or draft", () => {
    expect(defaultSkippedOverlaps([
      { campaignId: "a", campaignName: "A", hasBrevoDraft: true, hasSyncedAudience: false, total: 1, eligible: 1 },
      { campaignId: "b", campaignName: "B", hasBrevoDraft: false, hasSyncedAudience: true, total: 1, eligible: 1 },
      { campaignId: "c", campaignName: "C", hasBrevoDraft: false, hasSyncedAudience: false, total: 1, eligible: 1 },
    ])).toEqual(["a", "b"]);
  });

  it("stores the CSV export and the Brevo sync side by side, ids and counts only", () => {
    const s = readAudienceState({ csv_export: { exported_at: "2026-12-05T10:00:00Z", recipients: 2 }, brevo_sync: { list_id: 7, list_name: "L" } });
    expect(s.csvExport?.recipients).toBe(2);
    expect(s.brevoSync?.list_id).toBe(7);
    expect(writeAudienceState({ ...s, csvExport: null })).toEqual({ brevo_sync: { list_id: 7, list_name: "L" } });
    expect(readAudienceState(null)).toEqual({ csvExport: null, brevoSync: null });
    expect(readAudienceState({ brevo_sync: { list_id: "7" } }).brevoSync).toBeNull();
  });
});

describe("NRR 05 contract", () => {
  const base = { syncId: "sync-1", listName: "NRR | C | Camp | Seg | 33333333", folderName: "NRR | C", clientId: "c", campaignId: "k", segmentId: "s", recipients: [{ email: "a@example.test", first_name: "A", last_name: null }] };

  it("builds a Brevo-import-shaped body with fixed no-send instructions", () => {
    expect(buildNrr05Body({ ...base, brevoListId: null })).toEqual({
      contract: "nrr05.audience_sync.v1", sync_id: "sync-1", list_action: "create_list", brevo_list_id: null,
      list_name: base.listName, folder_name: "NRR | C", client_id: "c", campaign_id: "k", segment_id: "s", contact_count: 1,
      contacts: [{ email: "a@example.test", attributes: { FIRSTNAME: "A", LASTNAME: "" } }],
      send_emails: false, schedule_emails: false, modify_campaigns: false,
    });
    expect(buildNrr05Body({ ...base, brevoListId: 9 })).toMatchObject({ list_action: "replace_list", brevo_list_id: 9 });
  });

  it("accepts only a confirmed list for this request", () => {
    const exp = { syncId: "sync-1", brevoListId: null };
    expect(parseNrr05Response('{"ok":true,"sync_id":"sync-1","brevo_list_id":12,"contacts_received":1}', exp)).toEqual({ ok: true, value: { brevoListId: 12, listName: null, contactsReceived: 1 } });
    expect(parseNrr05Response('{"ok":true,"brevo_list_id":"12"}', exp)).toMatchObject({ ok: true, value: { brevoListId: 12 } });
    expect(parseNrr05Response('{"ok":true}', exp)).toMatchObject({ ok: false, code: "missing_fields", missing: ["brevo_list_id"] });
    expect(parseNrr05Response('{"ok":false,"brevo_list_id":12}', exp)).toMatchObject({ ok: false, code: "missing_fields" });
    expect(parseNrr05Response('{"ok":true,"sync_id":"other","brevo_list_id":12}', exp)).toMatchObject({ ok: false, code: "missing_fields" });
    expect(parseNrr05Response('{"ok":true,"brevo_list_id":13}', { syncId: "sync-1", brevoListId: 12 })).toMatchObject({ ok: false, code: "missing_fields" });
    expect(parseNrr05Response("Accepted", exp)).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseNrr05Response("", exp)).toMatchObject({ ok: false, code: "empty_response" });
  });
});
