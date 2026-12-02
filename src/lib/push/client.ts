/**
 * Browser helpers for Web Push. No permission is requested here; callers do
 * that only in direct response to the owner pressing "Enable Push Notifications".
 */

export type PushSupport =
  | { supported: true }
  | { supported: false; reason: "insecure" | "no_service_worker" | "ios_needs_install" | "unsupported" };

export function isIos(ua = navigator.userAgent, platform = navigator.platform, touch = navigator.maxTouchPoints): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && touch > 1);
}

export function isStandalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function getPushSupport(): PushSupport {
  if (!window.isSecureContext) return { supported: false, reason: "insecure" };
  // On iPhone/iPad, Web Push only exists inside an app added to the Home Screen (iOS 16.4+).
  if (isIos() && !isStandalone()) return { supported: false, reason: "ios_needs_install" };
  if (!("serviceWorker" in navigator)) return { supported: false, reason: "no_service_worker" };
  if (!("PushManager" in window) || !("Notification" in window)) return { supported: false, reason: "unsupported" };
  return { supported: true };
}

export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** A readable name for this device, e.g. "iPhone · Safari". Nothing identifying. */
export function deviceLabel(ua = navigator.userAgent): string {
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet")
    : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : /Linux/.test(ua) ? "Linux computer" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox"
    : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${device} · ${browser}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** POST JSON to a push endpoint; returns the parsed body (or a network error shape). */
export async function pushApi<T extends object>(path: string, body: object = {}): Promise<T | { ok: false; code: string; message: string }> {
  try {
    const res = await fetch(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", credentials: "same-origin",
      signal: AbortSignal.timeout(30_000),
    });
    const data = await res.json().catch(() => null);
    if (data && typeof data === "object") return data as T;
    return { ok: false, code: "unavailable", message: res.status === 401 ? "Your session has ended. Please sign in again." : "The server didn't respond as expected." };
  } catch {
    return { ok: false, code: "network", message: "Network problem: couldn't reach the server. Check your connection and try again." };
  }
}
