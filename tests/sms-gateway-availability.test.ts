// @vitest-environment node
/**
 * SMS gateway availability: NRR 09C's answer (flat or Textbee's raw device), the four states, and "check once, only
 * when it could help" before a campaign batch, reply or follow-up. Simulated providers only; nothing is sent.
 * The database classifier itself is covered by scripts/db/nrr-sms-gateway-availability-test.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseNrr09c } from "@/lib/live/nrr09c";
import { dispatchFollowupAttempt, dispatchReply, ensureGatewayReady, resetGatewayThrottle } from "@/lib/live/dispatch";
import { GATEWAY_LABEL, gatewayState, gatewaySummary, needsFreshCheck, type GatewayState } from "@/lib/sms/gateway-state";

vi.mock("server-only", () => ({}));

const SECRET = "fictional-integration-secret-0123456789";
const ENV = { NRR_INTEGRATION_DB_SECRET: SECRET, MAKE_API_ZONE: "eu1.make.com", MAKE_API_TOKEN: "fictional-make-token-abcdefghijklmnop",
  NRR_PRESEND_CHECK_ENABLED: "true", NRR_SMS_DEVICE_ID: "tb-phone-01", NRR_FOLLOWUP_DISPATCH_ENABLED: "true" };
const AID = "8b0d7a52-4c1e-4f7a-9d6e-2f3b1a0c9e11";
const noSleep = async () => {};

const READY: GatewayState = { ok: true, state: "ready", code: "ok", heartbeat_interval_minutes: 30, warnings: [] };
const state = (code: string, st: GatewayState["state"] = "unknown", reason = `because ${code}`): GatewayState => ({ ok: false, state: st, code, reason });

function fakeDb(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  return { calls, rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); const h = handlers[fn]; return h ? { data: h(args), error: null } : { data: null, error: { message: `no ${fn}` } }; }) };
}
/** A fake Make API whose NRR 09C answers with the given outputs. */
function fakeMake(outputs: unknown) {
  const runs: unknown[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/run")) { runs.push(init?.body ? JSON.parse(String(init.body)) : null); return Response.json({ executionId: "exec-fictional-09c" }); }
    return Response.json({ status: "SUCCESS", outputs });
  });
  return { f: f as unknown as typeof fetch, runs };
}

describe("NRR 09C answer: flat fields and Textbee's raw device", () => {
  const now = "2027-01-02T12:00:00.000Z";
  it("reads the flat outputs it always had, unchanged", () => {
    const r = parseNrr09c({ device_id: "tb-phone-01", check_kind: "pre_send", health_status: "Healthy", checked_at: now, last_seen: "2027-01-02T11:40:00Z", online: true, sending_available: true, simulation_mode: false });
    expect(r).toEqual({ device_id: "tb-phone-01", check_kind: "pre_send", health_status: "healthy", checked_at: now, last_seen: "2027-01-02T11:40:00Z", online: true, sending_available: true, simulation_mode: false });
  });
  it("reads Textbee's device (GET /gateway/devices/:id) passed through health_json", () => {
    const device = { data: { _id: "tb-phone-01", enabled: true, heartbeatEnabled: true, heartbeatIntervalMinutes: 30, lastHeartbeat: "2027-01-02T11:34:00.000Z",
      batteryInfo: { percentage: 57, isCharging: false }, networkInfo: { networkType: "cellular" }, appStateInfo: { hasSendSmsPermission: true },
      powerInfo: { isPowerSaveMode: true }, deliveryMode: "push" } };
    const r = parseNrr09c({ device_id: "tb-phone-01", check_kind: "pre_send", checked_at: now, simulation_mode: false, health_json: JSON.stringify(device) })!;
    expect(r).toMatchObject({ last_seen: "2027-01-02T11:34:00.000Z", heartbeat_interval_minutes: 30, heartbeat_enabled: true, gateway_enabled: true, sms_permission: true,
      delivery_mode: "push", battery_percent: 57, charging: false, connectivity: "mobile", power_save: true });
    expect(r).not.toHaveProperty("account_connected");
    expect(r).not.toHaveProperty("provider_offline");
  });
  it("maps revoked permission, a disabled gateway, a revoked key and an open offline alert", () => {
    const r = parseNrr09c({ device_id: "tb-phone-01", check_kind: "pre_send", checked_at: now, health_json: { enabled: false, lastHeartbeat: now, appStateInfo: { hasSendSmsPermission: false },
      apiKeyRevoked: true, offlineAlert: { since: now }, deliveryMode: "none" } })!;
    expect(r).toMatchObject({ gateway_enabled: false, sms_permission: false, account_connected: false, provider_offline: true, delivery_mode: "none" });
  });
  it("flat outputs win over Textbee's raw fields; malformed values are dropped, never guessed", () => {
    const r = parseNrr09c({ device_id: "tb-phone-01", check_kind: "pre_send", checked_at: now, heartbeat_interval_minutes: "15", battery_percent: 140,
      health_json: { heartbeatIntervalMinutes: 30, lastHeartbeat: "not a date", batteryInfo: { percentage: 90 } } })!;
    expect(r.heartbeat_interval_minutes).toBe(15);
    expect(r.battery_percent).toBeUndefined();
    expect(r.last_seen).toBeNull();
  });
});

describe("the four states", () => {
  it("labels them and never shows a refused answer as ready", () => {
    expect(gatewayState(READY)).toBe("ready");
    expect(gatewayState({ ok: false, state: "ready" })).toBe("unknown");
    expect(gatewayState(state("sms_permission", "restricted"))).toBe("restricted");
    expect(gatewayState(state("offline", "offline"))).toBe("offline");
    expect(gatewayState(null)).toBe("unknown");
    expect(gatewaySummary(state("offline", "offline", "The SMS phone is offline."))).toBe(`${GATEWAY_LABEL.offline}: The SMS phone is offline.`);
    expect(gatewaySummary({ ...READY, warnings: ["Battery low (20%) and not charging."] })).toMatch(/ready\. Heartbeat every 30 minutes\. Battery low/);
  });
  it("only a missing, old or non-live check is worth re-running; offline, restricted or contradictory needs the phone", () => {
    for (const c of ["no_check", "stale_check", "not_live_check"]) expect(needsFreshCheck(state(c))).toBe(true);
    for (const c of ["offline", "not_seen", "contradictory", "stale_heartbeat", "sms_permission", "emergency_shutdown", "not_authorised"]) expect(needsFreshCheck(state(c))).toBe(false);
    expect(needsFreshCheck(READY)).toBe(false);
  });
});

describe("check before an SMS: once, and only when it could help", () => {
  beforeEach(() => resetGatewayThrottle());
  const answer = { device_id: "tb-phone-01", check_kind: "pre_send", checked_at: new Date().toISOString(), last_seen: new Date().toISOString(), online: true, sending_available: true, simulation_mode: false };

  it("ready already: no Make run", async () => {
    const make = fakeMake(answer);
    const db = fakeDb({ nrr_sms_service_gateway_state: () => READY });
    expect((await ensureGatewayReady({ db, env: ENV, fetchImpl: make.f, sleep: noSleep })).ok).toBe(true);
    expect(make.runs).toHaveLength(0);
  });
  it("no fresh check: runs NRR 09C once, records it, returns the database's answer", async () => {
    const make = fakeMake(answer);
    const db = fakeDb({ nrr_sms_service_gateway_state: () => state("stale_check"), nrr_sms_record_presend: () => READY });
    const r = await ensureGatewayReady({ db, env: ENV, fetchImpl: make.f, sleep: noSleep, waitMs: 1000 });
    expect(r.state).toBe("ready");
    expect(make.runs).toEqual([expect.objectContaining({ data: expect.objectContaining({ device_id: "tb-phone-01", check_kind: "pre_send" }) })]);
    expect(db.calls.find((c) => c.fn === "nrr_sms_record_presend")?.args).toMatchObject({ p_device_ref: "tb-phone-01", p_result: expect.objectContaining({ online: true }) });
  });
  it("offline, restricted, contradictory or emergency shutdown: no Make run, the reason is kept", async () => {
    for (const s of [state("offline", "offline"), state("sms_permission", "restricted"), state("contradictory"), state("emergency_shutdown", "restricted")]) {
      resetGatewayThrottle();
      const make = fakeMake(answer);
      const r = await ensureGatewayReady({ db: fakeDb({ nrr_sms_service_gateway_state: () => s }), env: ENV, fetchImpl: make.f, sleep: noSleep });
      expect(r).toEqual(s);
      expect(make.runs).toHaveLength(0);
    }
  });
  it("provider API unavailable: stays not ready, and the next send within 5 minutes doesn't run it again", async () => {
    const failing = vi.fn(async () => new Response("Service Unavailable", { status: 503 })) as unknown as typeof fetch;
    const db = fakeDb({ nrr_sms_service_gateway_state: () => state("no_check") });
    const first = await ensureGatewayReady({ db, env: ENV, fetchImpl: failing, sleep: noSleep, waitMs: 1000 });
    expect(first.ok).toBe(false);
    expect(first.state).toBe("unknown");
    const second = await ensureGatewayReady({ db, env: ENV, fetchImpl: failing, sleep: noSleep, waitMs: 1000 });
    expect(second.ok).toBe(false);
    expect((failing as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
  it("pre-send checks switched off: reads the state but never runs Make", async () => {
    const make = fakeMake(answer);
    const r = await ensureGatewayReady({ db: fakeDb({ nrr_sms_service_gateway_state: () => state("no_check") }), env: { ...ENV, NRR_PRESEND_CHECK_ENABLED: "false" }, fetchImpl: make.f, sleep: noSleep });
    expect(r.code).toBe("no_check");
    expect(make.runs).toHaveLength(0);
  });
  it("a state that can't be read is unknown, never ready", async () => {
    const r = await ensureGatewayReady({ db: fakeDb({}), env: ENV, fetchImpl: fakeMake(answer).f, sleep: noSleep });
    expect(r).toMatchObject({ ok: false, state: "unknown", code: "state_unavailable" });
  });

  it("follow-up SMS: checks the phone, then the database decides (blocked here), nothing is sent", async () => {
    const make = fakeMake(answer);
    const sms = { submit: vi.fn() };
    const db = fakeDb({ nrr_service_send_channel: () => "sms", nrr_sms_service_gateway_state: () => state("offline", "offline"),
      nrr_followup_dispatch_begin: () => ({ status: "blocked", reason: "The SMS phone is offline." }) });
    const out = await dispatchFollowupAttempt(AID, { db, env: ENV, fetchImpl: make.f, sleep: noSleep, sms: sms as never });
    expect(out).toEqual({ status: "blocked", reason: "The SMS phone is offline." });
    expect(db.calls.map((c) => c.fn)).toEqual(["nrr_service_send_channel", "nrr_sms_service_gateway_state", "nrr_followup_dispatch_begin"]);
    expect(sms.submit).not.toHaveBeenCalled();
    expect(make.runs).toHaveLength(0);
  });
  it("follow-up email: no phone check at all", async () => {
    const db = fakeDb({ nrr_service_send_channel: () => "email", nrr_followup_dispatch_begin: () => ({ status: "blocked", reason: "x" }) });
    await dispatchFollowupAttempt(AID, { db, env: ENV, sleep: noSleep });
    expect(db.calls.map((c) => c.fn)).not.toContain("nrr_sms_service_gateway_state");
  });
  it("SMS reply: a stale check is refreshed once before begin; a duplicate request stays a duplicate", async () => {
    const make = fakeMake(answer);
    const env = { ...ENV, NRR_SMS_REPLIES_ENABLED: "true", NRR_SMS_ENABLED: "true", NRR_SMS_MAKE_ENABLED: "true", NRR_SMS_SEND_ENABLED: "true", NRR_MAKE_SMS_SEND_WEBHOOK_URL: "https://hook.eu1.make.com/fictional" };
    const db = fakeDb({ nrr_service_send_channel: () => "sms", nrr_sms_service_gateway_state: () => state("stale_check"), nrr_sms_record_presend: () => READY,
      nrr_reply_dispatch_begin: () => ({ status: "duplicate" }) });
    const out = await dispatchReply(AID, { db, env, fetchImpl: make.f, sleep: noSleep, waitMs: 1000 });
    expect(out.status).toBe("duplicate");
    expect(db.calls.map((c) => c.fn)).toEqual(["nrr_service_send_channel", "nrr_sms_service_gateway_state", "nrr_sms_record_presend", "nrr_reply_dispatch_begin"]);
    expect(make.runs).toHaveLength(1);
  });
});
