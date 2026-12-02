/* PWA and push plumbing, end to end in Chromium, against a LIVE-mode production build.
 * Needs no account and creates nothing: it checks everything reachable while
 * signed out (install requirements, service worker, caching, offline page,
 * push API protection, mobile layout).
 *   NRR_DEMO_MODE=false npm run build && NRR_DEMO_MODE=false npx next start -p 3100
 *   BASE_URL=http://127.0.0.1:3100 node scripts/e2e-pwa.cjs   (SHOT=<dir> to save screenshots) */
const { chromium, devices } = require("playwright");

const BASE = process.env.BASE_URL || "http://127.0.0.1:3100";
let failed = 0;
const check = (name, ok, extra) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && extra !== undefined ? ` (${JSON.stringify(extra)})` : ""}`); if (!ok) failed++; };

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  // Count any permission prompt or push subscription attempt made without a user gesture.
  await context.addInitScript(() => {
    window.__prompts = 0;
    if (window.Notification) { const orig = Notification.requestPermission; Notification.requestPermission = function (...a) { window.__prompts++; return orig.apply(this, a); }; }
    if (window.PushManager) { const orig = PushManager.prototype.subscribe; PushManager.prototype.subscribe = function (...a) { window.__prompts++; return orig.apply(this, a); }; }
  });
  const page = await context.newPage();
  const external = [];
  page.on("request", (r) => { if (/make\.com|brevo|push\.apple|fcm\.googleapis|mozilla\.com\/wpush/.test(r.url())) external.push(r.url()); });

  // ---- public static files (reachable signed out)
  const manifestRes = await page.request.get(`${BASE}/manifest.webmanifest`, { maxRedirects: 0 });
  const manifest = await manifestRes.json().catch(() => null);
  check("manifest served before sign-in", manifestRes.status() === 200 && /manifest\+json|application\/json/.test(manifestRes.headers()["content-type"] || ""), manifestRes.status());
  check("manifest: names, standalone, start URL, scope", manifest?.name === "Nexai Revenue Recovery" && manifest?.short_name === "Nexai NRR" && manifest?.display === "standalone" && manifest?.start_url === "/" && manifest?.scope === "/");
  for (const icon of manifest?.icons || []) {
    const r = await page.request.get(BASE + icon.src, { maxRedirects: 0 });
    check(`icon ${icon.src} (${icon.purpose}) served as PNG`, r.status() === 200 && r.headers()["content-type"] === "image/png");
  }
  const sw = await page.request.get(`${BASE}/sw.js`, { maxRedirects: 0 });
  const swh = sw.headers();
  check("sw.js served before sign-in, never cached, scoped to /", sw.status() === 200 && /no-store/.test(swh["cache-control"] || "") && swh["service-worker-allowed"] === "/" && /javascript/.test(swh["content-type"] || ""), [sw.status(), swh["cache-control"]]);
  check("offline page served before sign-in", (await page.request.get(`${BASE}/offline.html`, { maxRedirects: 0 })).status() === 200);

  // ---- sign-in page: metadata, no prompts, service worker
  await page.goto(`${BASE}/`);
  await page.waitForURL(/\/sign-in/);
  const head = await page.evaluate(() => ({
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute("href"),
    apple: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href"),
    capable: document.querySelector('meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content"),
    title: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content"),
    status: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.getAttribute("content"),
    theme: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
  }));
  check("page links the manifest", head.manifest === "/manifest.webmanifest", head);
  check("iPhone: apple-touch-icon, web-app-capable, title Nexai NRR, status bar", Boolean(head.apple) && head.capable === "yes" && head.title === "Nexai NRR" && head.status === "black", head);
  check("theme colour is Nexai navy", /^#14263d$/i.test(head.theme || ""), head.theme);
  const apple = await page.request.get(BASE + (head.apple || "/apple-icon.png").split("?")[0]);
  check("apple-touch-icon served", apple.status() === 200);

  const reg = await page.evaluate(async () => {
    const r = await Promise.race([navigator.serviceWorker.ready, new Promise((res) => setTimeout(() => res(null), 10000))]);
    return r ? { scope: r.scope, active: Boolean(r.active) } : null;
  });
  check("service worker registers and activates (scope /)", reg?.active === true && reg.scope === `${BASE}/`, reg);
  check("no notification permission prompt or subscription without a tap", (await page.evaluate(() => window.__prompts)) === 0);
  // (Headless Chromium reports "denied" by default; what matters is that it was never granted or asked for.)
  check("permission not granted by loading the page", (await page.evaluate(() => Notification.permission)) !== "granted");

  // ---- Chrome's own installability check (the same criteria Android uses)
  const cdp = await context.newCDPSession(page);
  await page.reload();
  await page.waitForLoadState("networkidle");
  const inst = await cdp.send("Page.getInstallabilityErrors");
  check("Chrome reports the app installable (no installability errors)", inst.installabilityErrors.length === 0, inst.installabilityErrors);
  const appManifest = await cdp.send("Page.getAppManifest");
  check("Chrome parses the manifest without errors", appManifest.errors.length === 0, appManifest.errors);

  // ---- caches hold only public static files
  const cached = await page.evaluate(async () => {
    const out = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  check("caches contain only static public files", cached.length > 0 && cached.every((p) => p === "/offline.html" || p.startsWith("/icons/") || p.startsWith("/brand/") || p.startsWith("/_next/static/")), cached.filter((p) => !p.startsWith("/_next/static/")));

  // ---- offline: friendly static page, no data
  await context.setOffline(true);
  await page.goto(`${BASE}/replies-leads`).catch(() => undefined);
  const offlineText = await page.locator("body").innerText().catch(() => "");
  check("offline navigation shows the static offline page", /You.re offline/.test(offlineText) && !/Reply|Lead|Client/.test(offlineText.replace(/Revenue Recovery/g, "")), offlineText.slice(0, 80));
  await context.setOffline(false);

  // ---- push API: refused without a session, and cross-site
  for (const p of ["subscribe", "unsubscribe", "devices", "preferences", "test"]) {
    const r = await page.request.post(`${BASE}/api/push/${p}`, { data: {}, headers: { origin: BASE } });
    check(`/api/push/${p} → 401 signed out`, r.status() === 401);
  }
  const cross = await page.request.post(`${BASE}/api/push/test`, { data: {}, headers: { origin: "https://evil.example" } });
  check("cross-site push request refused", cross.status() === 401 || cross.status() === 403);

  // ---- installed app start: start_url "/" and deep links open sign-in, keeping the destination
  // (Chromium here can't emulate display-mode: standalone; installability is checked above instead.)
  for (const path of ["/", "/campaign-studio", "/replies-leads?reply=11111111-1111-4111-8111-111111111111", "/settings"]) {
    await page.goto(BASE + path);
    await page.waitForURL(/\/sign-in/);
    const next = new URL(page.url()).searchParams.get("next");
    check(`app start ${path} → sign-in${path === "/" ? "" : " (returns there after)"}`, path === "/" ? next === null : next === path);
  }
  check("sign-in: one password field, no email field", (await page.locator('input[type="password"]').count()) === 1 && (await page.locator('input[type="email"]').count()) === 0);

  // ---- phones
  for (const name of ["iPhone 13", "iPhone SE", "Pixel 7"]) {
    const ctx = await browser.newContext({ ...devices[name] });
    const p = await ctx.newPage();
    await p.goto(`${BASE}/sign-in`);
    const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check(`${name}: sign-in fits the screen`, fits);
    if (process.env.SHOT && name === "iPhone 13") await p.screenshot({ path: `${process.env.SHOT}/pwa-sign-in-iphone.png` });
    await p.goto(`${BASE}/offline.html`);
    check(`${name}: offline page fits the screen`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await ctx.close();
  }

  check("no requests to Make.com, Brevo or push services from the browser", external.length === 0, external);
  await browser.close();
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
})();
