import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));

import { analyseSms, toGsmFriendly } from "@/lib/sms/segments";
import { checkSmsBody, personalise, placeholdersIn } from "@/lib/sms/compose";
import { applyDeliveryEvents, mergeDeliveryStatus, normaliseDeliveryStatus, summariseDelivery } from "@/lib/sms/delivery";
import { decideInbound, detectOptOut, detectSafetyEmergency, isPrivateOrAutomated, matchInbound } from "@/lib/sms/inbound";
import { assessDevice, freshAvailability } from "@/lib/sms/device-health";
import { inQuietHours, readSmsConfig } from "@/lib/sms/config";
import { approvalFingerprint, approvalStillValid, canTransition, toBatches } from "@/lib/sms/workflow";
import { buildNrr07Request, parseNrr07Response } from "@/lib/sms/nrr07";
import { MakeTextbeeProvider, SimulationProvider, providerFor } from "@/lib/sms/provider";
import { handleSmsDelivery, handleSmsDeviceHealth, handleSmsInbound, NRR08_FIELDS, nrr08MessageKey, parseNrr08 } from "@/lib/sms/endpoints";
import { combineOptOut } from "@/lib/sms/inbound";
import { signInbound } from "@/lib/inbound/handler";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("SMS segments", () => {
  it("counts GSM-7 messages: 160 single, 153 per part", () => {
    expect(analyseSms("a".repeat(160))).toMatchObject({ encoding: "GSM-7", segments: 1 });
    expect(analyseSms("a".repeat(161))).toMatchObject({ encoding: "GSM-7", segments: 2 });
    expect(analyseSms("a".repeat(306))).toMatchObject({ segments: 2 });
    expect(analyseSms("a".repeat(307))).toMatchObject({ segments: 3 });
  });

  it("counts extension characters as two", () => {
    expect(analyseSms("€".repeat(80))).toMatchObject({ encoding: "GSM-7", units: 160, segments: 1 });
    expect(analyseSms("€".repeat(81))).toMatchObject({ segments: 2 });
  });

  it("switches to UCS-2 for emoji and curly quotes: 70 single, 67 per part", () => {
    expect(analyseSms("a".repeat(69) + "’")).toMatchObject({ encoding: "UCS-2", segments: 1 });
    expect(analyseSms("a".repeat(70) + "’")).toMatchObject({ encoding: "UCS-2", segments: 2 });
    expect(analyseSms("😀").units).toBe(2);
    expect(analyseSms("Hi 😀").unicodeCharacters).toEqual(["😀"]);
  });

  it("offers a GSM-friendly version of smart punctuation", () => {
    expect(toGsmFriendly("It’s “great” – really…")).toBe("It's \"great\" - really...");
    expect(analyseSms(toGsmFriendly("It’s fine")).encoding).toBe("GSM-7");
  });
});

describe("SMS composer checks", () => {
  const good = "Hi {first_name}, it's SMS Heating. Your boiler service is due. Reply STOP to opt out.";
  it("accepts a message that identifies the client and has opt-out wording", () => {
    expect(checkSmsBody(good, "SMS Heating").canSubmit).toBe(true);
  });
  it("blocks missing client name, missing opt-out, unknown placeholders and over-long messages", () => {
    const codes = (b: string) => checkSmsBody(b, "SMS Heating").problems.filter((p) => p.severity === "block").map((p) => p.code);
    expect(codes("Hi {first_name}, your service is due. Reply STOP to opt out.")).toContain("no_client_name");
    expect(codes("Hi, SMS Heating here.")).toContain("no_opt_out");
    expect(codes("Hi {firstname}, SMS Heating. STOP to opt out")).toContain("unknown_placeholder");
    expect(codes(`SMS Heating ${"x".repeat(1000)} STOP`)).toContain("too_long");
    expect(codes("")).toContain("empty");
  });
  it("estimates length with realistic personalised values", () => {
    const c = checkSmsBody("{first_name} {business_name} STOP", "x");
    expect(c.estimate.units).toBeGreaterThan(c.asWritten.units);
  });
  it("personalises cleanly when values are missing", () => {
    expect(personalise("Hi {first_name}, from {business_name}.", { first_name: null, business_name: "SMS Heating" })).toBe("Hi there, from SMS Heating.");
    expect(personalise("Due {next_service_due}.", {})).toBe("Due.");
    expect(placeholdersIn("{first_name} {{business_name}}")).toEqual(["first_name", "business_name"]);
  });
});

describe("delivery status ordering", () => {
  it("never lets a late 'sent' replace 'delivered'", () => {
    expect(mergeDeliveryStatus("delivered", "sent")).toEqual({ status: "delivered", changed: false });
    expect(mergeDeliveryStatus("accepted", "delivered")).toEqual({ status: "delivered", changed: true });
    expect(mergeDeliveryStatus("failed", "delivered")).toEqual({ status: "failed", changed: false });
  });
  it("keeps 'uncertain' until real evidence arrives; 'unknown' never clears it", () => {
    expect(mergeDeliveryStatus("uncertain", "unknown").status).toBe("uncertain");
    expect(mergeDeliveryStatus("uncertain", "delivered").status).toBe("delivered");
  });
  it("applies events in any order and ignores duplicates", () => {
    const r = applyDeliveryEvents("queued", [
      { event_id: "e2", status: "delivered", occurred_at: "2026-12-19T10:05:00Z" },
      { event_id: "e1", status: "sent", occurred_at: "2026-12-19T10:01:00Z" },
      { event_id: "e2", status: "delivered", occurred_at: "2026-12-19T10:05:00Z" },
    ]);
    expect(r).toEqual({ status: "delivered", applied: ["e2"], ignored: ["e1", "e2"] });
  });
  it("maps gateway wording, unknown stays unknown, and acceptance isn't delivery", () => {
    expect(normaliseDeliveryStatus("DELIVERED")).toBe("delivered");
    expect(normaliseDeliveryStatus("submitted")).toBe("accepted");
    expect(normaliseDeliveryStatus("weird")).toBe("unknown");
    const s = summariseDelivery(["accepted", "accepted"]);
    expect(s).toMatchObject({ delivered: 0, pending: 2, deliveryRate: null });
    expect(summariseDelivery(["delivered", "failed"]).deliveryRate).toBe(0.5);
  });
});

describe("inbound SMS rules", () => {
  it("detects clear and ambiguous opt-outs", () => {
    expect(detectOptOut("STOP")).toBe("clear");
    expect(detectOptOut(" stop. ")).toBe("clear");
    expect(detectOptOut("Please stop texting me")).toBe("ambiguous");
    expect(detectOptOut("Yes please book me in")).toBe("none");
  });
  it("flags possible safety emergencies", () => {
    for (const t of ["I can smell gas in the kitchen", "CO alarm going off", "water pouring through the ceiling", "There are sparks from the boiler"]) {
      expect(detectSafetyEmergency(t)).toBe(true);
    }
    expect(detectSafetyEmergency("Can you quote for a new boiler?")).toBe(false);
  });
  it("never stores one-time codes, short codes or courier notices", () => {
    expect(isPrivateOrAutomated("+447700900001", "Your verification code is 123456. Do not share it.")).toBe(true);
    expect(isPrivateOrAutomated("HSBC", "Payment received")).toBe(true);
    expect(isPrivateOrAutomated("+447700900001", "Your parcel is out for delivery, track it here")).toBe(true);
    expect(isPrivateOrAutomated("+447700900001", "Yes please, Tuesday works")).toBe(false);
  });
  it("matches only when exactly one client texted the number recently", () => {
    const now = new Date("2026-12-19T12:00:00Z");
    const a = { client_id: "A", campaign_id: "c1", customer_id: "k1", sent_at: "2026-12-18T10:00:00Z" };
    const b = { client_id: "B", campaign_id: "c2", customer_id: "k2", sent_at: "2026-12-17T10:00:00Z" };
    const old = { client_id: "B", campaign_id: "c3", customer_id: "k3", sent_at: "2026-10-01T10:00:00Z" };
    expect(matchInbound([a], now)).toMatchObject({ kind: "matched", client_id: "A" });
    expect(matchInbound([a, b], now)).toEqual({ kind: "ambiguous", client_ids: ["A", "B"] });
    expect(matchInbound([a, old], now)).toMatchObject({ kind: "matched", client_id: "A" });
    expect(matchInbound([], now)).toEqual({ kind: "unknown_sender" });
  });
  it("decides storage, queue and automation", () => {
    const m = { kind: "matched" as const, client_id: "A", campaign_id: null, customer_id: null };
    expect(decideInbound("+447700900001", "Hi mum", { kind: "unknown_sender" })).toMatchObject({ store: false, reason: "unknown_sender" });
    expect(decideInbound("+447700900001", "Yes please", m)).toMatchObject({ store: true, queue: "client", automationAllowed: true, stopsFollowups: true });
    expect(decideInbound("+447700900001", "STOP", m)).toMatchObject({ optOut: "clear", automationAllowed: false });
    expect(decideInbound("+447700900001", "I smell gas", m)).toMatchObject({ safetyEmergency: true, automationAllowed: false });
    expect(decideInbound("+447700900001", "Yes", { kind: "ambiguous", client_ids: ["A", "B"] })).toMatchObject({ queue: "unmatched", automationAllowed: false });
  });
});

describe("device health", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const fresh = { device_id: "d", observed_at: "2026-12-19T11:58:00Z", online: true, battery_percent: 80, charging: false, connectivity: "wifi" as const, sending_available: true, check_kind: "pre_send" as const };
  it("is ok when fresh and healthy", () => {
    expect(assessDevice(fresh, now)).toMatchObject({ state: "online", level: "ok", sendingAvailable: true });
    expect(freshAvailability(fresh, now)).toEqual({ ok: true });
  });
  it("treats a stale heartbeat as unknown, never online", () => {
    const stale = { ...fresh, observed_at: "2026-12-18T20:00:00Z" };
    expect(assessDevice(stale, now)).toMatchObject({ state: "unknown", level: "unknown", sendingAvailable: false });
    expect(assessDevice(null, now).state).toBe("unknown");
  });
  it("raises critical issues and recommends a pause", () => {
    const r = assessDevice({ ...fresh, battery_percent: 5, connectivity: "none" }, now);
    expect(r.level).toBe("critical");
    expect(r.recommendPause).toBe(true);
    expect(r.sendingAvailable).toBe(false);
  });
  it("requires a check from the last 10 minutes before live sending", () => {
    expect(freshAvailability({ ...fresh, observed_at: "2026-12-19T11:30:00Z" }, now).ok).toBe(false);
  });
});

describe("configuration and workflow", () => {
  it("is fully off by default and simulation unless every switch is on", () => {
    expect(readSmsConfig({})).toMatchObject({ enabled: false, makeEnabled: false, sendEnabled: false, simulation: true, inboundEnabled: false });
    expect(readSmsConfig({ NRR_SMS_SEND_ENABLED: "true" }).sendEnabled).toBe(false);
    expect(readSmsConfig({ NRR_SMS_ENABLED: "true", NRR_SMS_SEND_ENABLED: "true" }).sendEnabled).toBe(false);
    expect(readSmsConfig({ NRR_SMS_ENABLED: "true", NRR_SMS_MAKE_ENABLED: "true", NRR_SMS_SEND_ENABLED: "true" }).simulation).toBe(false);
    expect(readSmsConfig({ NRR_SMS_BATCH_SIZE: "5000" }).batchSize).toBe(10); // out of range: the safe default
    expect(readSmsConfig({ NRR_SMS_BATCH_SIZE: "50" }).batchSize).toBe(50);
    expect(readSmsConfig({ NRR_SMS_BATCH_SIZE: "51" }).batchSize).toBe(10); // above NRR 07's limit of 50
  });
  it("knows UK quiet hours across BST", () => {
    expect(inQuietHours(new Date("2026-12-19T21:00:00Z"), 20, 9)).toBe(true);
    expect(inQuietHours(new Date("2026-12-19T12:00:00Z"), 20, 9)).toBe(false);
    expect(inQuietHours(new Date("2026-07-01T19:30:00Z"), 20, 9)).toBe(true); // 20:30 BST
    expect(inQuietHours(new Date("2026-07-01T07:30:00Z"), 20, 9)).toBe(true); // 08:30 BST
  });
  it("allows only valid transitions", () => {
    expect(canTransition("draft", "audience")).toBe(true);
    expect(canTransition("draft", "sending")).toBe(false);
    expect(canTransition("uncertain", "queued")).toBe(false);
    expect(canTransition("paused", "sending")).toBe(false);
  });
  it("invalidates approval when anything approved changes", () => {
    const s = { body: "Hi STOP", segmentId: null, recipientIds: ["b", "a"], scheduledFor: null, batchSize: 20, testMode: false };
    const fp = approvalFingerprint(s);
    expect(approvalStillValid(fp, { ...s, recipientIds: ["a", "b"] })).toBe(true);
    expect(approvalStillValid(fp, { ...s, body: "Hi STOP!" })).toBe(false);
    expect(approvalStillValid(fp, { ...s, recipientIds: ["a"] })).toBe(false);
    expect(approvalStillValid(fp, { ...s, testMode: true })).toBe(false);
    expect(approvalStillValid(null, s)).toBe(false);
    expect(toBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("NRR 07 contract", () => {
  const base = {
    requestId: U(1), batchId: U(2), clientId: U(3), campaignId: U(4), deviceId: "textbee-01", approved: true, sendEnabled: false, maxBatch: 20,
    messages: [{ customer_id: U(5), phone_number: "+447700900123", message: "Hi, SMS Heating. Reply STOP to opt out." }],
  };
  it("builds the exact agreed shape, simulation unless sending is enabled", () => {
    const r = buildNrr07Request(base);
    expect(r.ok && r.request).toEqual({
      request_id: U(1), batch_id: U(2), client_id: U(3), campaign_id: U(4), provider: "textbee", approved: true, send_enabled: false,
      simulation: true, device_id: "textbee-01", recipient_count: 1, messages: base.messages,
    });
  });
  it("refuses unapproved, oversized, duplicate or invalid batches", () => {
    expect(buildNrr07Request({ ...base, approved: false })).toEqual({ ok: false, reason: "not_approved" });
    expect(buildNrr07Request({ ...base, maxBatch: 0 })).toEqual({ ok: false, reason: "batch_too_large" });
    expect(buildNrr07Request({ ...base, messages: [...base.messages, { ...base.messages[0], customer_id: U(6) }] })).toEqual({ ok: false, reason: "duplicate_recipient" });
    expect(buildNrr07Request({ ...base, messages: [{ ...base.messages[0], phone_number: "07700900123" }] })).toEqual({ ok: false, reason: "invalid_phone" });
    expect(buildNrr07Request({ ...base, deviceId: "" })).toEqual({ ok: false, reason: "no_device" });
  });
  it("parses every outcome, treating anything odd as uncertain", () => {
    const p = (o: object, sim = true) => parseNrr07Response(JSON.stringify({ request_id: U(1), ...o }), { requestId: U(1), simulation: sim }).outcome;
    expect(p({ status: "simulated", simulation: true })).toBe("simulated");
    expect(p({ status: "accepted", simulation: false }, false)).toBe("accepted");
    expect(p({ status: "rejected" })).toBe("rejected");
    expect(p({ status: "disabled" })).toBe("disabled");
    expect(p({ status: "failed" })).toBe("failed");
    expect(p({ status: "maybe" })).toBe("uncertain");
    expect(p({ status: "accepted", simulation: false })).toBe("uncertain"); // live send reported for a simulation
    expect(parseNrr07Response(JSON.stringify({ request_id: U(9), status: "accepted" }), { requestId: U(1), simulation: true }).outcome).toBe("uncertain");
    expect(parseNrr07Response("<html>", { requestId: U(1), simulation: true }).outcome).toBe("uncertain");
  });
});

describe("providers", () => {
  const req = buildNrr07Request({
    requestId: U(1), batchId: U(2), clientId: U(3), campaignId: U(4), deviceId: "textbee-01", approved: true, sendEnabled: false, maxBatch: 20,
    messages: [{ customer_id: U(5), phone_number: "+447700900123", message: "SMS Heating STOP" }],
  });
  const request = req.ok ? req.request : (null as never);

  it("uses the simulator unless SMS and Make are both enabled with a valid URL", () => {
    expect(providerFor(readSmsConfig({}), {}).name).toBe("simulation");
    const env = { NRR_SMS_ENABLED: "true", NRR_SMS_MAKE_ENABLED: "true", NRR_MAKE_SMS_SEND_WEBHOOK_URL: "https://evil.example/hook" };
    expect(providerFor(readSmsConfig(env), env).name).toBe("simulation");
    const ok = { ...env, NRR_MAKE_SMS_SEND_WEBHOOK_URL: "https://hook.eu1.make.com/abc" };
    expect(providerFor(readSmsConfig(ok), ok).name).toBe("make_textbee");
  });

  it("the simulator never touches the network", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await new SimulationProvider().submit(request)).outcome).toBe("simulated");
    expect(f).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("maps transport failures: 4xx → rejected, timeout/5xx → uncertain (never retried)", async () => {
    const url = new URL("https://hook.eu1.make.com/abc");
    const make = (impl: typeof fetch) => new MakeTextbeeProvider(url, {}, impl);
    const r400 = await make((async () => new Response("bad", { status: 400 })) as typeof fetch).submit(request);
    expect(r400.outcome).toBe("rejected");
    const r500 = await make((async () => new Response("oops", { status: 502 })) as typeof fetch).submit(request);
    expect(r500.outcome).toBe("uncertain");
    const calls = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    const rTimeout = await make(calls as unknown as typeof fetch).submit(request);
    expect(rTimeout.outcome).toBe("uncertain");
    expect(calls).toHaveBeenCalledTimes(1);
    const rOk = await make((async () => Response.json({ request_id: U(1), status: "simulated", simulation: true })) as typeof fetch).submit(request);
    expect(rOk.outcome).toBe("simulated");
  });
});

const nrr08 = (over: Record<string, unknown> = {}) => ({
  event_id: "evt-1", provider: "textbee", device_id: "textbee-01", event_type: "MESSAGE_RECEIVED", received_at: "2026-12-19T12:00:00Z",
  message_body: "Yes please", sender_phone: "+447700900001", source_sms_id: "sms-1", simulation_mode: false, opt_out_detected: false,
  opt_out_priority: "none", opt_out_ambiguous: false, source_event_type: "sms.received", provider_message_id: "pm-1",
  source_idempotency_key: "idem-1", webhook_subscription_id: "sub-1", ...over,
});

describe("NRR 08 contract", () => {
  it("lists exactly the 16 fields of the saved Make request", () => {
    expect([...NRR08_FIELDS].sort()).toEqual([
      "device_id", "event_id", "event_type", "message_body", "opt_out_ambiguous", "opt_out_detected", "opt_out_priority", "provider",
      "provider_message_id", "received_at", "sender_phone", "simulation_mode", "source_event_type", "source_idempotency_key", "source_sms_id",
      "webhook_subscription_id",
    ]);
    expect(Object.keys(nrr08()).sort()).toEqual([...NRR08_FIELDS].sort());
  });
  it("validates required fields and reports which are wrong", () => {
    expect(parseNrr08(nrr08()).ok).toBe(true);
    expect(parseNrr08(nrr08({ message_body: "", provider: "other", simulation_mode: "maybe", received_at: "never" }))).toEqual({ ok: false, invalid: ["provider", "received_at", "message_body", "simulation_mode"] });
    // Optional fields may be null; booleans may arrive as text.
    const p = parseNrr08(nrr08({ source_sms_id: null, opt_out_detected: "true", provider_message_id: "" }));
    expect(p.ok && p.event).toMatchObject({ source_sms_id: null, opt_out_detected: true, provider_message_id: null });
  });
  it("deduplicates on Make's idempotency key, then the provider SMS id, then the event id", () => {
    const k = (o: Record<string, unknown>) => { const p = parseNrr08(nrr08(o)); return p.ok ? nrr08MessageKey(p.event) : ""; };
    expect(k({ event_id: "a" })).toBe(k({ event_id: "b" })); // same idempotency key
    expect(k({ source_idempotency_key: null })).toBe(k({ source_idempotency_key: null, event_id: "other" })); // same SMS id
    expect(k({ source_idempotency_key: null, source_sms_id: null, event_id: "a" })).not.toBe(k({ source_idempotency_key: null, source_sms_id: null, event_id: "b" }));
    expect(k({ device_id: "textbee-02" })).not.toBe(k({}));
  });
  it("decides opt-outs itself; Make's flags can only make it more cautious", () => {
    expect(combineOptOut("clear", { detected: false, ambiguous: false })).toBe("clear");
    expect(combineOptOut("none", { detected: true, ambiguous: false })).toBe("ambiguous");
    expect(combineOptOut("none", { detected: false, ambiguous: true })).toBe("ambiguous");
    expect(combineOptOut("none", { detected: null, ambiguous: null })).toBe("none");
  });
});

describe("SMS machine endpoints", () => {
  const SIGN = "s".repeat(40);
  const DBS = "d".repeat(40);
  const env = { NRR_SMS_INBOUND_ENABLED: "true", NRR_SMS_SIGNING_SECRET: SIGN, NRR_SMS_DB_SECRET: DBS };
  const now = 1_766_145_600_000;
  const signed = (body: object, path = "inbound") => {
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(now / 1000));
    return new Request(`http://x/api/sms/${path}`, { method: "POST", body: raw, headers: { "x-nrr-timestamp": ts, "x-nrr-signature": signInbound(SIGN, ts, raw) } });
  };
  const dbWith = (data: unknown) => {
    const rpc = vi.fn(async () => ({ data, error: null }));
    return { rpc };
  };

  it("are closed (404) unless enabled, and refuse bad signatures", async () => {
    expect((await handleSmsInbound(signed({}), { env: {} })).status).toBe(404);
    const bad = new Request("http://x", { method: "POST", body: "{}", headers: { "x-nrr-timestamp": String(Math.floor(now / 1000)), "x-nrr-signature": "v1=00" } });
    expect((await handleSmsDelivery(bad, { env, now: () => now, db: dbWith({}) })).status).toBe(401);
    expect((await handleSmsDeviceHealth(signed({}), { env: { NRR_SMS_INBOUND_ENABLED: "true" }, now: () => now })).status).toBe(503);
  });

  it("accepts the SMS relay key instead of a signature, and refuses a wrong one", async () => {
    const KEY = "k".repeat(43);
    const keyed = (k: string) => new Request("http://x/api/sms/inbound", { method: "POST", body: JSON.stringify(nrr08({ simulation_mode: true })), headers: { "x-nrr-relay-key": k } });
    const e2 = { NRR_SMS_INBOUND_ENABLED: "true", NRR_SMS_RELAY_API_KEY: KEY, NRR_SMS_DB_SECRET: DBS };
    expect((await handleSmsInbound(keyed(KEY), { env: e2, now: () => now, db: dbWith({}) })).status).toBe(202);
    expect((await handleSmsInbound(keyed("x".repeat(43)), { env: e2, now: () => now, db: dbWith({}) })).status).toBe(401);
  });

  it("never stores simulation events or outgoing/status events", async () => {
    const db = dbWith({});
    expect(await (await handleSmsInbound(signed(nrr08({ simulation_mode: true })), { env, now: () => now, db })).json()).toMatchObject({ reason: "simulation" });
    expect(await (await handleSmsInbound(signed(nrr08({ event_type: "MESSAGE_SENT" })), { env, now: () => now, db })).json()).toMatchObject({ reason: "not_an_incoming_sms" });
    expect(db.rpc).not.toHaveBeenCalled();
    expect((await handleSmsInbound(signed(nrr08({ message_body: "" })), { env, now: () => now, db })).status).toBe(400);
  });

  it("stores Make's opt-out flags separately from the server decision", async () => {
    const db = dbWith({ status: "captured", matched: true, opt_out: "ambiguous" });
    await handleSmsInbound(signed(nrr08({ message_body: "Thanks, all sorted", opt_out_detected: true })), { env, now: () => now, db });
    const m = (db.rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
    expect(m).toMatchObject({ opt_out: "ambiguous", source_opt_out: { detected: true, ambiguous: false, priority: "none" }, source_idempotency_key: "idem-1", source_sms_id: "sms-1" });
  });

  it("drops one-time codes before the database is called", async () => {
    const db = dbWith({});
    const res = await handleSmsInbound(signed(nrr08({ sender_phone: "+447700900001", message_body: "Your login code is 123456. Do not share it." })), { env, now: () => now, db });
    expect(res.status).toBe(202);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("passes opt-out and safety signals, never the client, to the database", async () => {
    const db = dbWith({ status: "captured", matched: true, safety_emergency: true, opt_out: "none" });
    const res = await handleSmsInbound(signed({ ...nrr08({ sender_phone: "07700 900001", message_body: "I can smell gas" }), client_id: U(7) }), { env, now: () => now, db });
    expect(res.status).toBe(200);
    const args = (db.rpc.mock.calls[0] as unknown as [string, { p_message: Record<string, unknown> }])[1].p_message;
    expect(args).toMatchObject({ sender: "+447700900001", safety_emergency: true, opt_out: "none" });
    expect(args).not.toHaveProperty("client_id");
    const text = await res.text();
    expect(text).not.toContain("+447700900001");
    expect(text).not.toContain("gas");
  });

  it("normalises delivery statuses and device checks", async () => {
    const db = dbWith({ status: "applied" });
    await handleSmsDelivery(signed({ event_id: "e1", provider_message_id: "p1", status: "DELIVRD-unknown", occurred_at: "2026-12-19T12:00:00Z" }, "delivery"), { env, now: () => now, db });
    expect((db.rpc.mock.calls[0] as unknown as [string, { p_event: { status: string } }])[1].p_event.status).toBe("unknown");
    const db2 = dbWith({ status: "recorded" });
    await handleSmsDeviceHealth(signed({ check_id: "c1", device_id: "textbee-01", observed_at: "2026-12-19T12:00:00Z", online: true, battery_percent: 150 }, "device-health"), { env, now: () => now, db: db2 });
    const check = (db2.rpc.mock.calls[0] as unknown as [string, { p_check: Record<string, unknown> }])[1].p_check;
    expect(check).toMatchObject({ online: true, battery_percent: null, connectivity: "unknown" });
  });
});
