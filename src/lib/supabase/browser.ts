"use client";

import { createBrowserClient } from "@supabase/ssr";
import { SESSION_COOKIE_OPTIONS } from "./cookie-options";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/config";
import type { Database } from "@/lib/types/database";

let client: ReturnType<typeof createBrowserClient<Database>> | null = null;

/**
 * Browser Supabase client. Used only to watch the auth session (token refresh
 * and expiry). All Revenue Recovery data is read and written on the server.
 */
export function getSupabaseBrowserClient() {
  client ??= createBrowserClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { cookieOptions: SESSION_COOKIE_OPTIONS });
  return client;
}
