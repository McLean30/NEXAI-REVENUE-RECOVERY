/**
 * Server switches and limits for SMS. Everything is OFF unless explicitly
 * enabled, and live sending needs two separate switches plus database-side
 * activation. Values are read on the server only (never NEXT_PUBLIC_).
 *
 *   NRR_SMS_ENABLED=true            SMS features visible/usable (simulation only)
 *   NRR_SMS_MAKE_ENABLED=true       may call the Make NRR 07 webhook (in simulation unless the next switch is on)
 *   NRR_SMS_SEND_ENABLED=true       live sending (also requires NRR_SMS_ENABLED and NRR_SMS_MAKE_ENABLED)
 *   NRR_MAKE_SMS_SEND_WEBHOOK_URL   NRR 07 webhook (https://*.make.com only)
 *   NRR_SMS_DEVICE_ID               the authorised Textbee device id
 *   NRR_SMS_BATCH_SIZE              messages per NRR 07 request (default 10, max 50 = NRR 07's own limit;
 *                                   keep it small: NRR waits 30 s for NRR 07, which calls Textbee once per message)
 *   NRR_SMS_DAILY_LIMIT             per client per day (default 100, max 1000)
 *   (Per-device daily limits are set per phone on SMS Health and enforced in the database.)
 *   NRR_SMS_QUIET_START / _END      hours (Europe/London), default 20 and 9
 *   NRR_SMS_INBOUND_ENABLED=true    accept incoming SMS / delivery / device-health events
 */

export interface SmsConfig {
  enabled: boolean;
  makeEnabled: boolean;
  sendEnabled: boolean;
  /** True unless every live switch is on. */
  simulation: boolean;
  inboundEnabled: boolean;
  provider: "textbee";
  deviceId: string | null;
  batchSize: number;
  dailyLimit: number;
  quietStartHour: number;
  quietEndHour: number;
}

const int = (raw: string | undefined, def: number, min: number, max: number) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : def;
};

export function readSmsConfig(env: Record<string, string | undefined> = process.env): SmsConfig {
  const enabled = env.NRR_SMS_ENABLED === "true";
  const makeEnabled = enabled && env.NRR_SMS_MAKE_ENABLED === "true";
  const sendEnabled = makeEnabled && env.NRR_SMS_SEND_ENABLED === "true";
  const device = env.NRR_SMS_DEVICE_ID?.trim();
  return {
    enabled,
    makeEnabled,
    sendEnabled,
    simulation: !sendEnabled,
    inboundEnabled: env.NRR_SMS_INBOUND_ENABLED === "true",
    provider: "textbee",
    deviceId: device && /^[A-Za-z0-9_-]{4,100}$/.test(device) ? device : null,
    batchSize: int(env.NRR_SMS_BATCH_SIZE, 10, 1, 50),
    dailyLimit: int(env.NRR_SMS_DAILY_LIMIT, 100, 1, 1000),
    quietStartHour: int(env.NRR_SMS_QUIET_START, 20, 0, 23),
    quietEndHour: int(env.NRR_SMS_QUIET_END, 9, 0, 23),
  };
}

/** Hour of day in Europe/London (handles BST). */
export function londonHour(at: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }).format(at)) % 24;
}

/** True during quiet hours (e.g. 20:00–09:00 London time), when nothing may be sent. */
export function inQuietHours(at: Date, startHour: number, endHour: number): boolean {
  const h = londonHour(at);
  if (startHour === endHour) return false;
  return startHour > endHour ? h >= startHour || h < endHour : h >= startHour && h < endHour;
}
