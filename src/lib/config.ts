/**
 * Runtime configuration and application mode.
 *
 * Milestone 1 ALWAYS runs in demo mode: there is no live database, no real
 * authentication and no outbound integrations. Supabase environment variables
 * are only *detected* (never printed) so the Settings page can report whether
 * they have been provided ahead of Milestone 2.
 */

export type DataMode = "demo";

/** The data mode in use. Will become "supabase" once Milestone 2 wires it up. */
export const DATA_MODE: DataMode = "demo";

export const IS_DEMO_MODE = DATA_MODE === "demo";

/**
 * True when the public Supabase URL and anon key are present. These values are
 * public by design; the service-role key must never be exposed to the browser
 * and is only checked server-side (see `getServerConfigStatus`).
 */
export function isSupabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export interface ConfigStatus {
  key: string;
  label: string;
  configured: boolean;
  serverOnly: boolean;
  milestone: number;
}

/**
 * Presence-only status of expected environment variables.
 * Call from Server Components only — values are never returned.
 */
export function getServerConfigStatus(): ConfigStatus[] {
  const has = (name: string) => Boolean(process.env[name]);
  return [
    { key: "NEXT_PUBLIC_SUPABASE_URL", label: "Supabase project URL", configured: has("NEXT_PUBLIC_SUPABASE_URL"), serverOnly: false, milestone: 2 },
    { key: "NEXT_PUBLIC_SUPABASE_ANON_KEY", label: "Supabase anon (public) key", configured: has("NEXT_PUBLIC_SUPABASE_ANON_KEY"), serverOnly: false, milestone: 2 },
    { key: "SUPABASE_SERVICE_ROLE_KEY", label: "Supabase service-role key", configured: has("SUPABASE_SERVICE_ROLE_KEY"), serverOnly: true, milestone: 2 },
    { key: "MAKE_NRR01_WEBHOOK_URL", label: "Make.com NRR 01 webhook", configured: has("MAKE_NRR01_WEBHOOK_URL"), serverOnly: true, milestone: 3 },
    { key: "MAKE_NRR02_WEBHOOK_URL", label: "Make.com NRR 02 webhook", configured: has("MAKE_NRR02_WEBHOOK_URL"), serverOnly: true, milestone: 3 },
    { key: "MAKE_NRR03_WEBHOOK_URL", label: "Make.com NRR 03 webhook", configured: has("MAKE_NRR03_WEBHOOK_URL"), serverOnly: true, milestone: 4 },
    { key: "BREVO_API_KEY", label: "Brevo API key", configured: has("BREVO_API_KEY"), serverOnly: true, milestone: 4 },
    { key: "MAKE_NRR04_WEBHOOK_URL", label: "Make.com NRR 04 webhook", configured: has("MAKE_NRR04_WEBHOOK_URL"), serverOnly: true, milestone: 5 },
  ];
}
