import { describe, expect, it } from "vitest";
import { defaultFollowupSteps, followupBreakdown, inQuietHours, nextPermittedTime, registeredSenderIdentity, DEFAULT_SETTINGS } from "@/lib/followups/templates";
import { historyUseProblem, renderPersonalised, type VerifiedContext } from "@/lib/personalisation/render";
import { campaignStatusLabel, LIVE_DRAFT_STATUS_LABEL } from "@/components/campaigns/demo-campaign-studio";
import { senderAddress } from "@/lib/live/dispatch";

const CID = "11111111-1111-4111-8111-111111111111";
const KID = "22222222-2222-4222-8222-222222222222";
const ctx = (o: Partial<VerifiedContext> = {}): VerifiedContext => ({ ok: true, missing: [], client_id: CID, customer_id: KID, business_name: "Clyde Boilers", first_name: "Ailsa", basis: "completed_service",
  history: { type: "completed_service", description: "annual boiler service", date: "2026-01-10", source_id: "job:1" }, source_id: "job:1", ...o } as VerifiedContext);

describe("default follow-up strategy", () => {
  it("is two email follow-ups on Day 4 and Day 8 after the original send, at most 2", () => {
    const steps = defaultFollowupSteps("completed_service", "Clyde Boilers <office@clyde.test>");
    expect(steps.map((s) => [s.step_no, s.channel, s.delay_days])).toEqual([[1, "email", 4], [2, "email", 8]]);
    expect(DEFAULT_SETTINGS).toMatchObject({ timing: "from_original", max_attempts: 2, quiet_start_hour: 20, quiet_end_hour: 9 });
    expect(steps.every((s) => s.sender_identity === "Clyde Boilers <office@clyde.test>")).toBe(true);
  });
  it("keeps the original campaign's personalisation basis, so history templates pass the history check", () => {
    for (const basis of ["completed_service", "quote"]) {
      for (const s of defaultFollowupSteps(basis, "x@y.test")) expect(historyUseProblem(`${s.subject}\n${s.body}`, basis)).toBeNull();
    }
    expect(defaultFollowupSteps("first_name", "x@y.test").map((s) => s.body).join(" ")).not.toMatch(/history|previous_service/);
  });
  it("renders the exact text from verified facts, and never invents a missing one", () => {
    const [s1, s2] = defaultFollowupSteps("completed_service", "x@y.test");
    const now = new Date("2027-01-05T12:00:00Z");
    const r1 = renderPersonalised(s1.body, ctx(), { expectedClientId: CID, expectedCustomerId: KID, kind: "follow_up", now });
    expect(r1).toMatchObject({ ok: true });
    expect(r1.ok && r1.text).toMatch(/^Hi Ailsa,\n\nI just wanted to follow up on my last email\. As we completed your annual boiler service last January, we wanted to check/);
    const r2 = renderPersonalised(s2.body, ctx(), { expectedClientId: CID, expectedCustomerId: KID, kind: "follow_up", now });
    expect(r2.ok && r2.text).toMatch(/One last quick check about annual boiler service:/);
    const missing = renderPersonalised(s1.body, ctx({ history: null }), { expectedClientId: CID, expectedCustomerId: KID, kind: "follow_up", now });
    expect(missing.ok).toBe(false);
  });
  it("a step without any history placeholder is refused for a history-based campaign", () => {
    expect(historyUseProblem("Hi {{first_name}},\n\nThis is the internal follow-up delivery test.", "completed_service")).toMatch(/doesn't mention it/);
  });
  it("uses the client's registered sender only", () => {
    expect(registeredSenderIdentity({ name: "Clyde Boilers", email: "office@clyde.test" })).toBe("Clyde Boilers <office@clyde.test>");
    expect(registeredSenderIdentity({ name: "Clyde Boilers", email: null })).toBeNull();
    expect(senderAddress("Nexai Digital <Info@Nexai-Digital.test>")).toBe("info@nexai-digital.test");
    expect(senderAddress("office@clyde.test")).toBe("office@clyde.test");
  });
});

describe("quiet hours", () => {
  it("defers a step due in UK quiet hours to the next permitted hour", () => {
    // Day 4 after an original sent at 20:20 UK time lands in quiet hours (20:00–09:00): deferred to 09:00.
    const due = new Date("2027-01-05T20:20:52Z");
    expect(inQuietHours(due, 20, 9)).toBe(true);
    expect(nextPermittedTime(due, 20, 9).toISOString()).toBe("2027-01-06T09:00:00.000Z");
    const summer = new Date("2027-07-05T07:30:00Z"); // 08:30 BST
    expect(nextPermittedTime(summer, 20, 9).toISOString()).toBe("2027-07-05T08:00:00.000Z");
    expect(nextPermittedTime(new Date("2027-01-05T12:00:00Z"), 20, 9).toISOString()).toBe("2027-01-05T12:00:00.000Z");
  });
});

describe("follow-up breakdown", () => {
  const now = new Date("2027-01-09T12:00:00Z");
  it("counts each customer once by where they stand", () => {
    const b = followupBreakdown({
      steps: 2, quiet: { start: 20, end: 9 },
      audience: { eligible: 6, excluded: 4, reasons: { "Responded (email or SMS)": 1, "Contact protection: suppressed": 1, "Not eligible for email (first step)": 2 } },
      enrolments: [
        { status: "pending", nextStep: 1, nextDueAt: "2027-01-10T09:00:00Z", stopReason: null, heldReason: null },
        { status: "due", nextStep: 2, nextDueAt: "2027-01-09T09:00:00Z", stopReason: null, heldReason: null },
        { status: "held", nextStep: 1, nextDueAt: "2027-01-05T09:00:00Z", stopReason: null, heldReason: "Emailed by another campaign" },
        { status: "stopped", nextStep: 2, nextDueAt: null, stopReason: "Customer responded by email", heldReason: null },
        { status: "stopped", nextStep: 1, nextDueAt: null, stopReason: "Opted out or suppressed", heldReason: null },
        { status: "completed", nextStep: 3, nextDueAt: null, stopReason: "All steps sent", heldReason: null },
      ],
      attempts: [{ stepNo: 1, status: "accepted" }, { stepNo: 1, status: "accepted" }, { stepNo: 1, status: "accepted" }, { stepNo: 2, status: "accepted" }, { stepNo: 1, status: "uncertain" }],
    }, now);
    expect(b).toMatchObject({ originalRecipients: 10, responded: 2, optedOut: 2, excludedOther: 2, eligible: 6, waiting: 1, dueNow: 1, held: 1,
      firstSent: 3, finalSent: 1, failedOrUncertain: 1, completed: 1, stopped: 2, nextScheduled: "2027-01-10T09:00:00Z" });
  });
  it("during quiet hours nothing is due now: it waits for the window", () => {
    const b = followupBreakdown({ steps: 2, quiet: { start: 20, end: 9 }, audience: null,
      enrolments: [{ status: "pending", nextStep: 1, nextDueAt: "2027-01-09T21:00:00Z", stopReason: null, heldReason: null }], attempts: [] }, new Date("2027-01-09T22:00:00Z"));
    expect([b.dueNow, b.waitingQuietHours]).toEqual([0, 1]);
  });
});

describe("campaign status wording", () => {
  it("never calls a sent individual campaign a draft", () => {
    expect(campaignStatusLabel(true, "sent")).toEqual({ label: "SENT", tone: "teal" });
    expect(campaignStatusLabel(true, "uncertain").label).toBe("SEND OUTCOME TO CHECK");
    expect(campaignStatusLabel(true, null).label).toBe(LIVE_DRAFT_STATUS_LABEL);
    expect(campaignStatusLabel(false, "sent").label).toMatch(/^DEMO DRAFT/);
  });
});
