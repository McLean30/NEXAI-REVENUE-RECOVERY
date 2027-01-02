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

// ============================================================ SMS and combined strategies
import { STRATEGIES, nextDailyRun, strategiesFor, strategyOf, strategySettings, strategySteps } from "@/lib/followups/templates";
import { checkSmsBody } from "@/lib/sms/compose";
import { analyseSms } from "@/lib/sms/segments";

describe("strategies", () => {
  const E = "Clyde Boilers <office@clyde.test>", M = "Clyde Boilers mobile";
  it("email only: Day 4 email, Day 8 email", () => {
    expect(strategySteps("email", "completed_service", E, M).map((s) => [s.channel, s.delay_days, s.sender_identity])).toEqual([["email", 4, E], ["email", 8, E]]);
    expect(strategySettings("email")).toMatchObject({ max_attempts: 2, timing: "from_original", strategy: "email" });
  });
  it("email then SMS: Day 4 email, Day 8 SMS from the client's registered phone", () => {
    const s = strategySteps("combined", "completed_service", E, M);
    expect(s.map((x) => [x.channel, x.delay_days, x.sender_identity, x.subject === null])).toEqual([["email", 4, E, false], ["sms", 8, M, true]]);
    // The Day 4 email isn't the last message, so it keeps the first-follow-up wording (no "won't follow up again").
    expect(s[0].body).not.toMatch(/won't follow up again/);
  });
  it("SMS only: one Day 4 text and no further contact", () => {
    expect(strategySteps("sms", "quote", E, M).map((x) => [x.channel, x.delay_days])).toEqual([["sms", 4]]);
    expect(strategySettings("sms").max_attempts).toBe(1);
  });
  it("an email original offers email or email-then-SMS; an SMS original offers SMS", () => {
    expect(strategiesFor("email_campaign")).toEqual(["email", "combined"]);
    expect(strategiesFor("sms_campaign")).toEqual(["sms"]);
    expect(STRATEGIES.combined.origin).toBe("email_campaign");
  });
  it("recognises what a sequence's steps amount to (existing sequences are never relabelled by force)", () => {
    expect(strategyOf([{ channel: "email" }, { channel: "email" }])).toBe("email");
    expect(strategyOf([{ channel: "email" }, { channel: "sms" }])).toBe("combined");
    expect(strategyOf([{ channel: "sms" }])).toBe("sms");
    expect(strategyOf([{ channel: "sms" }, { channel: "email" }])).toBe("custom");
  });
});

describe("SMS follow-up text", () => {
  const now = new Date("2027-01-05T12:00:00Z");
  const opt = { expectedClientId: CID, expectedCustomerId: KID, kind: "follow_up" as const, now };
  it("every default text fits one part even with a long business name and service (30 characters each)", () => {
    const long = ctx({ business_name: "Glasgow Heating Solutions Ltd.", history: { type: "completed_service", description: "annual gas boiler safety check", date: "2026-01-10", source_id: "job:1" } });
    const r = renderPersonalised(strategySteps("sms", "completed_service", "", "m")[0].body, long, opt);
    expect(r.ok && analyseSms(r.text).segments).toBe(1);
  });
  it("every default text names the business, has working STOP wording and passes the SMS checks", () => {
    for (const basis of ["completed_service", "quote", "first_name"]) {
      const body = strategySteps("sms", basis, "", "m")[0].body;
      const c = checkSmsBody(body, "Clyde Boilers");
      expect(c.canSubmit, basis).toBe(true);
      expect(body).toMatch(/\{\{business_name\}\}/);
      expect(body).toMatch(/Reply STOP to opt out\.$/);
      expect(historyUseProblem(body, basis)).toBeNull();
    }
  });
  it("renders a short, natural text from recorded facts only (one part, GSM-7)", () => {
    const r = renderPersonalised(strategySteps("combined", "completed_service", "", "m")[1].body, ctx(), opt);
    expect(r.ok && r.text).toBe("Hi Ailsa, Clyde Boilers here. Shall we book your next annual boiler service? Just reply to this text. Reply STOP to opt out.");
    const a = analyseSms(r.ok ? r.text : "");
    expect([a.encoding, a.segments]).toEqual(["GSM-7", 1]);
  });
  it("a customer without the history the text needs is held, never sent generic text", () => {
    const r = renderPersonalised(strategySteps("sms", "completed_service", "", "m")[0].body, ctx({ history: null, ok: false, missing: ["history"], reason: "No completed service recorded." }), opt);
    expect(r.ok).toBe(false);
  });
  it("counts Unicode: an emoji or curly quote makes the text UCS-2 with fewer characters per part", () => {
    const plain = analyseSms("x".repeat(160));
    const uni = analyseSms(`${"x".repeat(70)}\u2019`);   // 71 characters: over the 70 that fit in one Unicode part
    expect([plain.segments, plain.encoding]).toEqual([1, "GSM-7"]);
    expect([uni.segments, uni.encoding]).toEqual([2, "UCS-2"]);
    expect(checkSmsBody("Hi {first_name}, it\u2019s {business_name}. Reply STOP to opt out.", "Clyde Boilers").problems.map((p) => p.code)).toContain("unicode");
  });
  it("is refused without the business name or STOP wording", () => {
    const codes = checkSmsBody("Hi {{first_name}}, just checking in. Reply if you want it.", "Clyde Boilers").problems.map((p) => p.code);
    expect(codes).toEqual(expect.arrayContaining(["no_client_name", "no_opt_out"]));
  });
});

describe("once-daily scheduler", () => {
  it("a step due at 08:00 is sent at the 10:00 run that day; one due at 11:00 waits for tomorrow's run", () => {
    expect(nextDailyRun(new Date("2027-01-05T08:00:00Z"), 10, 20, 9)?.toISOString()).toBe("2027-01-05T10:00:00.000Z");
    expect(nextDailyRun(new Date("2027-01-05T11:00:00Z"), 10, 20, 9)?.toISOString()).toBe("2027-01-06T10:00:00.000Z");
  });
  it("uses UK time (10:00 BST is 09:00 UTC in summer)", () => {
    expect(nextDailyRun(new Date("2027-07-05T07:00:00Z"), 10, 20, 9)?.toISOString()).toBe("2027-07-05T09:00:00.000Z");
  });
  it("never schedules a run inside the sequence's quiet hours", () => {
    expect(nextDailyRun(new Date("2027-01-05T08:00:00Z"), 10, 8, 12)).toBeNull();
  });
  it("the breakdown shows texts accepted, delivered to the handset and not sent for lack of SMS permission", () => {
    const b = followupBreakdown({ steps: 2, quiet: { start: 20, end: 9 }, audience: { eligible: 3, excluded: 0, reasons: {} },
      enrolments: [
        { status: "completed", nextStep: 3, nextDueAt: null, stopReason: "All steps sent", heldReason: null },
        { status: "stopped", nextStep: 2, nextDueAt: null, stopReason: "Not eligible for SMS (no recorded SMS marketing permission): the SMS step isn't sent, and nothing is sent in its place", heldReason: null },
        { status: "stopped", nextStep: 2, nextDueAt: null, stopReason: "Customer responded (email)", heldReason: null }],
      attempts: [{ stepNo: 1, status: "accepted", channel: "email" }, { stepNo: 1, status: "accepted", channel: "email" }, { stepNo: 1, status: "accepted", channel: "email" },
        { stepNo: 2, status: "accepted", channel: "sms", deliveryStatus: "delivered" }] }, new Date("2027-01-20T12:00:00Z"));
    expect(b).toMatchObject({ emailSent: 3, smsSent: 1, smsDelivered: 1, smsNotEligible: 1, responded: 1, completed: 1, stopped: 2 });
  });
});
