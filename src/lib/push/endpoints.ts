/**
 * Only real browser push services may receive our requests. The server POSTs
 * to the endpoint a browser gives it, so without this allowlist a caller could
 * make the server send requests to any URL (server-side request forgery).
 */
const EXACT_HOSTS = new Set(["fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com"]);
const HOST_SUFFIXES = [".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];

export function isAllowedPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  return EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((s) => host.endsWith(s));
}

export const BASE64URL_KEY = {
  p256dh: /^[A-Za-z0-9_-]{80,100}={0,2}$/,
  auth: /^[A-Za-z0-9_-]{16,32}={0,2}$/,
};
