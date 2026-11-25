#!/usr/bin/env node
/**
 * End-to-end browser test of the LIVE app (Supabase-backed) using Playwright.
 *   BASE_URL            app under test (default http://localhost:3100)
 *   NRR_TEST_USERS_FILE JSON with fictional test accounts (see live-security-test.mjs)
 *   SHOTS_DIR           optional: where to save screenshots
 * Creates clients named "NRR TEST …"; a database admin removes them afterwards.
 */
const { chromium, devices } = require("playwright");
const fs = require("node:fs");

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const users = JSON.parse(fs.readFileSync(process.env.NRR_TEST_USERS_FILE, "utf8"));
const SHOTS = process.env.SHOTS_DIR;
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });
const consoleErrors = [];
const externalRequests = new Set();
const stamp = Date.now().toString(36);
const proxyServer = process.env.HTTPS_PROXY || process.env.https_proxy;

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${m.text()} @ ${page.url()}`));
  page.on("pageerror", (e) => consoleErrors.push(`pageerror ${e.message} @ ${page.url()}`));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!r.url().startsWith(BASE) && u.protocol !== "data:") externalRequests.add(u.host);
  });
  return { ctx, page };
}

async function signIn(page, role, next) {
  await page.goto(`${BASE}/sign-in${next ? `?next=${encodeURIComponent(next)}` : ""}`, { waitUntil: "networkidle" });
  await page.getByLabel("Email address").fill(users[role].email);
  await page.locator('input[name="password"]').fill(users[role].password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const v = (loc) => loc.filter({ visible: true });
/** Waits for streamed (Suspense) content before deciding. */
const shows = (loc, timeout = 15000) => loc.first().waitFor({ state: "visible", timeout }).then(() => true, () => false);

(async () => {
  const browser = await chromium.launch(proxyServer ? { proxy: { server: proxyServer, bypass: "localhost,127.0.0.1" } } : {});

  // 1. Protected routes without a session
  {
    const { ctx, page } = await newPage(browser);
    for (const path of ["/", "/clients", "/clients/new", "/settings", `/clients/${crypto.randomUUID()}`]) {
      await page.goto(BASE + path, { waitUntil: "networkidle" });
      const url = new URL(page.url());
      check(`unauthenticated ${path} redirects to sign-in`, url.pathname === "/sign-in" && url.searchParams.get("reason") === "required", page.url());
    }
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/live-sign-in-desktop.png` });
    // wrong password
    await page.goto(`${BASE}/sign-in`, { waitUntil: "networkidle" });
    await page.getByLabel("Email address").fill(users.owner.email);
    await page.locator('input[name="password"]').fill("wrong-password-123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.locator("form [role=alert]").waitFor();
    check("wrong password shows a generic error", (await page.locator("form [role=alert]").textContent()).includes("Incorrect email or password"));
    check("still on sign-in after failure", new URL(page.url()).pathname === "/sign-in");
    // validation
    await page.getByLabel("Email address").fill("not-an-email");
    await page.locator('input[name="password"]').fill("something");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByText("Enter a valid email address.").waitFor();
    check("sign-in validates email format", true);
    // open redirect attempt
    await page.goto(`${BASE}/sign-in?next=${encodeURIComponent("https://evil.example")}`, { waitUntil: "networkidle" });
    const nextVal = await page.locator('input[name="next"]').inputValue();
    check("external next= is neutralised", nextVal === "/", nextVal);
    await ctx.close();
  }

  // 2. Authenticated but NOT staff
  {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "outsider");
    await page.locator("form [role=alert]").waitFor();
    check("non-staff account is refused at sign-in", (await page.locator("form [role=alert]").textContent()).includes("doesn't have access"));
    await page.goto(`${BASE}/clients`, { waitUntil: "networkidle" });
    check("non-staff has no lingering session", new URL(page.url()).pathname === "/sign-in", page.url());
    await ctx.close();
  }

  // 3. Owner: sign in, CRUD, audit, search & filter
  const name = `NRR TEST Harbour Dental ${stamp}`;
  let clientUrl;
  {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "owner", "/clients");
    await page.waitForURL(`${BASE}/clients`);
    check("owner signs in and lands on the requested page", true);
    check("no demo banner in live mode", (await page.getByRole("note", { name: "Demo mode" }).count()) === 0);
    check("account area shows the signed-in staff member", await shows(v(page.getByText("NRR Test Owner"))));

    await page.getByRole("link", { name: "Add client" }).first().click();
    await page.waitForURL("**/clients/new");
    check("live form has no fictional-data checkbox", (await page.getByLabel(/fictional/i).count()) === 0);
    await v(page.getByLabel("Business name")).fill(name);
    await v(page.getByLabel(/^Industry/)).selectOption("Dental");
    await v(page.getByLabel("Main contact name")).fill("Sam Lee");
    await v(page.getByLabel("Contact email")).fill("sam@harbourdental-nrrtest.test");
    await v(page.getByLabel(/Agreed commission/)).fill("7.5");
    await v(page.getByLabel(/Services offered/)).fill("Check-ups, Whitening");
    await page.getByRole("button", { name: "Add client" }).click();
    await page.waitForURL(/\/clients\/[0-9a-f-]{36}$/);
    clientUrl = page.url();
    await page.getByRole("heading", { level: 1, name }).waitFor();
    check("client created in Supabase and detail page opens", true, clientUrl);
    check("creation is in the activity log with the staff name", await page.getByText(/Client added as prospect/).isVisible() && await v(page.getByText(/NRR Test Owner ·/)).first().isVisible());

    await page.getByRole("link", { name: "Edit" }).click();
    await page.waitForURL("**/edit");
    await v(page.getByLabel("Business name")).fill(`${name} Ltd`);
    await v(page.getByLabel(/Client status/)).selectOption("active");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("heading", { level: 1, name: `${name} Ltd` }).waitFor();
    check("edit saved; status change audited", await page.getByText(/Status changed from Prospect to Active/).isVisible());

    await page.getByRole("button", { name: "Archive" }).click();
    await page.getByRole("button", { name: "Archive client" }).click();
    await page.getByRole("button", { name: "Restore" }).waitFor();
    check("archive persisted", await page.getByText(/Client archived\. Records are kept/).isVisible());
    await page.reload({ waitUntil: "networkidle" });
    check("archive survives reload", await page.getByRole("button", { name: "Restore" }).isVisible());

    await page.goto(`${BASE}/clients`, { waitUntil: "networkidle" });
    check("archived client hidden from current list", (await v(page.getByText(`${name} Ltd`)).count()) === 0);
    await page.getByRole("group", { name: "Filter by status" }).getByRole("button", { name: /Archived/ }).click();
    check("archived filter shows it", await v(page.getByText(`${name} Ltd`)).first().isVisible());
    await page.getByRole("group", { name: "Filter by status" }).getByRole("button", { name: /All current/ }).click();
    await page.getByRole("searchbox").fill("Operator A");
    check("search works on live data", /Showing 1 of/.test(await page.getByText(/^Showing/).textContent()));

    await page.goto(clientUrl, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Restore" }).click();
    await page.getByRole("button", { name: "Restore client" }).click();
    await page.getByRole("button", { name: "Archive" }).waitFor();
    check("restore returns client to its previous status", await page.getByText(/Client restored as active/).isVisible());
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/live-client-detail.png`, fullPage: true });

    // sign out
    await v(page.getByRole("button", { name: "Sign out" })).first().click();
    await page.waitForURL(/\/sign-in\?reason=signed-out/);
    check("sign-out returns to sign-in with a message", await page.getByText("You have been signed out.").isVisible());
    await page.goto(clientUrl, { waitUntil: "networkidle" });
    check("after sign-out, client pages require sign-in again", new URL(page.url()).pathname === "/sign-in");
    await ctx.close();
  }

  // 4. Another "device" (fresh browser, phone viewport): data persisted
  {
    const { ctx, page } = await newPage(browser, { ...devices["iPhone 13"] });
    await signIn(page, "owner", "/clients");
    await page.waitForURL(`${BASE}/clients`);
    check("changes visible from another device/session", await shows(v(page.getByText(`${name} Ltd`))));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check("live clients page has no horizontal overflow on phone", overflow <= 0, `${overflow}px`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/live-clients-phone.png`, fullPage: true });
    await page.getByRole("button", { name: "Open menu" }).click();
    check("mobile menu shows account and sign-out", await v(page.getByRole("button", { name: "Sign out" })).first().isVisible());
    await ctx.close();
  }

  // 5. Operator A: isolation through the UI and direct URLs
  {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "op-a", "/clients");
    await page.waitForURL(`${BASE}/clients`);
    await page.getByText(/^Showing \d+ of \d+ clients/).waitFor();
    const listText = await page.getByRole("main").textContent();
    check("operator A does not see the owner's client", !listText.includes(name));
    check("operator A does not see operator B's client", !listText.includes("Client of Operator B"));
    check("operator A sees own client", listText.includes("Client of Operator A"));
    await page.goto(clientUrl, { waitUntil: "networkidle" });
    check("direct URL to another client's page shows not found", await shows(page.getByRole("heading", { level: 1, name: "Client not found" })));
    check("no other-client data leaked on that page", !(await page.content()).includes("harbourdental-nrrtest"));
    await page.goto(`${clientUrl}/edit`, { waitUntil: "networkidle" });
    check("direct edit URL to another client shows not found", await shows(page.getByRole("heading", { level: 1, name: "Client not found" })));
    await ctx.close();
  }

  // 6. Viewer: read-only
  {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "viewer", "/clients/new");
    await page.waitForURL(`${BASE}/clients/new`);
    check("viewer cannot use the add-client form", await shows(page.getByRole("heading", { name: "Read-only access" })));
    await ctx.close();
  }

  // 7. Session expiry
  for (const variant of ["fresh request", "open page (session watcher)"]) {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "owner", "/clients");
    await page.waitForURL(`${BASE}/clients`);
    await page.getByText(/^Showing \d+ of \d+ clients/).waitFor();
    const auth = (await ctx.cookies()).filter((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));
    if (variant === "fresh request") {
      check("session stored in Supabase auth cookies", auth.length > 0);
      await page.goto("about:blank");
    }
    await ctx.clearCookies();
    await ctx.addCookies(auth.map((c) => ({ ...c, value: "base64-eyJleHBpcmVkIjp0cnVlfQ" })));
    if (variant === "fresh request") {
      await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
    } else {
      // Simulate returning to the tab after the session has ended.
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      for (let i = 0; i < 60 && !page.url().includes("/sign-in"); i++) await page.waitForTimeout(250);
      await page.waitForLoadState("networkidle").catch(() => {});
    }
    const url = new URL(page.url());
    check(`expired session (${variant}) redirects with an explanation`, url.pathname === "/sign-in" && url.searchParams.get("reason") === "expired", page.url());
    check(`expiry message shown (${variant})`, await shows(page.getByText("Your session has expired. Please sign in again.")));
    check(`return path preserved (${variant})`, url.searchParams.get("next") === (variant === "fresh request" ? "/settings" : "/clients"), url.searchParams.get("next"));
    await ctx.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  console.log(`\nConsole errors: ${consoleErrors.length ? "\n  " + consoleErrors.join("\n  ") : "none"}`);
  console.log(`External hosts contacted by the browser: ${[...externalRequests].join(", ") || "none"}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("E2E crashed:", e.message);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
  process.exit(1);
});
