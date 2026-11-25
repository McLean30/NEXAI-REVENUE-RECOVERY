/**
 * Runtime configuration and application mode.
 *
 * LIVE mode — when the public Supabase URL and publishable key are configured:
 *   real staff sign-in, data stored in Supabase and protected by Row Level
 *   Security. The fictional demo store is never used.
 *
 * DEMO mode — when Supabase is not configured: fictional data held only in the
 *   browser's localStorage, no sign-in. Demo mode has no Supabase credentials,
 *   so it physically cannot read or write production data.
 *
 * NEXT_PUBLIC_ values are inlined at build time, so the mode is fixed per build.
 */

export type DataMode = "demo" | "live";

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
/** Publishable (public) key. Safe for the browser: access is enforced by RLS. */
export const SUPABASE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export const DATA_MODE: DataMode = isSupabaseConfigured() ? "live" : "demo";
export const IS_DEMO_MODE = DATA_MODE === "demo";
export const IS_LIVE_MODE = DATA_MODE === "live";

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
  return [
    { key: "NEXT_PUBLIC_SUPABASE_URL", label: "Supabase project URL", configured: has("NEXT_PUBLIC_SUPABASE_URL"), serverOnly: false, milestone: "2A" },
    { key: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", label: "Supabase publishable key", configured: has("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") || has("NEXT_PUBLIC_SUPABASE_ANON_KEY"), serverOnly: false, milestone: "2A" },
    { key: "MAKE_NRR01_WEBHOOK_URL", label: "Make.com NRR 01 webhook", configured: has("MAKE_NRR01_WEBHOOK_URL"), serverOnly: true, milestone: "3" },
    { key: "MAKE_NRR02_WEBHOOK_URL", label: "Make.com NRR 02 webhook", configured: has("MAKE_NRR02_WEBHOOK_URL"), serverOnly: true, milestone: "3" },
    { key: "MAKE_NRR03_WEBHOOK_URL", label: "Make.com NRR 03 webhook", configured: has("MAKE_NRR03_WEBHOOK_URL"), serverOnly: true, milestone: "4" },
    { key: "BREVO_API_KEY", label: "Brevo API key", configured: has("BREVO_API_KEY"), serverOnly: true, milestone: "4" },
    { key: "MAKE_NRR04_WEBHOOK_URL", label: "Make.com NRR 04 webhook", configured: has("MAKE_NRR04_WEBHOOK_URL"), serverOnly: true, milestone: "5" },
  ];
}
