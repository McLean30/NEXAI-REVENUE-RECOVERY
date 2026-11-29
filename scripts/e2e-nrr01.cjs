/* NRR 01 analysis, end to end, against a LOCAL MOCK of the Make.com webhook.
 * No real AI or Make.com call is made.
 *
 * 1. Start the app with the mock webhook:
 *      MAKE_NRR01_WEBHOOK_URL=http://127.0.0.1:4010/hook NRR_TEST_ALLOW_LOCAL_WEBHOOK=1 npm start
 * 2. E2E_DEMO_PASSWORD=<password> node scripts/e2e-nrr01.cjs
 * The script itself runs the mock on port 4010 (MOCK_MAKE_PORT to change it). */
const http = require("node:http");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const PORT = Number(process.env.MOCK_MAKE_PORT || 4010);
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra !== "" ? ` (${extra})` : ""}`); };

const GOOD = {
  recommended_segment: "Past boiler service customers (overdue annual service)",
  reasoning: "Largest group with a predictable annual need.",
  campaign_strategy: "Friendly reminder with an easy booking link.",
  subject_lines: ["Is your boiler due its annual service?", "Stay warm this winter", "A quick reminder from ABC Plumbing & Heating"],
  email_draft: "Hi there,\n\nIt's been a while since your last boiler service.",
  follow_up_draft: "Just a quick follow-up about your boiler service.",
  call_to_action: "Book your boiler service",
  warnings: ["Marketing eligibility is not verified for any contact."],
};
let mode = "good";
const hits = [];
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits.push(body);
    const send = (status, text, delay = 1500) => setTimeout(() => { res.writeHead(status, { "content-type": "text/plain" }); res.end(text); }, delay);
    if (mode === "good") send(200, JSON.stringify(JSON.stringify(GOOD))); // JSON text, as Make's Result mapping may produce
    else if (mode === "500") send(500, "Scenario failed");
    else if (mode === "429") send(429, "Too many requests");
    else if (mode === "invalid") send(200, "Sorry, I can't help with that.");
    else if (mode === "missing") send(200, JSON.stringify({ reasoning: "only this" }));
  });
});

(async () => {
  await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.40" } });
  const page = await ctx.newPage();
  const external = [];
  page.on("request", (r) => { if (/make\.com|127\.0\.0\.1:4010|brevo|openai/i.test(r.url())) external.push(r.url()); });

  // Unauthenticated / cross-site access to the endpoint.
  const anon = await ctx.request.post(BASE + "/api/nrr01/analyse", { data: { client_id: "demo-client-abc-plumbing" }, maxRedirects: 0 });
  check("unauthenticated POST → 401", anon.status() === 401, anon.status());
  check("unauthenticated GET does not expose the endpoint", (await ctx.request.get(BASE + "/api/nrr01/analyse", { maxRedirects: 0 })).status() !== 200);
  check("mock not called without a session", hits.length === 0);

  await page.goto(BASE + "/customer-databases");
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === "/customer-databases", { timeout: 15000 });
  const main = page.getByRole("main");
  const button = main.getByRole("button", { name: /Analyse Customer Database|Analyse again|Analysing/ });
  await button.waitFor();

  const cross = await ctx.request.post(BASE + "/api/nrr01/analyse", { data: { client_id: "demo-client-abc-plumbing" }, headers: { origin: "https://evil.example" } });
  check("cross-origin POST with a session → 403", cross.status() === 403, cross.status());
  check("button enabled", await button.isEnabled());

  // Success path, with double-click protection.
  await main.getByLabel(/Approved offer/).fill("10% off an annual boiler service");
  await button.dblclick();
  await main.getByText("AI is analysing customer segments...").waitFor({ timeout: 5000 });
  check("loading message shown", true);
  check("button disabled while processing", await button.isDisabled());
  await button.click({ force: true }).catch(() => {});
  await main.getByTestId("analysis-results").waitFor({ timeout: 20000 });
  check("only one Make.com call despite repeated clicks", hits.length === 1, hits.length);
  const sent = JSON.parse(hits[0]);
  check("sent exactly the 8 expected fields", Object.keys(sent).sort().join() === "approved_offer,business_description,business_name,campaign_goal,customer_segments,services,target_customer,test_mode", Object.keys(sent).join());
  check("test_mode true, services array, segments array", sent.test_mode === true && Array.isArray(sent.services) && Array.isArray(sent.customer_segments));
  check("segments sum to 100", sent.customer_segments.reduce((t, s) => t + s.customer_count, 0) === 100);
  check("approved offer passed through", sent.approved_offer === "10% off an annual boiler service");
  check("no personal data sent", !hits[0].includes("@") && !/abc-demo-\d/.test(hits[0]) && !/first_?name|last_?name|"email"|phone/i.test(hits[0]));

  const results = await main.getByTestId("analysis-results").innerText();
  check("human-review label", results.includes("AI-generated recommendations — human review required"));
  check("sending not authorised notice", /Sending is not authorised/.test(results) && /0 of 100/.test(results));
  for (const [id, text] of [["result-segment", GOOD.recommended_segment], ["result-reasoning", GOOD.reasoning], ["result-strategy", GOOD.campaign_strategy], ["result-email", "It's been a while"], ["result-followup", GOOD.follow_up_draft], ["result-cta", GOOD.call_to_action], ["result-warnings", GOOD.warnings[0]]]) {
    check(`section ${id} shows AI content`, (await main.getByTestId(id).innerText()).includes(text));
  }
  check("three subject lines", (await main.getByTestId("result-subjects").locator("li").count()) === 3);
  check("no send/schedule/approve controls", (await main.getByRole("button", { name: /send|schedule|approve/i }).count()) === 0);

  // Mobile layout with results shown.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(500); // let layout settle after the resize
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const offenders = overflow > 0 ? await page.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > innerWidth + 1).slice(0, 5).map((e) => `${e.tagName}.${String(e.className).slice(0, 60)}`).join(" | ")) : "";
  check("no horizontal overflow at 375px with results", overflow <= 0, `${overflow}px ${offenders}`);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Errors and manual retry.
  const runExpectError = async (m, re, label) => {
    mode = m;
    await button.click();
    const err = main.getByTestId("analysis-error");
    await err.waitFor({ timeout: 20000 });
    const t = await err.innerText();
    check(`${label} → friendly error`, re.test(t) && !/127\.0\.0\.1|make\.com|stack/i.test(t), t);
  };
  await runExpectError("500", /couldn't be reached or had an error/, "Make.com HTTP 500");
  mode = "good";
  await main.getByRole("button", { name: "Try again" }).click();
  await main.getByTestId("analysis-results").waitFor({ timeout: 20000 });
  check("manual retry succeeds", true);
  await runExpectError("invalid", /couldn't be read/, "invalid JSON");
  await runExpectError("429", /rate limiting/, "Make.com HTTP 429");
  // That was this session's 5th analysis: the 6th is stopped before reaching Make.com.
  const before = hits.length;
  await runExpectError("good", /limit reached/i, "our own rate limit (per session)");
  check("rate-limited request did not reach Make.com", hits.length === before, `${before}→${hits.length}`);

  // Missing fields, from a fresh session.
  const ctx2 = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.41" } });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + "/customer-databases");
  await p2.locator('input[name="password"]').fill(PW);
  await p2.getByRole("button", { name: /sign in/i }).click();
  await p2.waitForURL((u) => u.pathname === "/customer-databases", { timeout: 15000 });
  mode = "missing";
  await p2.getByRole("main").getByRole("button", { name: "Analyse Customer Database" }).click();
  const e2 = p2.getByRole("main").getByTestId("analysis-error");
  await e2.waitFor({ timeout: 20000 });
  check("missing response fields → friendly error", /missing required sections/.test(await e2.innerText()));
  await ctx2.close();

  check("browser never contacted Make.com directly", external.length === 0, external.join());
  await browser.close();
  mock.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); mock.close(); process.exit(1); });
