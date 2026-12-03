/*
 * Nexai Revenue Recovery service worker.
 *
 * Caching (privacy first):
 *  - Caches ONLY public static files: the offline page, app icons and the
 *    hashed build assets under /_next/static/ (code and styles, no data).
 *  - Never caches pages, API responses, Server Action or RSC responses, or
 *    anything that may contain customer or account data. Those requests are
 *    not intercepted at all, so Supabase sign-in, cookies and the API behave
 *    exactly as without a service worker.
 *  - Never stores authentication tokens.
 *  - When a page can't load because the device is offline, a static offline
 *    page is shown instead (it contains no data).
 *
 * Push: shows the notification sent by our server (generic text only) and,
 * when tapped, opens the in-app path it carries. The dashboard still requires
 * a signed-in session to show anything.
 */

const VERSION = "nrr-sw-v2";
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_URL = "/offline.html";
// Large notification icon: the full-colour Nexai app icon.
const NOTIFICATION_ICON = "/icons/icon-192.png";
// Android small icon (status bar / notification header): a WHITE silhouette on a
// TRANSPARENT background. Android uses only its alpha channel; an opaque or
// full-colour image shows as a plain white circle.
const NOTIFICATION_BADGE = "/icons/notification-badge-96.png";
const PRECACHE = [OFFLINE_URL, NOTIFICATION_ICON, NOTIFICATION_BADGE, "/icons/icon-512.png", "/brand/nexai-mark.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(url) {
  return url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname.startsWith("/brand/");
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Page navigations: always the network (never cached). Offline → static offline page.
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL, { cacheName: STATIC_CACHE })));
    return;
  }

  // Hashed static build assets and icons: cache-first (public, immutable, no data).
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok && response.type === "basic" && !response.headers.has("set-cookie")) cache.put(request, response.clone());
        return response;
      }),
    );
  }
  // Everything else (API, data, RSC, sign-in): not intercepted.
});

/** Only in-app paths may be opened from a notification. */
function safePath(value) {
  if (typeof value !== "string") return "/";
  const v = value.trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /[\u0000-\u001f]/.test(v)) return "/";
  return v;
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 120) : "Nexai Revenue Recovery";
  const body = typeof data.body === "string" && data.body ? data.body.slice(0, 240) : "You have a new alert — tap to review.";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: NOTIFICATION_ICON,
      badge: NOTIFICATION_BADGE,
      tag: typeof data.tag === "string" ? data.tag.slice(0, 64) : undefined,
      data: { url: safePath(data.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(safePath(event.notification.data && event.notification.data.url), self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          return client.focus().then((c) => (c && "navigate" in c ? c.navigate(target) : c));
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});

// The browser replaced our subscription (keys rotated or expired): register the new one.
self.addEventListener("pushsubscriptionchange", (event) => {
  const options = event.oldSubscription && event.oldSubscription.options;
  if (!options || !options.applicationServerKey) return;
  event.waitUntil(
    self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey })
      .then((sub) => fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subscription: sub.toJSON(), device_label: "This device (renewed)" }),
      }))
      .catch(() => undefined),
  );
});
