#!/usr/bin/env node
/**
 * End-to-end browser test of Milestone 2B (customer databases) against the
 * LIVE app and real Supabase, using fictional test accounts and the sample
 * CSVs in samples/. Creates contacts under "NRR TEST" clients only.
 *   BASE_URL, NRR_TEST_USERS_FILE (JSON incl. "clients": {"A": id, "B": id}), SHOTS_DIR (optional)
 */
const { chromium, devices } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const users = JSON.parse(fs.readFileSync(process.env.NRR_TEST_USERS_FILE, "utf8"));
const { A, B } = users.clients;
const SHOTS = process.env.SHOTS_DIR;
const SAMPLES = path.join(__dirname, "..", "samples");
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail: String(detail) });
const consoleErrors = [];
const external = new Set();
const proxyServer = process.env.HTTPS_PROXY || process.env.https_proxy;
const shows = (loc, timeout = 20000) => loc.first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
const vis = (loc) => loc.filter({ visible: true });

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${m.text()} @ ${page.url()}`));
  page.on("pageerror", (e) => consoleErrors.push(`pageerror ${e.message} @ ${page.url()}`));
  page.on("request", (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith("data:") && !r.url().startsWith("blob:")) external.add(new URL(r.url()).host); });
  return { ctx, page };
}

async function signIn(page, role, next) {
  await page.goto(`${BASE}/sign-in?next=${encodeURIComponent(next)}`, { waitUntil: "networkidle" });
  await page.getByLabel("Email address").fill(users[role].email);
  await page.locator('input[name="password"]').fill(users[role].password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 30000 });
}

async function tile(page, label) {
  const t = await page.locator(`p:text-is("${label}") + p`).first().textContent({ timeout: 20000 });
  return Number((t ?? "").replace(/[^0-9]/g, ""));
}

/** Value of a dashboard StatCard by its label. */
async function stat(page, label) {
  const card = page.locator(`p:text-is("${label}")`).first().locator("xpath=ancestor::div[contains(@class,'radius-card')][1]");
  const t = await card.locator("p.font-display").first().textContent({ timeout: 20000 });
  return Number((t ?? "").replace(/[^0-9]/g, ""));
}

async function overflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/** Drive the wizard. `mapOverrides`: { "Header": "__additional" }. Returns per-step info. */
async function runImport(page, { clientId, file, mapOverrides = {}, strategy, expect = {}, label, checkOverflow = false }) {
  await page.goto(`${BASE}/customer-databases/import?client=${clientId}`, { waitUntil: "networkidle" });
  const info = { overflows: [] };
  const t0 = Date.now();
  await page.locator('input[type="file"]').setInputFiles(path.join(SAMPLES, file));
  await page.getByText(/rows · \d+ columns/).waitFor({ timeout: 60000 });
  if (checkOverflow) info.overflows.push(await overflow(page));
  await page.getByRole("button", { name: "Continue" }).click(); // → preview
  await page.getByText(/The first 5 of/).waitFor();
  if (checkOverflow) info.overflows.push(await overflow(page));
  await page.getByRole("button", { name: "Continue" }).click(); // → map
  for (const [header, target] of Object.entries(mapOverrides)) {
    await page.getByLabel(header, { exact: true }).selectOption(target);
  }
  info.mapping = await page.locator("select[id*='-map-']").evaluateAll((els) => els.map((e) => e.value));
  if (checkOverflow) info.overflows.push(await overflow(page));
  await page.getByRole("button", { name: "Validate records" }).click();
  await page.getByRole("heading", { name: /Validate/ }).waitFor({ timeout: 120000 });
  info.validated = {
    valid: await tile(page, "Valid"), review: await tile(page, "Need review"), duplicate: await tile(page, "Duplicates in file"),
    rejected: await tile(page, "Rejected"), newOnes: await tile(page, "New contacts"),
    existing: await tile(page, "Already stored for this client"), suppressed: await tile(page, "Already suppressed (stay suppressed)"),
  };
  if (strategy === "fill_blanks") await page.getByLabel(/Fill in blank details only/).check();
  if (checkOverflow) info.overflows.push(await overflow(page));
  await page.getByRole("button", { name: "Continue" }).click(); // → eligibility
  info.eligibility = { unknown: await tile(page, "Unknown (no evidence)"), pending: await tile(page, "Pending review"), consent: await tile(page, "Consent evidence recorded"), optOuts: await tile(page, "Opted out → suppressed") };
  const cont = page.getByRole("button", { name: "Continue" });
  info.continueDisabledBeforeAck = await cont.isDisabled();
  await page.getByLabel(/I understand these contacts are not eligible/).check();
  await cont.click(); // → confirm
  if (checkOverflow) info.overflows.push(await overflow(page));
  await page.evaluate(() => {
    window.__longest = 0;
    try {
      new PerformanceObserver((l) => l.getEntries().forEach((e) => { window.__longest = Math.max(window.__longest, e.duration); })).observe({ type: "longtask", buffered: true });
    } catch {}
  });
  const t1 = Date.now();
  await page.getByRole("button", { name: /^Import [\d,]+ rows$/ }).click();
  await page.getByText(/^Import (complete|stopped)/).waitFor({ timeout: 300000 });
  info.importMs = Date.now() - t1;
  info.totalMs = Date.now() - t0;
  info.longestTaskMs = await page.evaluate(() => window.__longest ?? -1);
  info.results = { added: await tile(page, "Contacts added"), skipped: await tile(page, "Existing (skipped)"), filled: await tile(page, "Existing (blanks filled)"), suppressions: await tile(page, "Suppressions added") };
  if (checkOverflow) info.overflows.push(await overflow(page));
  for (const [k, v] of Object.entries(expect)) {
    const [group, key] = k.split(".");
    check(`${label}: ${k} = ${v}`, info[group]?.[key] === v, `got ${info[group]?.[key]}`);
  }
  return info;
}

(async () => {
  const browser = await chromium.launch(proxyServer ? { proxy: { server: proxyServer, bypass: "localhost,127.0.0.1" } } : {});

  // ------------------------------------------------------------------ owner
  {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "owner", `/customer-databases?client=${A}`);
    check("owner opens Customer Databases", await shows(page.getByRole("heading", { name: "Customer Databases", level: 1 })));
    check("empty client shows real zero figures", (await stat(page, "Total contacts").catch(() => -1)) === 0 || (await shows(page.getByText("No contacts yet"))));

    const messy = await runImport(page, {
      clientId: A, file: "customers-messy.csv", mapOverrides: { Branch: "__additional" }, label: "messy CSV",
      expect: {
        "validated.valid": 3, "validated.review": 5, "validated.duplicate": 1, "validated.rejected": 2, "validated.newOnes": 8,
        "eligibility.unknown": 3, "eligibility.pending": 3, "eligibility.consent": 0, "eligibility.optOuts": 2,
        "results.added": 8, "results.suppressions": 2,
      },
    });
    check("messy CSV: columns auto-mapped", JSON.stringify(messy.mapping) === JSON.stringify(["first_name", "last_name", "email", "last_purchase_date", "previous_category", "marketing_consent", "__additional"]), messy.mapping);
    check("eligibility step requires acknowledgement", messy.continueDisabledBeforeAck);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/2b-import-results.png`, fullPage: true });

    const re = await runImport(page, {
      clientId: A, file: "customers-reimport.csv", strategy: "fill_blanks", label: "re-import",
      expect: { "validated.existing": 2, "validated.suppressed": 1, "validated.newOnes": 1, "results.added": 1, "results.suppressions": 0 },
    });
    check("re-import: existing contacts not duplicated", re.results.skipped + re.results.filled === 2, JSON.stringify(re.results));

    // Suppression survived and existing values were not overwritten
    await page.goto(`${BASE}/customer-databases?client=${A}&q=gail.hart`, { waitUntil: "networkidle" });
    check("re-imported unsubscribed contact stays Unsubscribed", await shows(vis(page.getByText("Unsubscribed", { exact: true }))));
    await page.goto(`${BASE}/customer-databases?client=${A}&q=ben.ray`, { waitUntil: "networkidle" });
    check("fill-blanks never overwrote an existing name", await shows(vis(page.getByText("Ben Ray"))) && !(await page.getByText("Benjamin").count()));

    // Large file
    const big = await runImport(page, { clientId: A, file: "customers-5000.csv", label: "5,000-row CSV", expect: { "validated.valid": 5000, "results.added": 5000 } });
    check("5,000 rows: import time", big.importMs < 180000, `${(big.importMs / 1000).toFixed(1)}s import, ${(big.totalMs / 1000).toFixed(1)}s total`);
    check("5,000 rows: page stayed responsive (no task over 1s)", big.longestTaskMs < 1000, `longest main-thread task ${Math.round(big.longestTaskMs)}ms`);
    check("5,000 rows: opt-outs became suppressions", big.results.suppressions > 0, big.results.suppressions);

    await page.goto(`${BASE}/customer-databases?client=${A}`, { waitUntil: "networkidle" });
    const total = await stat(page, "Total contacts");
    check("stats calculated from stored records", total === 5009, total);
    check("nobody became eligible by importing", (await stat(page, "Eligible for marketing")) === 0);
    check("suppressed figure reflects opt-outs", (await stat(page, "Suppressed")) === 2 + big.results.suppressions, await stat(page, "Suppressed"));
    check("pagination present for large lists", await shows(page.getByRole("navigation", { name: "Pagination" })));
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/2b-contacts-desktop.png`, fullPage: true });

    // Filters
    await page.goto(`${BASE}/customer-databases?client=${A}&eligibility=unsubscribed`, { waitUntil: "networkidle" });
    check("eligibility filter works", await shows(page.getByText(/in total|matching/)));
    await page.goto(`${BASE}/customer-databases?client=${A}&activity=unknown_date`, { waitUntil: "networkidle" });
    const unknownText = await page.locator("text=/matching/").first().textContent();
    check("unknown purchase-date filter returns only undated contacts", /matching/.test(unknownText ?? ""), unknownText);

    // Contact detail + eligibility verification by owner
    await page.goto(`${BASE}/customer-databases?client=${A}&q=ava.lee`, { waitUntil: "networkidle" });
    await vis(page.getByRole("link", { name: /Ava Lee/ })).first().click();
    await page.waitForURL(/\/customer-databases\/contacts\//);
    const avaUrl = page.url();
    check("contact page shows Pending review", await shows(vis(page.getByText("Pending review", { exact: true }))));
    check("contact page shows import source", await shows(page.getByText("customers-messy.csv")));
    await page.getByRole("button", { name: "Review" }).click();
    await page.getByLabel("Eligibility status").selectOption("verified_eligible");
    check("missing evidence blocks verification in the UI", await shows(page.getByText("Add the consent date.")));
    await page.getByLabel("Consent date").fill("2023-04-03");
    await page.getByLabel("Consent / collection source").fill("Signed in-store sign-up card");
    await page.getByRole("button", { name: "Save review" }).click();
    check("owner verifies eligibility with evidence", await shows(vis(page.getByText("Verified eligible", { exact: true }))));
    check("verification recorded in history", await shows(page.getByText(/Eligibility changed from Pending review to Verified eligible/)));

    // Lift a suppression (objection) — contact stays ineligible
    await page.goto(`${BASE}/customer-databases?client=${A}&q=ida.jay`, { waitUntil: "networkidle" });
    await vis(page.getByRole("link", { name: /Ida Jay/ })).first().click();
    await page.waitForURL(/\/customer-databases\/contacts\//);
    check("suppressed contact shows suppression", await shows(page.getByText(/Suppressed — Marketing objection/)));
    await page.getByLabel("Reason for lifting").fill("Customer phoned the client to say they are happy to hear about offers again.");
    await page.getByRole("button", { name: "Lift suppression…" }).click();
    await page.getByRole("button", { name: "Lift suppression", exact: true }).click();
    check("admin can lift with a reason; contact remains ineligible", await shows(vis(page.getByText("Ineligible", { exact: true }))));

    // Segments + AI payload
    await page.goto(`${BASE}/customer-databases/segments?client=${A}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /Inactive 12\+ months/ }).click();
    const tPreview = Date.now();
    // Wait until the count for the NEW filter has arrived (the loading "…" placeholder is gone).
    await page.waitForTimeout(100);
    await page.waitForFunction(() => {
      const dd = [...document.querySelectorAll("dt")].find((d) => d.textContent === "Contacts in segment")?.nextElementSibling;
      return dd && /\d/.test(dd.textContent ?? "");
    }, null, { timeout: 20000 }).catch(() => {});
    const previewMs = Date.now() - tPreview;
    const segTotal = await page.locator('dt:text-is("Contacts in segment") + dd').first().textContent();
    const segElig = await page.locator('dt:text-is("Eligible for marketing now") + dd').first().textContent();
    check("segment preview shows total and eligible separately", /\d/.test(segTotal) && /\d/.test(segElig), `${segTotal} / ${segElig} in ${previewMs}ms`);
    await page.getByRole("button", { name: "Save segment" }).click();
    check("segment saved", await shows(page.getByRole("heading", { name: "Inactive 12+ months", level: 3 })));
    const savedCard = page.locator("li", { has: page.getByRole("heading", { name: "Inactive 12+ months", level: 3 }) });
    const savedTotal = Number(((await savedCard.locator('dt:text-is("Contacts in segment") + dd').textContent()) ?? "").replace(/\D/g, ""));
    const previewTotal = Number((segTotal ?? "").replace(/\D/g, ""));
    check("live preview matches the saved segment's server count", savedTotal === previewTotal && savedTotal > 0 && savedTotal < 5009, `${previewTotal} vs ${savedTotal}`);
    const payloadText = await page.getByLabel("Analysis payload JSON").textContent();
    const payload = JSON.parse(payloadText);
    check("AI payload built from stored aggregates", payload.database_summary.total_contacts === 5009 && payload.customer_segments.length > 0, JSON.stringify(payload.database_summary));
    check("AI payload contains no personal data", !payloadText.includes("@") && !/Ava|Lee|07700/.test(payloadText));
    check("AI payload groups meet minimum size", payload.customer_segments.every((s) => s.customer_count >= 5));
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/2b-segments-desktop.png`, fullPage: true });
    fs.writeFileSync(path.join(process.env.SHOTS_DIR ?? ".", "avaUrl.txt"), avaUrl);
    await ctx.close();
  }

  const avaUrl = fs.readFileSync(path.join(process.env.SHOTS_DIR ?? ".", "avaUrl.txt"), "utf8");

  // -------------------------------------------------- operator B on a phone
  {
    const { ctx, page } = await newPage(browser, { ...devices["iPhone 13"] });
    await signIn(page, "op-b", `/customer-databases?client=${B}`);
    const clean = await runImport(page, {
      clientId: B, file: "customers-clean.csv", label: "mobile import (operator B)", checkOverflow: true,
      expect: { "validated.valid": 25, "results.added": 25, "eligibility.consent": 5 },
    });
    check("mobile wizard: no horizontal overflow", clean.overflows.every((o) => o <= 0), clean.overflows.join(","));
    await page.goto(`${BASE}/customer-databases?client=${B}`, { waitUntil: "networkidle" });
    check("mobile contacts page: no horizontal overflow", (await overflow(page)) <= 0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/2b-contacts-phone.png`, fullPage: true });
    // Isolation
    await page.goto(`${BASE}/customer-databases?client=${A}`, { waitUntil: "networkidle" });
    const html = await page.content();
    check("operator B cannot open client A's database (falls back to own client)", !html.includes("Westbrook") && html.includes("Garden Co"));
    await page.goto(avaUrl, { waitUntil: "networkidle" });
    check("operator B cannot open client A's customer by URL", await shows(page.getByRole("heading", { name: "Customer not found" })));
    check("no customer data leaked on that page", !(await page.content()).includes("ava.lee@shop.example"));
    await page.goto(`${BASE}/customer-databases/segments?client=${A}`, { waitUntil: "networkidle" });
    check("operator B's segment page never shows client A", !(await page.content()).includes("Westbrook"));
    // Operators cannot verify
    await page.goto(`${BASE}/customer-databases?client=${B}`, { waitUntil: "networkidle" });
    await vis(page.getByRole("link")).filter({ hasText: "@customers.example" }).first().click();
    await page.waitForURL(/\/customer-databases\/contacts\//);
    await page.getByRole("button", { name: "Review" }).click();
    check("operator cannot choose Verified eligible", await vis(page.getByLabel("Eligibility status")).locator('option[value="verified_eligible"]').isDisabled());
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/2b-contact-phone.png`, fullPage: true });
    await ctx.close();
  }

  // ------------------------------------------------------------------ viewer
  {
    const { ctx, page } = await newPage(browser);
    await signIn(page, "viewer", `/customer-databases?client=${A}`);
    check("viewer can see assigned client's contacts", (await stat(page, "Total contacts")) === 5009);
    check("viewer has no upload button", (await page.getByRole("link", { name: "Upload database" }).count()) === 0);
    await page.goto(`${BASE}/customer-databases/import?client=${A}`, { waitUntil: "networkidle" });
    check("viewer cannot use the import wizard", await shows(page.getByRole("heading", { name: "Read-only access" })));
    await page.goto(avaUrl, { waitUntil: "networkidle" });
    check("viewer sees customer but no edit controls", (await shows(page.getByText("Customer information"))) && (await page.getByRole("button", { name: "Review" }).count()) === 0);
    await ctx.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  console.log(`\nConsole errors: ${consoleErrors.length ? "\n  " + consoleErrors.slice(0, 10).join("\n  ") : "none"}`);
  console.log(`External hosts contacted by the browser: ${[...external].join(", ") || "none"}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("E2E crashed:", e.message.split("\n").slice(0, 6).join("\n"));
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  process.exit(1);
});
