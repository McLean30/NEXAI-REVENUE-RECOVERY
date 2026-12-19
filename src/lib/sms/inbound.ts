/**
 * Rules for incoming SMS on a SHARED Android gateway (a personal phone).
 *
 * 1. Privacy first: only messages from numbers NRR has texted recently are
 *    relevant. One-time passcodes, bank/delivery notifications and anything
 *    from short codes or alphanumeric senders are never stored. Source-side
 *    filtering (on the device / in Make) must also exist before live capture.
 * 2. Client matching never guesses: a reply is attributed to a client only
 *    when exactly one client texted that number within the window. Otherwise
 *    it goes to a restricted unmatched queue for an owner/admin.
 * 3. Opt-outs: a clear STOP blocks SMS marketing immediately; an ambiguous one
 *    is withheld from automation until a person reviews it.
 * 4. Possible safety emergencies (gas, CO, fire, flooding...) are flagged for
 *    urgent human attention and never enter sales automation.
 */

export const REPLY_WINDOW_DAYS = 30;

export type OptOutSignal = "clear" | "ambiguous" | "none";

const CLEAR_STOP = /^\s*(stop|stop all|stopall|unsubscribe|end|quit|cancel|opt ?out|remove me|remove)\s*[.!]*\s*$/i;
const AMBIGUOUS_STOP = /\b(stop|unsubscribe|opt ?out|remove me|don'?t (text|message|contact) me|no more (texts|messages)|take me off|leave me alone|wrong number)\b/i;

/**
 * Combine our own detection with the flags Make sent (NRR 08). Ours decides;
 * Make's flags can only make the result MORE cautious: if Make thinks it's an
 * opt-out but we don't see a clear one, a person reviews it.
 */
export function combineOptOut(server: OptOutSignal, source: { detected: boolean | null; ambiguous: boolean | null }): OptOutSignal {
  if (server === "clear") return "clear";
  if (server === "ambiguous" || source.detected === true || source.ambiguous === true) return "ambiguous";
  return "none";
}

export function detectOptOut(text: string): OptOutSignal {
  if (CLEAR_STOP.test(text)) return "clear";
  return AMBIGUOUS_STOP.test(text) ? "ambiguous" : "none";
}

const EMERGENCY = [
  /\b(smell(s|ing)? (of )?gas|gas (leak|smell)|leaking gas)\b/i,
  /\b(carbon monoxide|co alarm|co detector)\b/i,
  /\b(fire|smoke|sparks?|burning smell|smell of burning)\b/i,
  /\b(flood(ing|ed)?|burst pipe|water (pouring|everywhere)|ceiling (leak|collapse))\b/i,
  /\b(electric(al)? shock|exposed wires?|live wires?)\b/i,
  /\b(no heat(ing)? and|vulnerable|elderly|baby|disabled).{0,40}\b(cold|freezing|no heat(ing)?)\b/i,
  /\b(emergency|urgent(ly)? help|dangerous|unsafe)\b/i,
];

/** True when the message may describe a safety emergency. Errs on the side of flagging. */
export function detectSafetyEmergency(text: string): boolean {
  return EMERGENCY.some((r) => r.test(text));
}

/** Messages that must never be stored from a personal device, whatever the sender. */
export function isPrivateOrAutomated(sender: string, text: string): boolean {
  // Short codes and alphanumeric senders (banks, couriers, apps) are never customers.
  if (!/^\+[1-9]\d{7,14}$/.test(sender)) return true;
  if (/\b(verification|security|one[- ]time|login|sign[- ]in|passcode|password|otp|2fa|auth(entication)?)\b.{0,40}\b(code|pin)\b/i.test(text)) return true;
  if (/\b(code|pin)\b.{0,20}\b\d{4,8}\b/i.test(text) && /\b(do not share|don'?t share|never share|expires?|valid for)\b/i.test(text)) return true;
  if (/\byour (parcel|package|delivery|order)\b.{0,60}\b(track|out for delivery|delivered)\b/i.test(text)) return true;
  return false;
}

export interface OutboundCandidate {
  client_id: string;
  campaign_id: string | null;
  customer_id: string | null;
  sent_at: string;
}

export type InboundMatch =
  | { kind: "matched"; client_id: string; campaign_id: string | null; customer_id: string | null }
  | { kind: "ambiguous"; client_ids: string[] }
  | { kind: "unknown_sender" };

/**
 * Attribute an inbound SMS using outbound history from this device to this
 * number. Never guesses between clients.
 */
export function matchInbound(candidates: OutboundCandidate[], receivedAt: Date, windowDays = REPLY_WINDOW_DAYS): InboundMatch {
  const since = receivedAt.getTime() - windowDays * 86_400_000;
  const recent = candidates.filter((c) => {
    const t = Date.parse(c.sent_at);
    return Number.isFinite(t) && t >= since && t <= receivedAt.getTime() + 60_000;
  });
  if (recent.length === 0) return { kind: "unknown_sender" };
  const clients = [...new Set(recent.map((c) => c.client_id))];
  if (clients.length > 1) return { kind: "ambiguous", client_ids: clients };
  const latest = [...recent].sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at))[0];
  return { kind: "matched", client_id: latest.client_id, campaign_id: latest.campaign_id, customer_id: latest.customer_id };
}

export interface InboundDecision {
  store: boolean;
  reason?: "private_or_automated" | "unknown_sender";
  queue: "client" | "unmatched" | null;
  optOut: OptOutSignal;
  safetyEmergency: boolean;
  /** Whether automation (AI follow-ups, sequences) may act on it. */
  automationAllowed: boolean;
  stopsFollowups: boolean;
}

/** What to do with one inbound SMS. */
export function decideInbound(sender: string, text: string, match: InboundMatch): InboundDecision {
  if (isPrivateOrAutomated(sender, text)) {
    return { store: false, reason: "private_or_automated", queue: null, optOut: "none", safetyEmergency: false, automationAllowed: false, stopsFollowups: false };
  }
  if (match.kind === "unknown_sender") {
    // Not a reply to NRR: a personal message on the owner's phone. Never stored.
    return { store: false, reason: "unknown_sender", queue: null, optOut: "none", safetyEmergency: false, automationAllowed: false, stopsFollowups: false };
  }
  const optOut = detectOptOut(text);
  const safety = detectSafetyEmergency(text);
  return {
    store: true,
    queue: match.kind === "matched" ? "client" : "unmatched",
    optOut,
    safetyEmergency: safety,
    automationAllowed: match.kind === "matched" && optOut === "none" && !safety,
    stopsFollowups: true,
  };
}
