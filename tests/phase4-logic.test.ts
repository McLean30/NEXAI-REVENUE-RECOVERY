import { describe, expect, it } from "vitest";
import {
  attributionContext, isCountedSale, NOT_TRACKED, recoveryReport, revenueAttributionTotals, saleAttribution, salesForLead,
} from "@/lib/attribution/attribution";
import { matchCustomer } from "@/lib/attribution/customer-match";
import { buildLeadTimeline, findDuplicateReply, replyFingerprint } from "@/lib/replies/lead-timeline";
import { contactName, validateLeadActivity } from "@/lib/replies/lead-types";
import { inboundFromRow, leadActivityFromRow, leadContactFromRow, marketingState } from "@/lib/data/lead-mappers";
import { replyFromRow, revenueFromRow, hasPhase4Columns, type ReplyRow, type RevenueEntry, type RevenueRow } from "@/lib/data/workflow-mappers";
import { calculateCommissionPence } from "@/lib/commission";
import type { DemoReplyRecord } from "@/lib/data/demo-reply-store";

/*
 * Phase 4 pure logic: attribution, customer matching, lead history, duplicate
 * detection, lead actions and the Phase 4 row mappers. Fictional data only.
 */

const CLIENT = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const CAMPAIGN = "33333333-3333-4333-8333-333333333333";
const REPLY = "44444444-4444-4444-8444-444444444444";
const CONTACT = "55555555-5555-4555-8555-555555555555";

function reply(over: Partial<DemoReplyRecord> = {}): DemoReplyRecord {
  return {
    id: REPLY, clientId: CLIENT, clientName: "Fictional Plumbing", campaignName: "Winter Service", targetSegment: null,
    replyText: "Yes please, I'd like a service.", status: "awaiting_review", note: "",
    analysis: { category: "interested", summary: "Interested.", recommended_action: "Call them.", requires_human: true, stop_followups: true, warnings: [] },
    history: [{ status: "awaiting_review", at: "2026-11-01T10:00:00.000Z" }],
    createdAt: "2026-11-01T10:00:00.000Z", updatedAt: "2026-11-01T10:00:00.000Z",
    ...over,
  } as DemoReplyRecord;
}

function sale(over: Partial<RevenueEntry> = {}): RevenueEntry {
  const pence = over.saleAmountPence ?? 100_000;
  const rate = over.commissionRate ?? 10;
  return {
    id: "s1", clientId: CLIENT, clientName: "Fictional Plumbing", replyId: null, description: "Boiler service", saleDate: "2026-11-05",
    saleAmountPence: pence, commissionRate: rate, commissionPence: calculateCommissionPence(pence, rate), paymentStatus: "verified",
    dueDate: null, paidAt: null, notes: "", createdAt: "2026-11-05T10:00:00.000Z",
    ...over,
  };
}

describe("sale attribution", () => {
  const ctx = attributionContext(
    [reply({ contactId: CONTACT, campaignId: CAMPAIGN })],
    [{ id: CAMPAIGN, name: "Winter Service" }],
    [{ id: CONTACT, name: "Alex Example" }],
  );

  it("shows Not linked for an unattributed (historical) sale", () => {
    const a = saleAttribution(sale(), ctx);
    expect(a.customer.state).toBe("not_linked");
    expect(a.campaign.label).toBe("Not linked");
    expect(a.reply.state).toBe("not_linked");
    expect(a.campaignAttributed).toBe(false);
  });

  it("inherits customer and campaign through the linked reply", () => {
    const a = saleAttribution(sale({ replyId: REPLY }), ctx);
    expect(a.customer).toEqual({ state: "via_reply", id: CONTACT, label: "Alex Example" });
    expect(a.campaign).toMatchObject({ state: "via_reply", label: "Winter Service" });
    expect(a.campaignAttributed).toBe(true);
  });

  it("prefers the sale's own links", () => {
    const a = saleAttribution(sale({ replyId: REPLY, campaignId: CAMPAIGN, contactId: CONTACT }), ctx);
    expect(a.customer.state).toBe("linked");
    expect(a.campaign.state).toBe("linked");
  });

  it("never treats a typed campaign name as a link", () => {
    const named = attributionContext([reply({ campaignId: null })], [{ id: CAMPAIGN, name: "Winter Service" }], []);
    expect(saleAttribution(sale({ replyId: REPLY }), named).campaignAttributed).toBe(false);
  });

  it("labels links it can't resolve without guessing", () => {
    const a = saleAttribution(sale({ replyId: "gone", contactId: "unknown" }), attributionContext([], [], []));
    expect(a.reply.label).toMatch(/archived or not loaded/);
    expect(a.customer.label).toBe("Linked customer");
  });
});

describe("revenue totals", () => {
  const ctx = attributionContext([reply({ campaignId: CAMPAIGN })], [{ id: CAMPAIGN, name: "Winter" }], []);
  const entries = [
    sale({ id: "a", replyId: REPLY, saleAmountPence: 123_455, commissionRate: 7.5 }),
    sale({ id: "b", saleAmountPence: 48_000, commissionRate: 10, paymentStatus: "paid" }),
    sale({ id: "c", saleAmountPence: 10_010, commissionRate: 12.5, paymentStatus: "pending_verification" }),
    sale({ id: "d", saleAmountPence: 50_000, paymentStatus: "cancelled" }),
    sale({ id: "e", saleAmountPence: 20_000, paymentStatus: "invoiced", campaignId: CAMPAIGN }),
  ];

  it("counts verified, invoiced and paid only, using the stored commission", () => {
    const t = revenueAttributionTotals(entries, ctx);
    expect(t.verifiedSalesPence).toBe(123_455 + 48_000 + 20_000);
    expect(t.commissionEarnedPence).toBe(calculateCommissionPence(123_455, 7.5) + 4_800 + 2_000);
    expect(calculateCommissionPence(123_455, 7.5)).toBe(9_259);
    expect(t.commissionPaidPence).toBe(4_800);
    expect(t.commissionOutstandingPence).toBe(9_259 + 2_000);
    expect(t.pendingVerification).toBe(1);
  });

  it("splits attributed and unattributed revenue", () => {
    const t = revenueAttributionTotals(entries, ctx);
    expect(t.campaignAttributedPence).toBe(123_455 + 20_000);
    expect(t.unattributedPence).toBe(48_000);
    expect(t.campaignAttributedSales).toBe(2);
    expect(t.unattributedSales).toBe(1);
  });

  it("knows which statuses count", () => {
    expect(isCountedSale({ paymentStatus: "pending_verification" })).toBe(false);
    expect(isCountedSale({ paymentStatus: "cancelled" })).toBe(false);
    expect(isCountedSale({ paymentStatus: "invoiced" })).toBe(true);
  });

  it("finds sales for a lead by reply or by the same customer", () => {
    const list = [sale({ id: "x", replyId: REPLY }), sale({ id: "y", contactId: CONTACT }), sale({ id: "z" })];
    expect(salesForLead(list, { id: REPLY, contactId: CONTACT }).map((s) => s.id)).toEqual(["x", "y"]);
    expect(salesForLead(list, { id: "other", contactId: null }).map((s) => s.id)).toEqual([]);
  });
});

describe("recovery report", () => {
  it("counts recorded facts and lists what isn't available", () => {
    const replies = [
      reply({ id: "r1" }),
      reply({ id: "r2", status: "contact_required" }),
      reply({ id: "r3", status: "appointment_booked", analysis: { ...reply().analysis, category: "not_interested" } }),
      reply({
        id: "r4", status: "customer_contacted", activities: [
          { id: "a1", replyId: "r4", kind: "appointment_booked", occurredAt: "2026-11-02T10:00:00Z", scheduledFor: null, summary: "Booked", voidedAt: null, voidReason: null, createdAt: "2026-11-02T10:00:00Z" },
          { id: "a2", replyId: "r4", kind: "appointment_booked", occurredAt: "2026-11-02T11:00:00Z", scheduledFor: null, summary: "Dup", voidedAt: "2026-11-02T12:00:00Z", voidReason: "Duplicate", createdAt: "2026-11-02T11:00:00Z" },
        ],
      }),
    ];
    const r = recoveryReport(replies, [], attributionContext([], [], []));
    expect(r.repliesAnalysed).toBe(4);
    expect(r.interestedLeads).toBe(3);
    expect(r.interestedAwaitingReview).toBe(1);
    expect(r.leadsAwaitingContact).toBe(1);
    expect(r.appointmentsRecorded).toBe(2);
    // r1..r3 have no activities array, so actions are unknown.
    expect(r.appointmentActions).toBeNull();
    expect(r.unavailable).toBe(NOT_TRACKED);
    expect(NOT_TRACKED.map((n) => n.label)).toEqual(["Open rate", "Click rate", "Conversion rate", "Return on investment"]);
  });

  it("counts appointment actions when actions are known, ignoring voided ones", () => {
    const r = recoveryReport([
      reply({ activities: [{ id: "a", replyId: REPLY, kind: "appointment_booked", occurredAt: "2026-11-02T10:00:00Z", scheduledFor: null, summary: "Booked", voidedAt: null, voidReason: null, createdAt: "2026-11-02T10:00:00Z" }] }),
      reply({ id: "r2", activities: [] }),
    ], [], attributionContext([], [], []));
    expect(r.appointmentActions).toBe(1);
    expect(r.appointmentsRecorded).toBe(1);
  });

  it("is all zeros with no data (nothing invented)", () => {
    const r = recoveryReport([], [], attributionContext([], [], []));
    expect(r.repliesAnalysed).toBe(0);
    expect(r.revenue.verifiedSalesPence).toBe(0);
    expect(r.appointmentActions).toBe(0);
  });
});

describe("customer matching", () => {
  const contacts = [
    { id: "c1", email: "alex@example.test", phone: "07700 900001", customerReference: "CUST-1", name: "Alex Example" },
    { id: "c2", email: "sam@example.test", phone: "+44 7700 900002", customerReference: "CUST-2", name: "Sam Example" },
    { id: "c3", email: null, phone: null, customerReference: null, name: "Alex Sample" },
  ];

  it("matches exactly on email, phone or reference", () => {
    expect(matchCustomer("ALEX@example.test", contacts)).toMatchObject({ kind: "exact", on: "email", contact: { id: "c1" } });
    expect(matchCustomer("07700900002", contacts)).toMatchObject({ kind: "exact", on: "phone", contact: { id: "c2" } });
    expect(matchCustomer("cust-1", contacts)).toMatchObject({ kind: "exact", on: "reference", contact: { id: "c1" } });
  });

  it("only suggests on a name, never matches", () => {
    const m = matchCustomer("alex", contacts);
    expect(m.kind).toBe("suggestions");
    expect(m.kind === "suggestions" && m.contacts.map((c) => c.id)).toEqual(["c1", "c3"]);
  });

  it("returns none for unknown or too-short queries", () => {
    expect(matchCustomer("nobody@example.test", contacts).kind).toBe("none");
    expect(matchCustomer("a", contacts).kind).toBe("none");
  });

  it("names customers without inventing details", () => {
    expect(contactName({ name: null, customerReference: null, email: null, phone: null })).toBe("Unnamed customer");
    expect(contactName({ name: null, customerReference: "R1", email: null, phone: null })).toBe("Customer R1");
  });
});

describe("lead history and duplicates", () => {
  it("orders recorded facts by time and marks voided actions", () => {
    const t = buildLeadTimeline(reply({
      receivedAt: "2026-11-01T09:00:00.000Z", source: "manual",
      history: [{ status: "awaiting_review", at: "2026-11-01T10:00:00.000Z" }, { status: "contact_required", at: "2026-11-01T12:00:00.000Z" }],
      contactId: CONTACT, contactLinkedAt: "2026-11-01T11:00:00.000Z",
      activities: [{ id: "a", replyId: REPLY, kind: "phone_call", occurredAt: "2026-11-01T13:00:00.000Z", scheduledFor: null, summary: "Left a message", voidedAt: "2026-11-01T14:00:00.000Z", voidReason: "Wrong lead", createdAt: "2026-11-01T13:00:00.000Z" }],
      note: "x", noteSavedAt: "2026-11-01T15:00:00.000Z",
    }));
    expect(t.map((e) => e.kind)).toEqual(["received", "analysed", "contact_linked", "status", "action", "note"]);
    expect(t[0].title).toMatch(/date entered by you/);
    expect(t[4].voided).toEqual({ at: "2026-11-01T14:00:00.000Z", reason: "Wrong lead" });
  });

  it("omits the reply date when it isn't known", () => {
    expect(buildLeadTimeline(reply()).map((e) => e.kind)).toEqual(["analysed"]);
  });

  it("detects the same text for the same client only", () => {
    const list = [reply()];
    expect(findDuplicateReply(list, CLIENT, "  yes PLEASE, i'd like a service ")).toBe(list[0]);
    expect(findDuplicateReply(list, OTHER, "Yes please, I'd like a service.")).toBeNull();
    expect(findDuplicateReply(list, CLIENT, "Not now, thanks.")).toBeNull();
    expect(replyFingerprint("!!!")).toBe("");
  });
});

describe("lead action validation", () => {
  const now = Date.parse("2026-11-10T12:00:00Z");
  const ok = { kind: "phone_call" as const, occurredAt: "2026-11-10T11:00:00Z", scheduledFor: null, summary: "Called the customer." };
  it("accepts a valid action", () => expect(validateLeadActivity(ok, now)).toBeNull());
  it("refuses the future, short summaries and unknown kinds", () => {
    expect(validateLeadActivity({ ...ok, occurredAt: "2026-11-10T13:00:00Z" }, now)).toMatch(/future/);
    expect(validateLeadActivity({ ...ok, summary: "x" }, now)).toMatch(/few words/);
    expect(validateLeadActivity({ ...ok, kind: "email_blast" as never }, now)).toMatch(/Choose/);
  });
  it("only lets appointments carry an appointment time", () => {
    expect(validateLeadActivity({ ...ok, scheduledFor: "2026-12-01T09:00:00Z" }, now)).toMatch(/Only an appointment/);
    expect(validateLeadActivity({ ...ok, kind: "appointment_booked", scheduledFor: "2026-12-01T09:00:00Z" }, now)).toBeNull();
  });
});

describe("Phase 4 mappers", () => {
  it("suppression always wins over eligibility", () => {
    expect(marketingState("verified_eligible", "unsubscribed", false)).toBe("unsubscribed");
    expect(marketingState("verified_eligible", "do_not_contact", false)).toBe("suppressed");
    expect(marketingState("verified_eligible", null, true)).toBe("not_eligible");
    expect(marketingState("verified_eligible", null, false)).toBe("eligible");
    expect(marketingState("unknown", null, null)).toBe("unknown");
  });

  it("maps a contact without inventing missing details", () => {
    const c = leadContactFromRow({
      id: CONTACT, client_id: CLIENT, email: null, phone: null, first_name: "  ", last_name: null, customer_reference: null, customer_type: null,
      previous_service: null, previous_category: null, last_purchase_date: null, eligibility_status: "verified_eligible", followups_stopped: false, opt_out_exercised: false,
    }, "unsubscribed");
    expect(c.name).toBeNull();
    expect(c.email).toBeNull();
    expect(c.marketing).toBe("unsubscribed");
  });

  it("drops unknown action kinds and normalises inbound matches", () => {
    expect(leadActivityFromRow({ id: "a", reply_id: REPLY, kind: "sms_blast", occurred_at: "", scheduled_for: null, summary: "", voided_at: null, void_reason: null, created_at: "" })).toBeNull();
    const m = inboundFromRow({ id: "m", client_id: null, received_at: "2026-11-01T00:00:00Z", subject: null, excerpt: "Hi", redactions: 1, contact_id: null, campaign_id: null, contact_match: "weird", campaign_match: "subject", status: "x", purge_after: "2026-12-01T00:00:00Z" });
    expect(m.contactMatch).toBe("none");
    expect(m.campaignMatch).toBe("subject");
    expect(m.status).toBe("pending_review");
  });

  it("reads Phase 4 reply and sale columns only when present", () => {
    const base = {
      id: REPLY, client_id: CLIENT, campaign_name: "Winter", target_segment: null, reply_text: "Hi", category: "interested", summary: "s",
      recommended_action: "a", warnings: [], lead_status: "awaiting_review", note: "", status_history: [], created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z", campaign_id: null,
    } as unknown as ReplyRow;
    const before = replyFromRow(base, "Fictional");
    expect(hasPhase4Columns(base)).toBe(false);
    expect(before.contactId).toBeUndefined();
    const after = replyFromRow({ ...base, source: "manual", contact_id: CONTACT, received_at: null, contact_linked_at: "2026-11-02T00:00:00Z" } as ReplyRow, "Fictional");
    expect(after.contactId).toBe(CONTACT);
    expect(after.source).toBe("manual");

    const row = {
      id: "s", client_id: CLIENT, reply_id: null, description: "d", sale_date: "2026-11-01", sale_amount_pence: "1000", commission_rate: "10",
      commission_pence: "100", payment_status: "verified", due_date: null, paid_at: null, notes: "", created_at: "2026-11-01T00:00:00Z",
    } as RevenueRow;
    expect(revenueFromRow(row, "F").verifiedAt).toBeUndefined();
    expect(revenueFromRow({ ...row, contact_id: null, campaign_id: null, verified_at: null }, "F").verifiedAt).toBeNull();
  });
});
