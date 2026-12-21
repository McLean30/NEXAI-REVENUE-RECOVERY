/**
 * Live-integration switches. Server-only values (never NEXT_PUBLIC_). Every
 * live path needs its env switch AND the matching database switch (which only
 * a database owner can change) AND no emergency pause. Missing = off.
 *
 *   NRR_INTEGRATION_DB_SECRET        service identity for server-only adapters (sha256 stored in nrr_private.integration_config)
 *   NRR_INTERNAL_API_SECRET          bearer for /api/internal/* (schedulers and Make callbacks)
 *   NRR_M365_REPLIES_ENABLED=true    real one-to-one email replies through NRR 13
 *   NRR13_SCENARIO_ID                Make scenario id of "NRR 13 — Microsoft 365 Customer Reply" (not yet known)
 *   NRR_M365_MAILBOX                 the Nexai Microsoft 365 shared mailbox that sends replies
 *   NRR_SMS_REPLIES_ENABLED=true     real one-to-one SMS replies through NRR 07 (also needs the SMS switches)
 *   NRR_PRESEND_CHECK_ENABLED=true   may run NRR 09C (scenario 9339212) for a pre-send device check
 *   NRR09C_SCENARIO_ID               default 9339212
 *   NRR_FOLLOWUP_DISPATCH_ENABLED    real follow-up dispatch (Brevo email, NRR 07 SMS)
 *   NRR_ATLAS_ASSIST_MAKE_ENABLED    conversation_assist through NRR 10 (also needs NRR_ATLAS_MAKE_ENABLED)
 *   NRR_CONVERSATION_PUSH_ENABLED    real web push for conversation alerts (needs VAPID)
 *   NRR_HANDOVER_DELIVERY_ENABLED    real handover emails through NRR 13
 */
import { makeApiConfig } from "@/lib/integrations/make-api";

type Env = Record<string, string | undefined>;
const on = (env: Env, k: string) => env[k] === "true";
const id = (raw: string | undefined, def: number | null) => { const n = Number(raw ?? def ?? NaN); return Number.isInteger(n) && n > 0 ? n : def; };
const EMAIL = /^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$/;

export const NRR09C_DEFAULT_SCENARIO_ID = 9339212;
export const NRR10_SCENARIO_ID = 9299508;

export interface LiveConfig {
  secret: string | null;
  internalApiSecret: string | null;
  make: boolean;
  email: { enabled: boolean; scenarioId: number | null; mailbox: string | null };
  sms: { enabled: boolean; deviceRef: string | null };
  presend: { enabled: boolean; scenarioId: number };
  followups: boolean;
  atlasAssist: boolean;
  push: boolean;
  handover: boolean;
}

export function liveConfig(env: Env = process.env): LiveConfig {
  const secret = env.NRR_INTEGRATION_DB_SECRET && env.NRR_INTEGRATION_DB_SECRET.length >= 32 ? env.NRR_INTEGRATION_DB_SECRET : null;
  const make = makeApiConfig(env) !== null;
  const mailbox = env.NRR_M365_MAILBOX?.trim().toLowerCase() ?? "";
  const device = env.NRR_SMS_DEVICE_ID?.trim() ?? "";
  const smsLive = on(env, "NRR_SMS_ENABLED") && on(env, "NRR_SMS_MAKE_ENABLED") && on(env, "NRR_SMS_SEND_ENABLED");
  return {
    secret,
    internalApiSecret: env.NRR_INTERNAL_API_SECRET && env.NRR_INTERNAL_API_SECRET.length >= 32 ? env.NRR_INTERNAL_API_SECRET : null,
    make,
    email: { enabled: on(env, "NRR_M365_REPLIES_ENABLED") && make && !!secret, scenarioId: id(env.NRR13_SCENARIO_ID, null), mailbox: EMAIL.test(mailbox) ? mailbox : null },
    sms: { enabled: on(env, "NRR_SMS_REPLIES_ENABLED") && smsLive && !!secret && !!env.NRR_MAKE_SMS_SEND_WEBHOOK_URL, deviceRef: /^[A-Za-z0-9_-]{4,100}$/.test(device) ? device : null },
    presend: { enabled: on(env, "NRR_PRESEND_CHECK_ENABLED") && make && !!secret, scenarioId: id(env.NRR09C_SCENARIO_ID, NRR09C_DEFAULT_SCENARIO_ID)! },
    followups: on(env, "NRR_FOLLOWUP_DISPATCH_ENABLED") && !!secret,
    atlasAssist: on(env, "NRR_ATLAS_ASSIST_MAKE_ENABLED") && on(env, "NRR_ATLAS_MAKE_ENABLED") && make,
    push: on(env, "NRR_CONVERSATION_PUSH_ENABLED") && !!secret,
    handover: on(env, "NRR_HANDOVER_DELIVERY_ENABLED") && make && !!secret,
  };
}

/** Why a live email reply can't be sent from this server (empty = this server is ready; the database decides the rest). */
export function emailReadiness(c: LiveConfig): string[] {
  const r: string[] = [];
  if (!c.make) r.push("Make API (MAKE_API_ZONE, MAKE_API_TOKEN) isn't configured.");
  if (!c.secret) r.push("NRR_INTEGRATION_DB_SECRET isn't set.");
  if (!c.email.scenarioId) r.push("NRR13_SCENARIO_ID isn't set (NRR 13 hasn't been created in Make).");
  if (!c.email.mailbox) r.push("NRR_M365_MAILBOX isn't set.");
  if (!c.email.enabled) r.push("NRR_M365_REPLIES_ENABLED isn't true.");
  return r;
}
export function smsReadiness(c: LiveConfig): string[] {
  const r: string[] = [];
  if (!c.secret) r.push("NRR_INTEGRATION_DB_SECRET isn't set.");
  if (!c.sms.deviceRef) r.push("NRR_SMS_DEVICE_ID isn't set.");
  if (!c.presend.enabled) r.push("NRR_PRESEND_CHECK_ENABLED isn't true (NRR 09C can't be run).");
  if (!c.sms.enabled) r.push("NRR_SMS_REPLIES_ENABLED and the three SMS switches aren't all true.");
  return r;
}
