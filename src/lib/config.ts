/**
 * Runtime configuration and application mode.
 *
 * LIVE mode (the default): single-owner, password-only sign-in. The password
 *   belongs to the owner's Supabase Auth account (set privately in Supabase);
 *   the server supplies that account's email from NRR_OWNER_EMAIL. All data is
 *   in Supabase under Row Level Security. If the Supabase variables are
 *   missing, the dashboard shows a "configuration required" screen. It never
 *   falls back to fictional data.
 *
 * DEMO mode: only when NRR_DEMO_MODE=true is set explicitly (development and
 *   the automated demo test suites). A shared password unlocks FICTIONAL data
 *   held in the browser; demo mode never reads or writes Supabase.
 *
 * The mode is decided on the server (NRR_DEMO_MODE is not exposed to the
 * browser); client components receive it as a prop.
 */

import { isStaging, publicStagingEnv, stagingDatabaseProblem } from "./environment";

export type DataMode = "demo" | "live";

/**
 * A staging deployment (NRR_ENVIRONMENT=staging) that isn't pointed at its own
 * declared Supabase project gets NO database settings at all, so it can never
 * reach Production's records (see lib/environment.ts).
 */
export const STAGING_DATABASE_PROBLEM = stagingDatabaseProblem(publicStagingEnv(), process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
export const IS_STAGING = isStaging(publicStagingEnv());
export const SUPABASE_URL = STAGING_DATABASE_PROBLEM ? "" : (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
/** Publishable (public) key. Safe for the browser: access is enforced by RLS. */
export const SUPABASE_PUBLISHABLE_KEY = STAGING_DATABASE_PROBLEM ? "" :
  (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "");

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

/** Explicit development/demo switch (server-side environment variable). */
export function isDemoModeRequested(): boolean {
  return process.env.NRR_DEMO_MODE === "true";
}

export const DATA_MODE: DataMode = isDemoModeRequested() ? "demo" : "live";
export const IS_DEMO_MODE = DATA_MODE === "demo";
export const IS_LIVE_MODE = DATA_MODE === "live";
/** Live mode without Supabase settings: show a configuration screen, never demo data. */
export const LIVE_CONFIGURATION_MISSING = IS_LIVE_MODE && !isSupabaseConfigured();

/**
 * The single owner account allowed to use live mode (server-only setting).
 * null when unset or malformed: live sign-in and all access are then refused.
 */
export function getOwnerEmail(): string | null {
  const v = process.env.NRR_OWNER_EMAIL?.trim().toLowerCase() ?? "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254 ? v : null;
}

/** Server-only secret for the shared sign-in rate limiter (64 hex characters). null = sign-in disabled. */
export function getLoginThrottleSecret(): string | null {
  const v = process.env.NRR_LOGIN_THROTTLE_SECRET?.trim() ?? "";
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

export interface ConfigStatus {
  key: string;
  label: string;
  configured: boolean;
  serverOnly: boolean;
  milestone: string;
}

/**
 * Presence-only status of expected environment variables.
 * Call from Server Components only — values are never returned.
 */
export function getServerConfigStatus(): ConfigStatus[] {
  const has = (name: string) => Boolean(process.env[name]);
  // Presence and shape only (the endpoints refuse with 503 otherwise): 32+ characters, and the two secrets differ.
  const inboundSecretsOk = (name: "NRR_INBOUND_SIGNING_SECRET" | "NRR_INBOUND_DB_SECRET") => {
    const signing = process.env.NRR_INBOUND_SIGNING_SECRET ?? "";
    const db = process.env.NRR_INBOUND_DB_SECRET ?? "";
    return (process.env[name] ?? "").length >= 32 && signing !== db;
  };
  return [
    { key: "NRR_DEMO_MODE", label: "Demo mode switch", configured: process.env.NRR_DEMO_MODE === "true", serverOnly: true, milestone: "Demo" },
    { key: "NRR_DEMO_ACCESS_PASSWORD", label: "Demo access password", configured: has("NRR_DEMO_ACCESS_PASSWORD"), serverOnly: true, milestone: "Demo" },
    { key: "NRR_OWNER_EMAIL", label: "Owner account (password-only sign-in)", configured: getOwnerEmail() !== null, serverOnly: true, milestone: "Live" },
    { key: "NRR_LOGIN_THROTTLE_SECRET", label: "Sign-in rate limiter secret", configured: getLoginThrottleSecret() !== null, serverOnly: true, milestone: "Live" },
    { key: "NEXT_PUBLIC_VAPID_PUBLIC_KEY", label: "Web Push public key (VAPID)", configured: /^[A-Za-z0-9_-]{87}$/.test(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() ?? ""), serverOnly: false, milestone: "9" },
    { key: "VAPID_PRIVATE_KEY", label: "Web Push private key (VAPID)", configured: /^[A-Za-z0-9_-]{43}$/.test(process.env.VAPID_PRIVATE_KEY?.trim() ?? ""), serverOnly: true, milestone: "9" },
    { key: "VAPID_SUBJECT", label: "Web Push contact (VAPID subject)", configured: has("VAPID_SUBJECT"), serverOnly: true, milestone: "9" },
    { key: "NEXT_PUBLIC_SUPABASE_URL", label: "Supabase project URL", configured: has("NEXT_PUBLIC_SUPABASE_URL"), serverOnly: false, milestone: "2A" },
    { key: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", label: "Supabase publishable key", configured: has("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") || has("NEXT_PUBLIC_SUPABASE_ANON_KEY"), serverOnly: false, milestone: "2A" },
    { key: "MAKE_NRR01_WEBHOOK_URL", label: "Make.com NRR 01 webhook", configured: has("MAKE_NRR01_WEBHOOK_URL"), serverOnly: true, milestone: "3" },
    { key: "MAKE_NRR02_WEBHOOK_URL", label: "Make.com NRR 02 webhook", configured: has("MAKE_NRR02_WEBHOOK_URL"), serverOnly: true, milestone: "3" },
    { key: "MAKE_NRR03_WEBHOOK_URL", label: "Make.com NRR 03 webhook", configured: has("MAKE_NRR03_WEBHOOK_URL"), serverOnly: true, milestone: "4" },
    { key: "BREVO_API_KEY", label: "Brevo API key (verifies senders and live drafts; sends approved campaigns)", configured: has("BREVO_API_KEY"), serverOnly: true, milestone: "4" },
    { key: "NRR_CAMPAIGN_SENDING_ENABLED", label: "Live campaign sending switch (off until a real send is authorised)", configured: process.env.NRR_CAMPAIGN_SENDING_ENABLED === "true", serverOnly: true, milestone: "Live sending" },
    { key: "MAKE_NRR04_WEBHOOK_URL", label: "Make.com NRR 04 webhook", configured: has("MAKE_NRR04_WEBHOOK_URL"), serverOnly: true, milestone: "5" },
    { key: "MAKE_NRR05_WEBHOOK_URL", label: "Make.com NRR 05 Brevo audience sync webhook", configured: has("MAKE_NRR05_WEBHOOK_URL"), serverOnly: true, milestone: "Phase 6" },
    { key: "MAKE_BREVO_CLEANUP_WEBHOOK_URL", label: "Make.com Brevo clean-up webhook (optional)", configured: has("MAKE_BREVO_CLEANUP_WEBHOOK_URL") || has("MAKE_NRR07_WEBHOOK_URL"), serverOnly: true, milestone: "Client deletion" },
    { key: "NRR_INBOUND_REPLIES_ENABLED", label: "Reply tracking endpoints switch (off until approved)", configured: process.env.NRR_INBOUND_REPLIES_ENABLED === "true", serverOnly: true, milestone: "Reply tracking" },
    { key: "NRR_INBOUND_SIGNING_SECRET", label: "Reply tracking request signing secret (shared with Make.com; 32+ characters)", configured: inboundSecretsOk("NRR_INBOUND_SIGNING_SECRET"), serverOnly: true, milestone: "Reply tracking" },
    { key: "NRR_INBOUND_DB_SECRET", label: "Reply tracking database secret (server only; 32+ characters, different from the signing secret)", configured: inboundSecretsOk("NRR_INBOUND_DB_SECRET"), serverOnly: true, milestone: "Reply tracking" },
    { key: "NRR_RELAY_API_KEY", label: "Make.com relay API key for reply tracking (x-nrr-relay-key; 43+ characters, separate from the secrets above)", configured: (process.env.NRR_RELAY_API_KEY ?? "").length >= 43 && process.env.NRR_RELAY_API_KEY !== process.env.NRR_INBOUND_SIGNING_SECRET && process.env.NRR_RELAY_API_KEY !== process.env.NRR_INBOUND_DB_SECRET, serverOnly: true, milestone: "Reply tracking" },
    { key: "NRR_REPLY_CAPTURE_ADDRESS", label: "Central reply capture mailbox (reply tracking)", configured: has("NRR_REPLY_CAPTURE_ADDRESS"), serverOnly: true, milestone: "Reply tracking" },
    { key: "MAKE_WEBHOOK_API_KEY", label: "Make.com webhook API key (optional; sent as x-make-apikey)", configured: has("MAKE_WEBHOOK_API_KEY"), serverOnly: true, milestone: "Security" },
  ];
}
