import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/google", () => {
  const font = () => ({ variable: "font", className: "font" });
  return { Inter: font, Montserrat: font, Plus_Jakarta_Sans: font };
});
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { runInNewContext } from "node:vm";
import manifest from "@/app/manifest";
import { isPublicPath, safeNextPath } from "@/lib/auth/paths";
import { metadata } from "@/app/layout";

/*
 * PWA: manifest, icons, Apple metadata, public static files, and the service
 * worker's real code (run in a simulated worker environment).
 */

function pngInfo(path: string) {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), colourType: b[25] };
}

describe("web app manifest", () => {
  const m = manifest();
  it("has the names, standalone display, start URL and scope", () => {
    expect(m).toMatchObject({ name: "Nexai Revenue Recovery", short_name: "Nexai NRR", display: "standalone", start_url: "/", scope: "/", id: "/" });
    expect(m.theme_color).toMatch(/^#[0-9A-F]{6}$/i);
    expect(m.background_color).toBe(m.theme_color);
  });
  it("meets Android install requirements: 192 and 512 icons, plus maskable icons", () => {
    const icons = m.icons!;
    for (const size of ["192x192", "512x512"]) {
      expect(icons.some((i) => i.sizes === size && i.purpose === "any")).toBe(true);
      expect(icons.some((i) => i.sizes === size && i.purpose === "maskable")).toBe(true);
    }
  });
  it.each(manifest().icons!.map((i) => [i.src, i.sizes] as const))("icon %s exists with size %s", (src, sizes) => {
    const { width, height } = pngInfo(`public${src}`);
    expect(`${width}x${height}`).toBe(sizes);
  });
});

describe("icons from the official Nexai logo", () => {
  it("Apple touch icon is 180×180 and opaque (iOS ignores transparency)", () => {
    for (const p of ["src/app/apple-icon.png", "public/icons/apple-touch-icon.png"]) {
      const { width, height, colourType } = pngInfo(p);
      expect([width, height]).toEqual([180, 180]);
      expect(colourType).toBe(2); // RGB, no alpha channel
    }
  });
  it("all home-screen icons are square, opaque navy (no transparent corners)", () => {
    for (const f of ["icon-192", "icon-512", "maskable-192", "maskable-512"]) expect(pngInfo(`public/icons/${f}.png`).colourType).toBe(2);
  });
});

describe("Android notification badge (small icon)", () => {
  // Android renders the badge from its alpha channel only.
  const { PNG } = (() => {
    return {
      PNG: (path: string) => {
        const buf = readFileSync(path);
        const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20), colourType = buf[25], bitDepth = buf[24];
        const chunks: Buffer[] = [];
        for (let i = 8; i < buf.length;) {
          const len = buf.readUInt32BE(i); const type = buf.toString("ascii", i + 4, i + 8);
          if (type === "IDAT") chunks.push(buf.subarray(i + 8, i + 8 + len));
          i += 12 + len;
        }
        const raw = inflateSync(Buffer.concat(chunks));
        const bpp = 4, stride = width * bpp, px = Buffer.alloc(height * stride);
        for (let y = 0; y < height; y++) {
          const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
          for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y > 0 ? px[(y - 1) * stride + x] : 0, c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            px[y * stride + x] = (line[x] + pred) & 255;
          }
        }
        return { width, height, colourType, bitDepth, px };
      },
    };
  })();

  it("is a 96×96 RGBA image: white silhouette, transparent background", () => {
    const img = PNG("public/icons/notification-badge-96.png");
    expect([img.width, img.height, img.colourType, img.bitDepth]).toEqual([96, 96, 6, 8]);
    let transparent = 0, visible = 0, coloured = 0;
    for (let i = 0; i < img.px.length; i += 4) {
      const [r, g, b, a] = img.px.subarray(i, i + 4);
      if (a === 0) transparent++;
      else { visible++; if (r !== 255 || g !== 255 || b !== 255) coloured++; }
    }
    expect(coloured).toBe(0); // monochrome: every visible pixel is white
    expect(transparent / (96 * 96)).toBeGreaterThan(0.6); // mostly transparent, not a filled square or circle
    expect(visible / (96 * 96)).toBeGreaterThan(0.08); // but a real, visible shape
    // corners are empty (so it can't render as a filled square)
    for (const [x, y] of [[0, 0], [95, 0], [0, 95], [95, 95]]) expect(img.px[(y * 96 + x) * 4 + 3]).toBe(0);
  });

  it("is publicly reachable before sign-in and precached by the service worker", () => {
    expect(isPublicPath("/icons/notification-badge-96.png")).toBe(true);
    expect(readFileSync("public/sw.js", "utf8")).toContain('"/icons/notification-badge-96.png"');
  });
});

describe("iPhone Home Screen metadata", () => {
  it("is a capable web app titled Nexai NRR with a non-overlapping status bar", () => {
    expect(metadata.appleWebApp).toEqual({ capable: true, title: "Nexai NRR", statusBarStyle: "black" });
    expect(metadata.applicationName).toBe("Nexai Revenue Recovery");
  });
});

describe("public static PWA files", () => {
  it("are reachable before sign-in", () => {
    for (const p of ["/sw.js", "/manifest.webmanifest", "/offline.html", "/icons/icon-192.png", "/brand/nexai-mark.png"]) expect(isPublicPath(p)).toBe(true);
  });
  it("don't open up anything else", () => {
    for (const p of ["/", "/settings", "/api/push/test", "/sw.js.map", "/icons", "/replies-leads"]) expect(isPublicPath(p)).toBe(false);
    expect(safeNextPath("/sw.js")).toBe("/");
  });
  it("offline page contains no data, scripts beyond reload, or external resources", () => {
    const html = readFileSync("public/offline.html", "utf8");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script/);
    expect(html).toContain("You&rsquo;re offline");
  });
});

// --------------------------------------------------------------------------- service worker
function loadServiceWorker(opts: { offline?: boolean } = {}) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const store = new Map<string, Map<string, unknown>>();
  const cacheFor = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name)!;
    const key = (r: unknown) => (typeof r === "string" ? r : (r as { url: string }).url);
    return {
      addAll: async (urls: string[]) => urls.forEach((u) => m.set(new URL(u, "https://dash.test").href, `cached:${u}`)),
      match: async (r: unknown) => m.get(new URL(key(r), "https://dash.test").href),
      put: async (r: unknown, v: unknown) => void m.set(new URL(key(r), "https://dash.test").href, v),
    };
  };
  const fetchMock = vi.fn(async (r: { url: string }) => {
    if (opts.offline) throw new TypeError("Failed to fetch");
    return { ok: true, type: "basic", headers: new Headers(), url: r.url, clone() { return this; } };
  });
  const showNotification = vi.fn(async () => undefined);
  const windowClient = { url: "https://dash.test/settings", focus: vi.fn(async function (this: unknown) { return windowClient; }), navigate: vi.fn(async () => undefined) };
  const self = {
    location: { origin: "https://dash.test" },
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; },
    skipWaiting: vi.fn(async () => undefined),
    registration: { showNotification, pushManager: { subscribe: vi.fn() } },
    clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => [] as unknown[]), openWindow: vi.fn(async () => undefined) },
  };
  const caches = {
    open: async (n: string) => cacheFor(n),
    keys: async () => [...store.keys()],
    delete: async (n: string) => store.delete(n),
    match: async (r: string, o: { cacheName: string }) => cacheFor(o.cacheName).match(r),
  };
  runInNewContext(readFileSync("public/sw.js", "utf8"), { self, caches, fetch: fetchMock, URL, Headers, Promise, console });
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    let responded: Promise<unknown> | undefined;
    const waits: Promise<unknown>[] = [];
    listeners[type]({ ...event, respondWith: (p: Promise<unknown>) => { responded = p; }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    return { responded: responded ? await responded : undefined, intercepted: responded !== undefined };
  };
  const request = (path: string, mode = "cors", method = "GET") => ({ url: `https://dash.test${path}`, mode, method });
  return { dispatch, request, store, fetchMock, showNotification, self, windowClient };
}

describe("service worker: caching", () => {
  it("precaches only the offline page and public brand assets", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("install", {});
    const cached = [...sw.store.values()].flatMap((m) => [...m.keys()]).map((u) => new URL(u).pathname).sort();
    expect(cached).toEqual(["/brand/nexai-mark.png", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/notification-badge-96.png", "/offline.html"]);
  });

  it.each([
    ["/api/push/test", "cors", "POST"], ["/api/nrr04/analyse-reply", "cors", "GET"], ["/replies-leads?_rsc=abc", "cors", "GET"],
    ["/auth/v1/token", "cors", "GET"], ["/customer-databases", "cors", "GET"],
  ])("never intercepts or caches %s", async (path, mode, method) => {
    const sw = loadServiceWorker();
    const r = await sw.dispatch("fetch", { request: sw.request(path, mode, method) });
    expect(r.intercepted).toBe(false);
    expect([...sw.store.values()].flatMap((m) => [...m.keys()])).toHaveLength(0);
  });

  it("loads pages from the network and never stores them", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("install", {});
    const before = [...sw.store.values()].reduce((n, m) => n + m.size, 0);
    const r = await sw.dispatch("fetch", { request: sw.request("/replies-leads", "navigate") });
    expect(sw.fetchMock).toHaveBeenCalled();
    expect((r.responded as { url: string }).url).toBe("https://dash.test/replies-leads");
    expect([...sw.store.values()].reduce((n, m) => n + m.size, 0)).toBe(before);
  });

  it("shows the static offline page when a page can't load offline", async () => {
    const sw = loadServiceWorker({ offline: true });
    await sw.dispatch("install", {}).catch(() => undefined);
    // install fetches nothing itself in this simulation (addAll is local), so the offline page is available
    const r = await sw.dispatch("fetch", { request: sw.request("/", "navigate") });
    expect(r.responded).toBe("cached:/offline.html");
  });

  it("caches hashed build assets (public code, no data)", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("fetch", { request: sw.request("/_next/static/chunks/app-abc123.js") });
    expect([...sw.store.values()].flatMap((m) => [...m.keys()])).toContain("https://dash.test/_next/static/chunks/app-abc123.js");
  });

  it("ignores other sites entirely", async () => {
    const sw = loadServiceWorker();
    const r = await sw.dispatch("fetch", { request: { url: "https://owjllllafgxokjwuqjlr.supabase.co/auth/v1/user", mode: "cors", method: "GET" } });
    expect(r.intercepted).toBe(false);
  });
});

describe("service worker: notifications", () => {
  it("uses the full-colour icon as the large image and the monochrome silhouette as the Android badge", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("push", { data: { json: () => ({ title: "T", body: "B", url: "/" }) } });
    const opts = (sw.showNotification.mock.calls[0] as unknown as [string, { icon: string; badge: string }])[1];
    expect(opts.icon).toBe("/icons/icon-192.png");
    expect(opts.badge).toBe("/icons/notification-badge-96.png");
    expect(opts.badge).not.toBe(opts.icon);
  });

  it("shows the pushed notification with the Nexai icon", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("push", { data: { json: () => ({ title: "Nexai Revenue Recovery", body: "New interested lead — tap to review.", url: "/replies-leads?reply=1", tag: "x" }) } });
    expect(sw.showNotification).toHaveBeenCalledWith("Nexai Revenue Recovery", expect.objectContaining({
      body: "New interested lead — tap to review.", icon: "/icons/icon-192.png", data: { url: "/replies-leads?reply=1" },
    }));
  });
  it("falls back to generic text for an empty or malformed push", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("push", { data: { json: () => { throw new Error("bad"); } } });
    expect(sw.showNotification).toHaveBeenCalledWith("Nexai Revenue Recovery", expect.objectContaining({ body: "You have a new alert — tap to review.", data: { url: "/" } }));
  });
  it("never lets a notification open another site", async () => {
    const sw = loadServiceWorker();
    await sw.dispatch("push", { data: { json: () => ({ title: "T", body: "B", url: "https://evil.example/" }) } });
    expect(sw.showNotification).toHaveBeenCalledWith("T", expect.objectContaining({ data: { url: "/" } }));
  });
  it("tapping opens the dashboard path in a new window when the app isn't open", async () => {
    const sw = loadServiceWorker();
    const close = vi.fn();
    await sw.dispatch("notificationclick", { notification: { close, data: { url: "/replies-leads?reply=1" } } });
    expect(close).toHaveBeenCalled();
    expect(sw.self.clients.openWindow).toHaveBeenCalledWith("https://dash.test/replies-leads?reply=1");
  });
  it("tapping focuses an open app window and navigates it", async () => {
    const sw = loadServiceWorker();
    sw.self.clients.matchAll.mockResolvedValueOnce([sw.windowClient]);
    await sw.dispatch("notificationclick", { notification: { close: vi.fn(), data: { url: "//evil.example" } } });
    expect(sw.windowClient.focus).toHaveBeenCalled();
    expect(sw.windowClient.navigate).toHaveBeenCalledWith("https://dash.test/");
    expect(sw.self.clients.openWindow).not.toHaveBeenCalled();
  });
});

describe("service worker: updates", () => {
  it("activates new versions immediately and deletes old caches", async () => {
    const sw = loadServiceWorker();
    sw.store.set("nrr-sw-v1-static", new Map([["https://dash.test/old", "x"]]));
    await sw.dispatch("install", {});
    await sw.dispatch("activate", {});
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    expect(sw.self.clients.claim).toHaveBeenCalled();
    expect([...sw.store.keys()]).toEqual(["nrr-sw-v2-static"]);
  });
});
