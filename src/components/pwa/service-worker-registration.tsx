"use client";

import { useEffect } from "react";

/**
 * Registers the service worker (production builds only, HTTPS or localhost).
 * Registering never asks for notification permission; that only happens when
 * the owner presses "Enable Push Notifications" in Settings.
 * `updateViaCache: "none"` + no-store headers mean a new sw.js is picked up on
 * the next visit, and it activates immediately (it caches no pages or data, so
 * swapping it can't show stale private content).
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);
  return null;
}
