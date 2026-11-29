/* Fictional customer database (demo mode), end to end.
 * Usage: E2E_DEMO_PASSWORD=<password> BASE_URL=http://localhost:3000 node scripts/e2e-demo-customer-database.cjs */
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
// Route requests to a remote (deployed) site through the outbound proxy when one
// is configured; local runs connect directly.
const IS_LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE);
const PROXY_OPT = process.env.HTTPS_PROXY && !IS_LOCAL ? { proxy: { server: process.env.HTTPS_PROXY } } : {};
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra !== "" ? ` (${extra})` : ""}`); };
const DB = "/customer-databases";

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...PROXY_OPT, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.20" } });
  const page = await ctx.newPage();
  const external = [];
  page.on("request", (r) => { if (/supabase\.co|make\.com|hook\.|brevo|sendinblue|openai/i.test(r.url())) external.push(r.url()); });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // Gate: database is not reachable without signing in.
  const anon = await ctx.request.get(BASE + DB + "?q=a", { maxRedirects: 0 });
  check("unauthenticated database request is redirected", anon.status() === 307 || anon.status() === 302 || anon.status() === 303, anon.status());
  check("unauthenticated response contains no contact data", !(await anon.text()).includes("abc-customers.example"));
  const anonDetail = await ctx.request.get(BASE + DB + "/contacts/abc-demo-001", { maxRedirects: 0 });
  check("unauthenticated contact detail is redirected", anonDetail.status() >= 300 && anonDetail.status() < 400 && !(await anonDetail.text()).includes("abc-customers.example"));

  await page.goto(BASE + DB);
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === DB, { timeout: 15000 });
  await page.getByRole("main").getByTestId("total-contacts").waitFor();

  const count = async () => (await page.getByRole("main").getByTestId("contacts-count").innerText());
  const num = (s) => Number((s.match(/([\d,]+) (matching|in total)/) || [])[1]?.replace(/,/g, ""));
  check("total contacts = 100", (await page.getByRole("main").getByTestId("total-contacts").innerText()).trim() === "100");
  check("contacts header says 100 in total", num(await count()) === 100, await count());
  const segs = {};
  for (const k of ["boiler_service", "bathroom_repair", "heating_installation", "other"]) segs[k] = Number(await page.getByRole("main").locator(`[data-segment-count="${k}"]`).innerText());
  check("segment counts 30/20/15/35", JSON.stringify(segs) === JSON.stringify({ boiler_service: 30, bathroom_repair: 20, heating_installation: 15, other: 35 }), JSON.stringify(segs));
  check("segment totals = 100", Object.values(segs).reduce((a, b) => a + b, 0) === 100);
  const body = await page.getByRole("main").innerText();
  check("shows ABC Plumbing & Heating, UK, Demo Client", /ABC Plumbing & Heating/.test(body) && /United Kingdom/.test(body) && /Demo Client/.test(body));
  check("NOT VERIFIED messaging shown", /NOT VERIFIED/.test(body));
  check("eligible/unverified/ineligible indicators", /Unverified/.test(body) && /Ineligible/.test(body) && /Eligible/.test(body));
  check("desktop table shows 25 rows (page 1)", (await page.getByRole("main").locator("[data-testid=contact-table] tbody tr").count()) === 25);
  const emails = await page.getByRole("main").locator("[data-testid=contact-table] tbody").innerText();
  const found = emails.match(/[a-z0-9.+-]+@[a-z0-9.-]+/gi) || [];
  check("every visible email ends in .example", found.length === 25 && found.every((e) => e.endsWith(".example")), found.length);

  // Pagination.
  await page.getByRole("link", { name: /next/i }).click();
  await page.waitForURL(/page=2/);
  check("pagination to page 2", (await page.getByRole("main").locator("[data-testid=contact-table] tbody tr").count()) === 25);

  // Filters.
  await page.goto(BASE + DB);
  await page.locator('select[name="segment"]').selectOption("boiler_service");
  await page.waitForURL(/segment=boiler_service/);
  await page.waitForFunction(() => /30 matching/.test([...document.querySelectorAll("[data-testid=contacts-count]")].find((e) => e.offsetParent)?.textContent || ""));
  check("segment filter: boiler = 30", num(await count()) === 30);
  await page.locator('select[name="eligibility"]').selectOption("ineligible");
  await page.waitForURL(/eligibility=ineligible/);
  await page.waitForFunction(() => /matching/.test([...document.querySelectorAll("[data-testid=contacts-count]")].find((e) => e.offsetParent)?.textContent || "") && !/30 matching/.test([...document.querySelectorAll("[data-testid=contacts-count]")].find((e) => e.offsetParent)?.textContent || ""));
  const inel = num(await count());
  check("combined segment + ineligible narrows results", inel >= 0 && inel < 30, inel);
  const badges = await page.getByRole("main").locator("[data-testid=contact-table] tbody").innerText().catch(() => "");
  check("only Ineligible badges shown", inel === 0 || !/Unverified/.test(badges));
  await page.getByRole("button", { name: /clear filters/i }).click();
  await page.waitForFunction(() => /100 in total/.test([...document.querySelectorAll("[data-testid=contacts-count]")].find((e) => e.offsetParent)?.textContent || ""));
  check("clear filters returns to 100", true);

  for (const [k, v] of [["status", "dormant"], ["recency", "0-6m"], ["eligibility", "unverified"]]) {
    await page.goto(`${BASE}${DB}?${k}=${v}`);
    await page.getByRole("main").getByTestId("contacts-count").waitFor();
    const n = num(await count());
    check(`filter ${k}=${v} returns a subset`, n > 0 && n < 100, n);
  }

  // Search.
  await page.goto(BASE + DB);
  const firstRow = page.getByRole("main").locator("[data-testid=contact-table] tbody tr").first();
  const name = (await firstRow.locator("a").innerText()).trim();
  const last = name.split(" ").pop();
  await page.getByRole("searchbox", { name: /search contacts/i }).fill(last);
  await page.waitForURL(new RegExp(`q=${last}`));
  await page.waitForFunction(() => /matching/.test([...document.querySelectorAll("[data-testid=contacts-count]")].find((e) => e.offsetParent)?.textContent || ""));
  const rowsText = await page.getByRole("main").locator("[data-testid=contact-table] tbody").innerText();
  check(`search "${last}" finds the contact`, rowsText.includes(name) && num(await count()) >= 1 && num(await count()) < 100, num(await count()));
  await page.goto(`${BASE}${DB}?q=abc-demo-042`);
  await page.getByRole("main").getByTestId("contacts-count").waitFor();
  check("search by demo ID returns 1", num(await count()) === 1);
  await page.goto(`${BASE}${DB}?q=nobody-here-xyz`);
  check("no-match search shows empty state", await page.getByRole("main").getByText("No contacts match").waitFor().then(() => true, () => false));

  // Contact details.
  await page.goto(`${BASE}${DB}/contacts/abc-demo-007`);
  await page.getByRole("main").getByText("Demo ID").waitFor();
  const detail = await page.getByRole("main").innerText();
  check("contact detail shows ID, segment, last service, NOT VERIFIED, suppression", ["abc-demo-007", "Customer segment", "Last service date", "NOT VERIFIED", "Suppressed: unsubscribed", "Ineligible"].every((t) => detail.includes(t)));
  await page.goto(`${BASE}${DB}/contacts/does-not-exist`);
  check("unknown contact shows not found", await page.getByRole("main").getByText("Customer not found").waitFor().then(() => true, () => false));

  // Client selection.
  await page.goto(BASE + DB);
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Brightside Dental Studio" });
  await page.waitForURL(/client=demo-client-brightside/);
  await page.getByRole("main").getByText(/No fictional database for Brightside/).waitFor();
  check("selecting another demo client shows no-database state", true);

  // NRR 01 panel.
  await page.goto(BASE + DB);
  const analyse = page.getByRole("main").getByRole("button", { name: "Analyse Customer Database" });
  await analyse.waitFor();
  check("Analyse Customer Database button present but disabled", (await analyse.isVisible()) && (await analyse.isDisabled()));
  await page.getByRole("main").getByText("Preview the aggregate payload").click();
  const payload = JSON.parse(await page.getByRole("main").getByTestId("nrr01-payload").innerText());
  check("payload test_mode true", payload.test_mode === true);
  check("payload segment counts sum to 100", payload.customer_segments.reduce((t, s) => t + s.customer_count, 0) === 100);
  const pj = JSON.stringify(payload);
  check("payload has no emails/IDs/names", !pj.includes("@") && !/abc-demo-\d/.test(pj) && !pj.includes(name));

  // Mobile layout.
  for (const [w, h] of [[375, 812], [768, 1024]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const p of [DB, `${DB}?segment=other`, `${DB}/contacts/abc-demo-001`]) {
      await page.goto(BASE + p);
      await page.getByRole("main").waitFor();
      const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`no horizontal overflow at ${w}px on ${p}`, o <= 0, `${o}px`);
    }
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(BASE + DB);
  await page.getByRole("main").locator("[data-testid=contact-list-mobile] li").first().waitFor();
  check("mobile list shows cards", (await page.getByRole("main").locator("[data-testid=contact-list-mobile] li").count()) === 25);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/db-mobile.png` });
  await page.setViewportSize({ width: 1280, height: 900 });

  // Existing dashboard features still work.
  for (const p of ["/", "/clients", "/campaign-studio", "/replies-leads", "/revenue-commissions", "/settings", `${DB}/import`, `${DB}/segments`]) {
    const r = await page.goto(BASE + p);
    check(`${p} loads`, r.status() === 200 && new URL(page.url()).pathname === p);
  }
  await page.goto(BASE + "/clients");
  await page.getByRole("main").getByText("ABC Plumbing & Heating").locator("visible=true").first().waitFor();
  check("ABC Plumbing & Heating listed in Clients", true);

  // Server Action / POST without a session is refused.
  const anonCtx = await browser.newContext({ ...PROXY_OPT });
  const post = await anonCtx.request.post(BASE + DB, { headers: { "next-action": "deadbeef" }, data: "x", maxRedirects: 0 });
  check("POST to database without session → 401", post.status() === 401, post.status());

  check("no requests to Supabase/Make/Brevo/OpenAI", external.length === 0, external.slice(0, 2).join());
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
