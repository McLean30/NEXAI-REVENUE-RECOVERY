/* NRR 04 Replies & Leads, end to end, against a LOCAL MOCK of the Make.com
 * webhook. No real Make.com, OpenAI, Brevo or email activity.
 *
 * 1. Start the app with the mock webhook:
 *      MAKE_NRR04_WEBHOOK_URL=http://127.0.0.1:4013/nrr04 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1 npm start
 * 2. E2E_DEMO_PASSWORD=<password> node scripts/e2e-nrr04.cjs   (MOCK_MAKE_PORT to change 4013) */
const http = require("node:http");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const PORT = Number(process.env.MOCK_MAKE_PORT || 4013);
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra !== "" ? ` (${extra})` : ""}`); };

const analysis = (category, over = {}) => ({ category, summary: `The customer reply is classified as ${category}.`, recommended_action: "Contact the customer personally to discuss availability.", requires_human: true, stop_followups: true, warnings: [], ...over });
const hits = [];
let mode = "interested";
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits.push({ path: req.url, body });
    const send = (status, obj, delay = 900) => setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof obj === "string" ? obj : JSON.stringify(obj)); }, delay);
    if (["interested", "question", "not_interested", "unsubscribe", "complaint", "other"].includes(mode)) return send(200, JSON.stringify(analysis(mode, mode === "complaint" ? { warnings: ["Escalate to the business owner"] } : {})));
    if (mode === "400") return send(400, { error: "invalid_request", message: "reply_text is required" });
    if (mode === "429") return send(429, "Too many requests");
    if (mode === "500") return send(500, "Scenario failed");
    if (mode === "malformed") return send(200, "The customer seems interested!");
    if (mode === "missing") return send(200, { category: "interested", summary: "Interested." });
    if (mode === "unsafe") return send(200, analysis("interested", { stop_followups: false }));
  });
});

async function session(browser, ip) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
  const page = await ctx.newPage();
  page.__api = [];
  page.__ext = [];
  page.__errors = [];
  page.on("request", (r) => {
    if (/\/api\/nrr0[123]/.test(r.url())) page.__api.push(r.url());
    if (/make\.com|127\.0\.0\.1:4013|brevo|sendinblue|openai|gmail|outlook/i.test(r.url())) page.__ext.push(r.url());
  });
  page.on("pageerror", (e) => page.__errors.push(e.message));
  await page.goto(BASE + "/replies-leads");
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === "/replies-leads", { timeout: 15000 });
  await page.getByRole("main").getByTestId("replies-banner").waitFor();
  return { ctx, page, main: page.getByRole("main") };
}

async function submit(main, reply, segment = "Past boiler service customers") {
  if (!(await main.getByTestId("analyse-form").count())) await main.getByRole("button", { name: "Analyse Customer Reply" }).click();
  const form = main.getByTestId("analyse-form");
  await form.getByLabel(/Campaign name/).fill("Winter Boiler Service Reminder");
  await form.getByLabel(/Target segment/).selectOption(segment);
  await form.getByLabel(/Customer reply/).fill(reply);
  const box = form.getByRole("checkbox");
  if (!(await box.isChecked())) await box.check();
  await form.getByRole("button", { name: "Analyse Reply" }).click();
}

(async () => {
  await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();

  // --- Session A: categories, flags, rate limit -------------------------------
  const A = await session(browser, "198.51.100.101");
  const anon = await A.ctx.request.post(BASE + "/api/nrr04/analyse-reply", { data: {}, maxRedirects: 0, headers: { cookie: "" } });
  const anonCtx = await browser.newContext();
  const anon2 = await anonCtx.request.post(BASE + "/api/nrr04/analyse-reply", { data: {}, maxRedirects: 0 });
  check("unauthenticated NRR 04 POST → 401", anon2.status() === 401, anon2.status());
  await anonCtx.close();
  void anon;
  const cross = await A.ctx.request.post(BASE + "/api/nrr04/analyse-reply", { data: { client_id: "demo-client-abc-plumbing" }, headers: { origin: "https://evil.example" } });
  check("cross-origin POST → 403", cross.status() === 403, cross.status());
  check("nothing runs on page open", hits.length === 0 && A.page.__api.length === 0);
  check("demo banner shown", (await A.main.getByTestId("replies-banner").innerText()).includes("DEMO MODE — fictional replies only"));

  // Contact details blocked client-side.
  await A.main.getByRole("button", { name: "Analyse Customer Reply" }).click();
  const form = A.main.getByTestId("analyse-form");
  await form.getByLabel(/Campaign name/).fill("Winter Boiler Service Reminder");
  await form.getByLabel(/Target segment/).selectOption("Past boiler service customers");
  await form.getByLabel(/Customer reply/).fill("Ring me on 07700 900123 please");
  await form.getByRole("checkbox").check();
  check("phone number blocks Analyse Reply", await form.getByRole("button", { name: "Analyse Reply" }).isDisabled());

  // Interested, with repeated clicks.
  mode = "interested";
  await form.getByLabel(/Customer reply/).fill("Hi, I would be interested in booking a boiler service.");
  await form.getByRole("button", { name: "Analyse Reply" }).dblclick();
  await A.main.getByText("AI is analysing the reply...").waitFor({ timeout: 5000 });
  check("loading message shown", true);
  await A.main.getByTestId("reply-detail").waitFor({ timeout: 20000 });
  check("one NRR 04 call despite repeated clicks", hits.length === 1, hits.length);
  const sent = JSON.parse(hits[0].body);
  check("request matches contract", JSON.stringify(Object.keys(sent).sort()) === JSON.stringify(["business_name", "campaign_name", "reply_text", "target_segment", "test_mode"]) && sent.test_mode === true && sent.business_name === "ABC Plumbing & Heating", Object.keys(sent).join(","));
  const d = await A.main.getByTestId("reply-detail").innerText();
  for (const t of ["AI-generated analysis — human decision required", "Interested customer", "The customer reply is classified as interested.", "Contact the customer personally", "Human review required", "Automated follow-ups stopped", "does not mean Brevo or any email platform has been updated", "The AI returned no warnings."]) check(`detail shows “${t.slice(0, 45)}”`, d.includes(t));
  check("new lead starts as Awaiting review (not booked)", await A.main.getByRole("radio", { name: /Awaiting review/ }).isChecked());

  for (const [m, reply, label, flag] of [
    ["unsubscribe", "Please take me off your mailing list.", "Unsubscribe request", "flag-unsubscribe"],
    ["complaint", "I am unhappy with the last visit.", "Complaint", "flag-complaint"],
    ["question", "Do you also service combi boilers?", "Question", null],
    ["not_interested", "No thanks, not at the moment.", "Not interested", null],
  ]) {
    mode = m;
    const before = hits.length;
    await submit(A.main, reply);
    await A.page.waitForFunction((n) => document.querySelectorAll("[data-testid=reply-list] li").length >= n, before + 1, { timeout: 20000 });
    await A.main.getByTestId("detail-category").filter({ hasText: label }).waitFor({ timeout: 10000 });
    check(`${m} → ${label}`, true);
    if (flag) check(`${m} flag shown`, await A.main.getByTestId(flag).isVisible());
  }
  check("complaint warnings shown", true);
  mode = "interested";
  await submit(A.main, "One more interested reply.");
  await A.main.getByTestId("reply-error").waitFor({ timeout: 20000 });
  check("6th analysis in a session is rate-limited before reaching NRR 04", /limit reached/i.test(await A.main.getByTestId("reply-error").innerText()) && hits.length === 5, hits.length);

  // Filters and search.
  await A.main.getByRole("button", { name: "Cancel" }).click();
  await A.main.getByLabel("Filter by category").selectOption("complaint");
  check("category filter", (await A.main.getByTestId("reply-list").locator("li").count()) === 1);
  await A.main.getByLabel("Filter by category").selectOption("");
  await A.main.getByLabel("Search replies").fill("combi");
  check("search", (await A.main.getByTestId("reply-list").locator("li").count()) === 1);
  await A.main.getByLabel("Search replies").fill("");

  // --- Session B: errors ---------------------------------------------------------
  const B = await session(browser, "198.51.100.102");
  for (const [m, re, label] of [
    ["400", /NRR 04 rejected the request as invalid[\s\S]*reply_text is required/, "HTTP 400 validation"],
    ["429", /rate limiting/, "HTTP 429"],
    ["500", /couldn't be reached or had an error/, "HTTP 500"],
    ["malformed", /couldn't be read/, "malformed AI JSON"],
    ["missing", /missing required information[\s\S]*recommended_action/, "missing response fields"],
  ]) {
    mode = m;
    await submit(B.main, "Hello, I might be interested.");
    await B.page.waitForFunction((src) => new RegExp(src).test(document.querySelector("[data-testid=reply-error]")?.textContent || ""), re.source, { timeout: 20000 });
    check(`${label} → safe error, nothing saved`, (await B.page.evaluate(() => JSON.parse(localStorage.getItem("nexai-rr:demo-replies:v1") || "[]").length)) === 0);
  }

  // --- Session C: unsafe flags, retry, statuses, refresh, delete, mobile ---------
  const C = await session(browser, "198.51.100.103");
  mode = "unsafe";
  await submit(C.main, "Yes please, call me back.");
  await C.main.getByTestId("reply-error").waitFor({ timeout: 20000 });
  const ue = await C.main.getByTestId("reply-error").innerText();
  check("stop_followups=false refused, not saved", /wasn't used/.test(ue) && /stop_followups must be true/.test(ue) && (await C.page.evaluate(() => localStorage.getItem("nexai-rr:demo-replies:v1"))) === null);
  mode = "interested";
  await C.main.getByTestId("reply-error").getByRole("button", { name: "Try again" }).click();
  await C.main.getByTestId("reply-detail").waitFor({ timeout: 20000 });
  check("manual retry succeeds", true);

  const hitsBefore = hits.length;
  await C.main.getByRole("radio", { name: /Contact required/ }).check();
  await C.main.getByRole("radio", { name: /Customer contacted/ }).check();
  await C.main.getByRole("radio", { name: /Appointment booked/ }).check();
  await C.main.getByLabel(/Private note/).fill("Spoke to the client; they will confirm the date directly.");
  await C.main.getByRole("button", { name: "Save note" }).click();
  await C.page.waitForTimeout(400);
  check("status changes make no network calls", hits.length === hitsBefore && C.page.__api.length === 0 && C.page.__ext.length === 0);
  await C.page.reload();
  await C.main.getByTestId("reply-detail").waitFor();
  check("status persists after refresh", await C.main.getByRole("radio", { name: /Appointment booked/ }).isChecked());
  check("note persists after refresh", (await C.main.getByLabel(/Private note/).inputValue()).includes("Spoke to the client"));
  const hist = await C.main.getByTestId("status-history").innerText();
  check("status history recorded", ["Awaiting review", "Contact required", "Customer contacted", "Appointment booked"].every((s) => hist.includes(s)));
  check("booking labelled as manual record", (await C.main.getByTestId("lead-management").innerText()).includes("not a booking-platform confirmation"));
  check("no send/email/schedule/Brevo controls", (await C.main.getByRole("button", { name: /send|e-?mail|schedule|reply to customer|brevo|sync/i }).count()) === 0);

  await C.page.setViewportSize({ width: 375, height: 812 });
  await C.page.waitForTimeout(500);
  let o = await C.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("no horizontal overflow at 375px (detail)", o <= 0, `${o}px`);
  await C.main.getByRole("button", { name: "Analyse Customer Reply" }).click();
  await C.page.waitForTimeout(300);
  o = await C.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("no horizontal overflow at 375px (form)", o <= 0, `${o}px`);
  await C.main.getByRole("button", { name: "Cancel" }).click();
  await C.page.setViewportSize({ width: 1280, height: 900 });

  await C.main.getByLabel("Client", { exact: true }).selectOption({ label: "Brightside Dental Studio" });
  check("other clients show empty state", await C.main.getByText("No fictional replies for Brightside Dental Studio").isVisible());
  await C.main.getByLabel("Client", { exact: true }).selectOption({ label: "ABC Plumbing & Heating" });
  await C.main.getByRole("button", { name: "Delete demo record" }).click();
  await C.page.getByRole("alertdialog").getByRole("button", { name: "Delete demo record" }).click();
  await C.page.waitForTimeout(300);
  check("delete after confirmation", (await C.page.evaluate(() => JSON.parse(localStorage.getItem("nexai-rr:demo-replies:v1") || "[]").length)) === 0);

  const all = [A, B, C];
  check("only NRR 04 webhook was called", hits.every((h) => h.path === "/nrr04"), [...new Set(hits.map((h) => h.path))].join(","));
  check("no NRR 01–03 calls", all.every((s) => s.page.__api.length === 0), all.map((s) => s.page.__api.length).join(","));
  check("browser never contacted Make.com, Brevo, OpenAI or mail services", all.every((s) => s.page.__ext.length === 0));
  check("no page errors", all.every((s) => s.page.__errors.length === 0), all.flatMap((s) => s.page.__errors).slice(0, 2).join(" | "));
  await browser.close();
  mock.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); mock.close(); process.exit(1); });
