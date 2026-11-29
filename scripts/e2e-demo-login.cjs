/* Password-only demo login, end to end.
 * Usage: E2E_DEMO_PASSWORD=<password> BASE_URL=http://localhost:3000 node scripts/e2e-demo-login.cjs
 * The password comes from the environment and is never printed. */
const { chromium } = require("playwright");
const crypto = require("node:crypto");

const BASE = process.env.BASE_URL || "http://localhost:3000";
// Route requests to a remote (deployed) site through the outbound proxy when one
// is configured; local runs connect directly.
const IS_LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE);
const PROXY_OPT = process.env.HTTPS_PROXY && !IS_LOCAL ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`); };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...PROXY_OPT, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.10" } });
  const page = await ctx.newPage();
  const external = [];
  page.on("request", (r) => { if (/supabase\.co|make\.com|brevo|openai/.test(r.url())) external.push(r.url()); });
  const consoleText = [];
  page.on("console", (m) => consoleText.push(m.text()));

  // 1. Unauthenticated access is redirected.
  for (const p of ["/", "/clients", "/customer-databases", "/settings"]) {
    await page.goto(BASE + p);
    check(`unauthenticated ${p} → sign-in`, new URL(page.url()).pathname === "/sign-in");
  }
  await page.locator('input[name="password"]').waitFor();
  const html = await page.content();
  check("sign-in page has a single password field, no email", (await page.locator("input").evaluateAll((els) => els.filter((e) => e.type !== "hidden").map((e) => e.name))).join() === "password");
  check("sign-in shows DEMO MODE", /demo mode/i.test(await page.locator("body").innerText()));
  check("password not in sign-in HTML", !html.includes(PW));

  // Show/hide toggle.
  const input = page.locator('input[name="password"]');
  await input.fill("abc");
  await page.getByRole("button", { name: "Show password" }).click();
  check("show password reveals text", (await input.getAttribute("type")) === "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  check("hide password masks again", (await input.getAttribute("type")) === "password");

  // 2. Wrong password rejected.
  await input.fill("definitely-wrong");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.locator("form [role=alert]").filter({ hasText: /incorrect password/i }).waitFor({ timeout: 10000 });
  check("wrong password shows error", true);
  check("still on sign-in", new URL(page.url()).pathname === "/sign-in");
  check("no session cookie after wrong password", !(await ctx.cookies()).some((c) => c.name === "nrr_demo_session"));

  // 3. Server Action POST / API POST without a session → 401.
  const post = await ctx.request.post(BASE + "/clients", { headers: { "next-action": "deadbeef" }, data: "x", maxRedirects: 0 });
  check("POST without session → 401", post.status() === 401, String(post.status()));

  // 4. Correct password.
  await page.goto(BASE + "/clients");
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === "/clients", { timeout: 15000 });
  check("correct password → requested page (/clients)", true);
  const cookie = (await ctx.cookies()).find((c) => c.name === "nrr_demo_session");
  check("session cookie HttpOnly", cookie?.httpOnly === true);
  check("session cookie SameSite=Lax", cookie?.sameSite === "Lax");
  if (BASE.startsWith("https://")) check("session cookie Secure on HTTPS", cookie?.secure === true);
  check("cookie expires in ~8h", cookie && Math.abs(cookie.expires - (Date.now() / 1000 + 8 * 3600)) < 120);
  check("cookie does not contain password", cookie && !cookie.value.includes(PW));
  check("cookie not readable by page JS", !(await page.evaluate(() => document.cookie)).includes("nrr_demo_session"));
  await page.getByText(/demo mode/i).first().waitFor();
  check("DEMO MODE indicator visible on dashboard", await page.getByText(/demo mode/i).first().isVisible());

  // 5. Refresh keeps session; all sections reachable.
  await page.reload();
  check("session survives refresh", new URL(page.url()).pathname === "/clients");
  for (const p of ["/", "/clients", "/customer-databases", "/campaign-studio", "/replies-leads", "/revenue-commissions", "/settings"]) {
    const r = await page.goto(BASE + p);
    check(`section ${p} loads`, r.status() === 200 && new URL(page.url()).pathname === p);
  }
  await page.goto(BASE + "/customer-databases");
  await page.getByRole("main").getByText(/fictional demo data/i).first().waitFor({ timeout: 10000 }).catch(() => {});
  check("Customer Databases shows fictional demo data only", /fictional demo data/i.test(await page.getByRole("main").innerText()));
  await page.goto(BASE + "/sign-in");
  check("/sign-in when signed in → dashboard", new URL(page.url()).pathname === "/");

  // Demo client management still works.
  await page.goto(BASE + "/clients");
  await page.getByText(/search clients/i).first().waitFor({ timeout: 10000 }).catch(() => {});
  check("demo clients page renders", /add client/i.test(await page.locator("main").innerText()));

  // Mobile layout: no horizontal overflow, sign-out reachable in drawer.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(BASE + "/");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("no horizontal overflow at 375px", overflow <= 0, `${overflow}px`);
  await page.getByRole("button", { name: /open (navigation|menu)/i }).first().click();
  check("sign out available in mobile menu", await page.getByRole("dialog").getByRole("button", { name: /sign out/i }).isVisible());
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });

  // 6. Expired / forged session is rejected.
  const good = cookie.value;
  const body = Buffer.from(JSON.stringify({ v: 1, iat: 1, exp: 2, sid: "x" })).toString("base64url");
  await ctx.addCookies([{ ...cookie, value: `${body}.${good.split(".")[1]}` }]);
  await page.goto(BASE + "/clients");
  check("forged token → sign-in", new URL(page.url()).pathname === "/sign-in");
  // Correctly signed but expired token (signed with the same derivation the server uses).
  const key = crypto.createHash("sha256").update(`nrr-demo-session-v1:${PW}`).digest();
  const now = Math.floor(Date.now() / 1000);
  const expBody = Buffer.from(JSON.stringify({ v: 1, iat: now - 9 * 3600, exp: now - 3600, sid: crypto.randomUUID() })).toString("base64url");
  const expSig = crypto.createHmac("sha256", key).update(expBody).digest("base64url");
  await ctx.addCookies([{ ...cookie, value: `${expBody}.${expSig}` }]);
  await page.goto(BASE + "/settings");
  check("expired session → sign-in with 'expired' reason", new URL(page.url()).pathname === "/sign-in" && new URL(page.url()).searchParams.get("reason") === "expired");
  // Same signing with a fresh exp works (proves the expired test used a valid signature).
  const okBody = Buffer.from(JSON.stringify({ v: 1, iat: now, exp: now + 600, sid: crypto.randomUUID() })).toString("base64url");
  await ctx.addCookies([{ ...cookie, value: `${okBody}.${crypto.createHmac("sha256", key).update(okBody).digest("base64url")}` }]);
  await page.goto(BASE + "/settings");
  check("control: same signature scheme with valid exp is accepted", new URL(page.url()).pathname === "/settings");

  // 7. Logout.
  await page.getByRole("button", { name: /sign out/i }).first().click();
  await page.waitForURL((u) => u.pathname === "/sign-in", { timeout: 10000 });
  check("logout → sign-in", true);
  check("logout removes cookie", !(await ctx.cookies()).some((c) => c.name === "nrr_demo_session"));
  await page.goto(BASE + "/clients");
  check("after logout dashboard is blocked", new URL(page.url()).pathname === "/sign-in");

  // 8. Rate limiting (separate IP). Skip on deployed sites, where the real IP is used
  // and a lockout would block the tester for 15 minutes.
  if (!process.env.E2E_SKIP_RATE_LIMIT) {
  const ctx2 = await browser.newContext({ ...PROXY_OPT, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.77" } });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + "/sign-in");
  let lastMsg = "";
  for (let i = 0; i < 6; i++) {
    await p2.locator('input[name="password"]').fill(`wrong-${i}`);
    await p2.getByRole("button", { name: /sign in/i }).click();
    await p2.waitForTimeout(900);
    lastMsg = await p2.locator("form [role=alert]").last().innerText().catch(() => "");
  }
  check("6th wrong attempt is rate-limited", /too many/i.test(lastMsg));
  await p2.locator('input[name="password"]').fill(PW);
  await p2.getByRole("button", { name: /sign in/i }).click();
  await p2.waitForTimeout(1200);
  check("correct password also blocked while locked", new URL(p2.url()).pathname === "/sign-in" && /too many/i.test(await p2.locator("form [role=alert]").last().innerText()));
  }

  check("no requests to Supabase/Make/Brevo/OpenAI from browser", external.length === 0, external.slice(0, 2).join());
  check("password never in console", !consoleText.some((t) => t.includes(PW)));
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
