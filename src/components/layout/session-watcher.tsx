"use client";

import { useEffect } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { SIGN_IN_PATH } from "@/lib/auth/paths";

/**
 * Detects an ended session while the dashboard is open (expired refresh
 * token, signed out in another tab, account removed) and sends the user to
 * the sign-in page instead of leaving them on a page that can no longer load.
 */
export function SessionWatcher() {
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    const toSignIn = () => {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      // Deliberately a full page load: it discards pages Next.js keeps mounted in
      // memory, which may still hold client data from the ended session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`${SIGN_IN_PATH}?reason=expired&next=${next}`);
    };
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || (event === "TOKEN_REFRESHED" && !session)) toSignIn();
    });
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      const { data: claims } = await supabase.auth.getClaims();
      if (!claims?.claims) toSignIn();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      data.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
