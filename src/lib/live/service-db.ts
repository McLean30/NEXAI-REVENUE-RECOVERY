import "server-only";
/**
 * The adapters' database identity: the publishable key (no user session) plus
 * the integration secret, which every service function checks. No
 * service-role key is used, and the secret never reaches a browser.
 */
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ServiceDb = any;

export function serviceDb(): ServiceDb {
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}
