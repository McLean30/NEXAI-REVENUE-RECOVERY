/**
 * Follow-up defaults and the dashboard breakdown (pure functions, shared by the
 * editor, the sequence page and tests).
 *
 * Default strategy for a new email sequence: the original is Day 0, the first
 * follow-up Day 4 and the final follow-up Day 8, all counted from the original
 * send. Follow-ups keep the original campaign's personalisation basis, so the
 * default text for a history-based campaign uses the same verified history
 * placeholders (never invented facts; a customer without them is held).
 *
 * Three strategies are offered as editable defaults (the original campaign is
 * always its own, separately approved send on Day 0):
 *   - email only: Day 4 email, Day 8 email
 *   - email then SMS: Day 4 email, Day 8 SMS (only to customers with their own SMS permission)
 *   - SMS only (an SMS original): one Day 4 SMS, no further contact
 */

export type FollowupBasis = "completed_service" | "quote" | "first_name";
export type FollowupStrategy = "email" | "combined" | "sms";
export interface DefaultStep { step_no: number; channel: "email" | "sms"; delay_days: number; subject: string | null; body: string; sender_identity: string }

export const DEFAULT_TIMING = "from_original" as const;
export const DEFAULT_STEP_DAYS = [4, 8] as const;
export const DEFAULT_SETTINGS = { expiry_days: 30, quiet_start_hour: 20, quiet_end_hour: 9, max_attempts: 2, min_gap_hours: 48, timing: DEFAULT_TIMING };

const TEMPLATES: Record<FollowupBasis, [{ subject: string; body: string }, { subject: string; body: string }]> = {
  completed_service: [
    { subject: "Following up from {{business_name}}",
      body: "Hi {{first_name}},\n\nI just wanted to follow up on my last email. As {{history_sentence}}, we wanted to check whether you'd like any help with it this year.\n\nSimply reply to this email and we'll get back to you.\n\nKind regards,\n{{business_name}}" },
    { subject: "One last check from {{business_name}}",
      body: "Hi {{first_name}},\n\nOne last quick check about {{previous_service}}: if you'd like us to help again, just reply to this email and we'll arrange it.\n\nIf now isn't the right time, no problem, and we won't follow up again about this.\n\nKind regards,\n{{business_name}}" },
  ],
  quote: [
    { subject: "Your quotation from {{business_name}}",
      body: "Hi {{first_name}},\n\nI just wanted to follow up on my last email. As {{history_sentence}}, we wanted to check whether you had any questions or would like to go ahead.\n\nSimply reply to this email and we'll get back to you.\n\nKind regards,\n{{business_name}}" },
    { subject: "One last check about your quotation",
      body: "Hi {{first_name}},\n\nOne last quick check about the quotation for {{history_description}}: if you'd like to go ahead or talk it through, just reply to this email.\n\nIf now isn't the right time, no problem, and we won't follow up again about this.\n\nKind regards,\n{{business_name}}" },
  ],
  first_name: [
    { subject: "Following up from {{business_name}}",
      body: "Hi {{first_name}},\n\nI just wanted to follow up on my last email in case it was missed. If you'd like any help, simply reply to this email and we'll get back to you.\n\nKind regards,\n{{business_name}}" },
    { subject: "One last check from {{business_name}}",
      body: "Hi {{first_name}},\n\nOne last quick check: if you'd like us to help, just reply to this email.\n\nIf now isn't the right time, no problem, and we won't follow up again about this.\n\nKind regards,\n{{business_name}}" },
  ],
};

/** Short, natural texts: they identify the business, use only recorded facts and end with STOP wording the inbound STOP handling recognises. */
const SMS_TEMPLATES: Record<FollowupBasis, string> = {
  completed_service: "Hi {{first_name}}, it's {{business_name}}. Just checking in about your {{previous_service}}: reply to this text if you'd like us to book it. Reply STOP to opt out.",
  quote: "Hi {{first_name}}, it's {{business_name}} about your quotation for {{history_description}}. Any questions, or happy to go ahead? Just reply. Reply STOP to opt out.",
  first_name: "Hi {{first_name}}, it's {{business_name}}. Just checking you saw our last message: reply to this text if we can help. Reply STOP to opt out.",
};

export const STRATEGIES: Record<FollowupStrategy, { label: string; summary: string; origin: "email_campaign" | "sms_campaign"; plan: ["email" | "sms", number][] }> = {
  email: { label: "Email only", summary: "Day 0 original email, Day 4 email, Day 8 email", origin: "email_campaign", plan: [["email", 4], ["email", 8]] },
  combined: { label: "Email, then SMS", summary: "Day 0 original email, Day 4 email, Day 8 SMS (only customers with SMS permission)", origin: "email_campaign", plan: [["email", 4], ["sms", 8]] },
  sms: { label: "SMS only", summary: "Day 0 original text, Day 4 text, no further contact", origin: "sms_campaign", plan: [["sms", 4]] },
};

/** The strategies that fit an original campaign: an email original can be followed by email or email-then-SMS; an SMS original by SMS. */
export function strategiesFor(originKind: "email_campaign" | "sms_campaign"): FollowupStrategy[] {
  return originKind === "sms_campaign" ? ["sms"] : ["email", "combined"];
}

/** The default steps of a strategy for the original campaign's basis (editable before approval). */
export function strategySteps(strategy: FollowupStrategy, basis: string | null | undefined, emailSender: string, smsSender: string): DefaultStep[] {
  const b = basisOf(basis);
  let emails = 0;
  return STRATEGIES[strategy].plan.map(([channel, day], i) => {
    if (channel === "sms") return { step_no: i + 1, channel, delay_days: day, subject: null, body: SMS_TEMPLATES[b], sender_identity: smsSender };
    const t = TEMPLATES[b][Math.min(emails++, 1)];
    // In "email, then SMS" the Day 4 email isn't the last message, so it keeps the first-follow-up wording.
    return { step_no: i + 1, channel, delay_days: day, subject: t.subject, body: t.body, sender_identity: emailSender };
  });
}

/** The settings a strategy starts with (the maximum follow-ups matches its steps). */
export function strategySettings(strategy: FollowupStrategy) {
  return { ...DEFAULT_SETTINGS, max_attempts: STRATEGIES[strategy].plan.length, strategy };
}

/** The strategy a sequence's steps amount to (what it is, whatever it was created as). */
export function strategyOf(steps: { channel: string }[]): FollowupStrategy | "custom" {
  const ch = steps.map((s) => s.channel).join(",");
  if (ch && steps.every((s) => s.channel === "email")) return "email";
  if (ch && steps.every((s) => s.channel === "sms")) return "sms";
  if (ch === "email,sms") return "combined";
  return "custom";
}

export function basisOf(b: string | null | undefined): FollowupBasis {
  return b === "completed_service" || b === "quote" ? b : "first_name";
}

/** The default two email steps (Day 4 and Day 8 after the original send) for the original campaign's basis. */
export function defaultFollowupSteps(basis: string | null | undefined, senderIdentity: string): DefaultStep[] {
  return TEMPLATES[basisOf(basis)].map((t, i) => ({ step_no: i + 1, channel: "email" as const, delay_days: DEFAULT_STEP_DAYS[i], subject: t.subject, body: t.body, sender_identity: senderIdentity }));
}

/** The default text for one more step on a channel (used by "Add step"). */
export function defaultStepText(channel: "email" | "sms", basis: string | null | undefined): { subject: string | null; body: string } {
  const b = basisOf(basis);
  return channel === "sms" ? { subject: null, body: SMS_TEMPLATES[b] } : TEMPLATES[b][1];
}

/** "Clyde Boilers <office@clyde.test>" from the client's registered sender, or null if it has no sender email. */
export function registeredSenderIdentity(s: { name: string | null; email: string | null } | null | undefined): string | null {
  const email = s?.email?.trim();
  if (!email || !email.includes("@")) return null;
  const name = s?.name?.trim();
  return name ? `${name} <${email}>` : email;
}

/** The hour in UK time. */
function ukHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(d));
}
export function inQuietHours(d: Date, start: number, end: number): boolean {
  const h = ukHour(d);
  return start === end ? false : start < end ? h >= start && h < end : h >= start || h < end;
}
/** The first permitted time at or after `due` (quiet hours defer to the next window; UK time, whole hours). */
export function nextPermittedTime(due: Date, start: number, end: number): Date {
  if (!inQuietHours(due, start, end)) return due;
  const t = new Date(due);
  t.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 26; i++) { t.setUTCHours(t.getUTCHours() + 1); if (!inQuietHours(t, start, end)) return t; }
  return due;
}

export interface BreakdownInput {
  steps: number;
  quiet: { start: number; end: number };
  audience: { eligible: number; excluded: number; reasons: Record<string, number> } | null;
  enrolments: { status: string; nextStep: number; nextDueAt: string | null; stopReason: string | null; heldReason: string | null }[];
  attempts: { stepNo: number; status: string; channel?: string; deliveryStatus?: string | null }[];
}
export interface Breakdown {
  originalRecipients: number; responded: number; optedOut: number; excludedOther: number; eligible: number;
  waiting: number; dueNow: number; waitingQuietHours: number; held: number;
  firstSent: number; finalSent: number; simulated: number; failedOrUncertain: number; completed: number; stopped: number; nextScheduled: string | null;
  /** Steps accepted by the provider, per channel; texts confirmed on the handset by a delivery report. */
  emailSent: number; smsSent: number; smsDelivered: number;
  /** Customers whose sequence ended at a step on a channel they have no permission (or no valid mobile) for: nothing was sent instead. */
  smsNotEligible: number; emailNotEligible: number;
}

const RESPONDED = /respond/i;
const NOT_ELIGIBLE_SMS = /^Not eligible for SMS/;
const NOT_ELIGIBLE_EMAIL = /^Not eligible for email/;
const OPTED_OUT = /opted out|suppress|unsubscrib|opt.?out|\bSTOP\b|stopped for this customer/i;

/**
 * Where every customer of the original campaign stands. Enrolled customers are counted once by their current state;
 * customers never enrolled are counted by the audience's exclusion reason.
 */
export function followupBreakdown(x: BreakdownInput, now: Date): Breakdown {
  const reasons = Object.entries(x.audience?.reasons ?? {});
  const sumReasons = (re: RegExp) => reasons.filter(([r]) => re.test(r)).reduce((n, [, c]) => n + c, 0);
  const notEnrolledResponded = sumReasons(RESPONDED);
  const notEnrolledOptedOut = reasons.filter(([r]) => !RESPONDED.test(r) && OPTED_OUT.test(r)).reduce((n, [, c]) => n + c, 0);
  const excludedTotal = x.audience?.excluded ?? 0;
  const enrolled = x.enrolments.length;
  const live = x.enrolments.filter((e) => e.status === "pending" || e.status === "due");
  const dueList = live.filter((e) => e.nextDueAt && new Date(e.nextDueAt).getTime() <= now.getTime());
  const quietNow = inQuietHours(now, x.quiet.start, x.quiet.end);
  const sentStatuses = new Set(["accepted", "sent", "delivered"]);
  const stoppedE = x.enrolments.filter((e) => e.status === "stopped" || e.status === "expired");
  const next = [...live, ...x.enrolments.filter((e) => e.status === "held")]
    .map((e) => e.nextDueAt).filter((d): d is string => !!d && new Date(d).getTime() > now.getTime()).sort()[0] ?? null;
  return {
    originalRecipients: (x.audience ? x.audience.eligible + x.audience.excluded : 0) || enrolled,
    responded: notEnrolledResponded + stoppedE.filter((e) => RESPONDED.test(e.stopReason ?? "")).length,
    optedOut: notEnrolledOptedOut + stoppedE.filter((e) => !RESPONDED.test(e.stopReason ?? "") && OPTED_OUT.test(e.stopReason ?? "")).length,
    excludedOther: Math.max(0, excludedTotal - notEnrolledResponded - notEnrolledOptedOut),
    eligible: enrolled || (x.audience?.eligible ?? 0),
    waiting: live.length - dueList.length,
    dueNow: quietNow ? 0 : dueList.length,
    waitingQuietHours: quietNow ? dueList.length : 0,
    held: x.enrolments.filter((e) => e.status === "held").length,
    firstSent: x.attempts.filter((a) => a.stepNo === 1 && sentStatuses.has(a.status)).length,
    finalSent: x.steps > 1 ? x.attempts.filter((a) => a.stepNo === x.steps && sentStatuses.has(a.status)).length : 0,
    simulated: x.attempts.filter((a) => a.status === "simulated").length,
    failedOrUncertain: x.attempts.filter((a) => a.status === "failed" || a.status === "uncertain").length,
    completed: x.enrolments.filter((e) => e.status === "completed").length,
    stopped: stoppedE.length,
    nextScheduled: next,
    emailSent: x.attempts.filter((a) => a.channel === "email" && sentStatuses.has(a.status)).length,
    smsSent: x.attempts.filter((a) => a.channel === "sms" && sentStatuses.has(a.status)).length,
    smsDelivered: x.attempts.filter((a) => a.channel === "sms" && (a.deliveryStatus === "delivered" || a.status === "delivered")).length,
    smsNotEligible: stoppedE.filter((e) => NOT_ELIGIBLE_SMS.test(e.stopReason ?? "")).length,
    emailNotEligible: stoppedE.filter((e) => NOT_ELIGIBLE_EMAIL.test(e.stopReason ?? "")).length,
  };
}

/**
 * The daily scheduler (NRR 11S) runs once a day at this UK time. A step's due date is when it becomes eligible; an
 * automatic sequence sends it at the first daily run on or after that (outside quiet hours). Override with
 * NRR_FOLLOWUP_RUN_HOUR_UK (server) if the Make schedule changes.
 */
export const DAILY_RUN_HOUR_UK = 10;

/** The first daily run (UK time, whole hour) at or after `from` that is outside the sequence's quiet hours. */
export function nextDailyRun(from: Date, runHourUk: number, quietStart: number, quietEnd: number): Date | null {
  const t = new Date(from);
  t.setUTCMinutes(0, 0, 0);
  if (t.getTime() < from.getTime()) t.setUTCHours(t.getUTCHours() + 1);
  for (let i = 0; i < 24 * 8; i++) {
    if (ukHour(t) === runHourUk && !inQuietHours(t, quietStart, quietEnd)) return t;
    t.setUTCHours(t.getUTCHours() + 1);
  }
  return null;
}
