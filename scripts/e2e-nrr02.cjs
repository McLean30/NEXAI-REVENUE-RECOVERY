/* NRR 01 → NRR 02 → Campaign Studio, end to end, against LOCAL MOCKS of the
 * Make.com webhooks. No real AI or Make.com call is made.
 *
 * 1. Start the app with the mock webhooks:
 *      MAKE_NRR01_WEBHOOK_URL=http://127.0.0.1:4011/nrr01 MAKE_NRR02_WEBHOOK_URL=http://127.0.0.1:4011/nrr02 \
 *      NRR_TEST_ALLOW_LOCAL_WEBHOOK=1 npm start
 * 2. E2E_DEMO_PASSWORD=<password> node scripts/e2e-nrr02.cjs   (MOCK_MAKE_PORT to change 4011) */
const http = require("node:http");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const PORT = Number(process.env.MOCK_MAKE_PORT || 4011);
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra !== "" ? ` (${extra})` : ""}`); };

const ANALYSIS = {
  recommended_segment: "boiler_service",
  reasoning: "17 customers are 24+ months since their last service.",
  campaign_strategy: "Friendly reminder without discounts.",
  subject_lines: ["Time for your boiler service", "Stay warm this winter", "A quick reminder"],
  email_draft: "Hello,\n\nThere is no approved offer associated with this message.",
  follow_up_draft: "Hello again",
  call_to_action: "Reply to book",
  warnings: ["Eligibility is not verified."],
};
const CAMPAIGN = {
  campaign_name: "Winter boiler service reminder",
  target_segment: "Past boiler service customers",
  subject_lines: ["Is your boiler ready for winter?", "A quick reminder about your boiler service", "Keeping your home warm this winter"],
  email_body: "Hello [[NRR_FIRSTNAME]],\n\nIt has been a while since we last serviced your boiler. A routine service helps keep it running safely and efficiently through the colder months.\n\nKind regards,\nABC Plumbing & Heating",
  follow_up_email: "Hello [[NRR_FIRSTNAME]],\n\nJust a gentle reminder about your boiler service.\n\nKind regards,\nABC Plumbing & Heating",
  call_to_action: "Reply to this email to arrange a convenient time",
  warnings: ["Marketing eligibility is unverified for every contact.", "Check consent before any contact."],
};
const hits = { nrr01: [], nrr02: [] };
let mode02 = "good";
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const which = req.url.includes("nrr02") ? "nrr02" : "nrr01";
    hits[which].push(body);
    const send = (status, text, delay = 1200) => setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(text); }, delay);
    if (which === "nrr01") return send(200, JSON.stringify(ANALYSIS), 600);
    if (mode02 === "good") return send(200, JSON.stringify(JSON.stringify(CAMPAIGN)), 1800);
    if (mode02 === "500") return send(500, "Scenario failed");
    if (mode02 === "400") return send(400, JSON.stringify({ error: "Validation failed", missing_fields: ["business_tone"] }));
    if (mode02 === "badjson") return send(200, "Sure! Here is a campaign for you.");
    if (mode02 === "nomarker") return send(200, JSON.stringify({ ...CAMPAIGN, email_body: "Hello,\n\nIt has been a while since your last boiler service." }));
  });
});

(async () => {
  await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.70" } });
  const page = await ctx.newPage();
  const external = [];
  page.on("request", (r) => { if (/make\.com|127\.0\.0\.1:4011|brevo|openai/i.test(r.url())) external.push(r.url()); });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const anon = await ctx.request.post(BASE + "/api/nrr02/campaign", { data: {}, maxRedirects: 0 });
  check("unauthenticated NRR 02 POST → 401", anon.status() === 401, anon.status());

  await page.goto(BASE + "/customer-databases");
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === "/customer-databases", { timeout: 15000 });
  const main = page.getByRole("main");

  // NRR 01 first.
  await main.getByRole("button", { name: "Analyse Customer Database" }).click();
  await main.getByTestId("analysis-results").waitFor({ timeout: 20000 });
  const create = main.getByRole("button", { name: /Create Campaign Draft|Creating/ });
  check("Create Campaign Draft appears after a successful analysis", await create.isVisible());
  await page.waitForTimeout(1000);
  check("NRR 02 is never triggered automatically", hits.nrr02.length === 0);

  // Security: cross-origin and tampered hand-off.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("nexai-rr:demo-nrr01-analysis:v1")));
  const cross = await ctx.request.post(BASE + "/api/nrr02/campaign", { data: { client_id: "demo-client-abc-plumbing", analysis: stored.analysis, analysis_token: stored.token }, headers: { origin: "https://evil.example" } });
  check("cross-origin NRR 02 POST → 403", cross.status() === 403, cross.status());
  const tampered = await ctx.request.post(BASE + "/api/nrr02/campaign", { data: { client_id: "demo-client-abc-plumbing", analysis: { ...stored.analysis, reasoning: "invented" }, analysis_token: stored.token }, headers: { origin: new URL(BASE).origin } });
  check("tampered analysis rejected (409) without calling NRR 02", tampered.status() === 409 && hits.nrr02.length === 0, tampered.status());

  // Failure keeps the analysis; manual retry.
  mode02 = "500";
  await create.click();
  await main.getByTestId("create-error").waitFor({ timeout: 20000 });
  check("HTTP 500 → friendly error", /couldn't be reached|had an error/.test(await main.getByTestId("create-error").innerText()));
  check("analysis still shown after failure", await main.getByTestId("analysis-results").isVisible());
  check("NRR 01 not re-run", hits.nrr01.length === 1, hits.nrr01.length);
  mode02 = "400";
  await main.getByTestId("create-draft").getByRole("button", { name: "Try again" }).click();
  await main.getByTestId("create-missing").waitFor({ timeout: 20000 });
  check("HTTP 400 reports the exact missing fields", (await main.getByTestId("create-missing").innerText()).includes("business_tone"));
  mode02 = "nomarker";
  await main.getByTestId("create-draft").getByRole("button", { name: "Try again" }).click();
  await page.waitForFunction(() => /wasn't personalised correctly/.test(document.querySelector("[data-testid=create-error]")?.textContent || ""), null, { timeout: 20000 });
  check("missing [[NRR_FIRSTNAME]] marker → clear validation error", (await main.getByTestId("create-missing").innerText()).includes("email_body: [[NRR_FIRSTNAME]] marker missing"));
  check("no draft saved after the marker error", await page.evaluate(() => !localStorage.getItem("nexai-rr:demo-campaigns:v1") || JSON.parse(localStorage.getItem("nexai-rr:demo-campaigns:v1")).length === 0));

  // Success, with duplicate-click protection.
  mode02 = "good";
  const before = hits.nrr02.length;
  await main.getByTestId("create-draft").getByRole("button", { name: "Try again" }).dblclick();
  await main.getByText("AI is creating your campaign...").waitFor({ timeout: 5000 });
  check("loading message shown", true);
  check("button disabled while creating", await main.getByTestId("create-draft").getByRole("button", { name: /Creating/ }).isDisabled());
  await page.waitForURL(/\/campaign-studio\?draft=/, { timeout: 20000 });
  check("one NRR 02 call despite repeated clicks", hits.nrr02.length === before + 1, hits.nrr02.length - before);
  check("NRR 01 still only ran once", hits.nrr01.length === 1);

  const sent = JSON.parse(hits.nrr02[hits.nrr02.length - 1]);
  check("NRR 02 body has exactly the 8 contract fields", Object.keys(sent).sort().join() === "brand_tone,business_description,business_name,campaign_goal,campaign_strategy,services,target_segment,test_mode", Object.keys(sent).join(","));
  check("test_mode true, services array", sent.test_mode === true && Array.isArray(sent.services));
  check("uses the NRR 01 analysis", sent.campaign_strategy === ANALYSIS.campaign_strategy && sent.target_segment === "Past boiler service customers");
  check("brand tone included", /^Friendly, professional and reassuring/.test(sent.brand_tone));
  check("no personal data", !JSON.stringify(sent).includes("@") && !/abc-demo-\d/.test(JSON.stringify(sent)));

  // Campaign Studio.
  await main.getByTestId("draft-editor").waitFor();
  const studio = await main.innerText();
  check("human-review label", studio.includes("AI-generated campaign — human review required"));
  check("DEMO DRAFT — NOT APPROVED FOR SENDING shown", studio.includes("DEMO DRAFT — NOT APPROVED FOR SENDING"));
  check("campaign name shown", (await main.getByTestId("campaign-name").innerText()) === CAMPAIGN.campaign_name);
  for (const id of ["section-overview", "section-subjects", "section-email", "section-followup", "section-cta", "section-warnings"]) check(`${id} visible`, await main.getByTestId(id).isVisible());
  check("three subject lines selectable", (await main.getByTestId("section-subjects").getByRole("radio").count()) === 3);
  check("warnings as separate items", studio.includes(CAMPAIGN.warnings[0]) && studio.includes(CAMPAIGN.warnings[1]));
  check("no send/schedule/approve/import/activate controls", (await main.getByRole("button", { name: /send|schedule|approve|import|activate/i }).count()) === 0);
  const scen = (await main.getByTestId("scenario-status").innerText()).split("\n").filter(Boolean);
  const statusOf = (id) => scen[scen.findIndex((l) => l.startsWith(id)) - 1];
  const TESTED = "Tested from the live dashboard · 2 Dec 2026";
  check("scenario statuses: all four verified from the live dashboard, with evidence",
    ["NRR 01", "NRR 02", "NRR 03", "NRR 04"].every((id) => statusOf(id) === TESTED), scen.join(" | "));
  check("NRR 04 status doesn't claim automatic email capture", /pasted/.test(scen.join(" ")) && /isn't built yet/.test(scen.join(" ")));

  // Brevo first-name placeholder: stored exactly, previewed only.
  const TOKEN = '{{ contact.FIRSTNAME|default:"there" }}';
  const stored0 = await page.evaluate(() => JSON.parse(localStorage.getItem("nexai-rr:demo-campaigns:v1"))[0]);
  check("marker converted: stored drafts contain the exact Brevo placeholder", stored0.emailBody.startsWith(`Hello ${TOKEN},`) && stored0.followUpEmail.startsWith(`Hello ${TOKEN},`));
  check("temporary marker never stored", !JSON.stringify(stored0).includes("[[NRR_FIRSTNAME]]"));
  check("placeholder shown in the email", (await main.getByTestId("section-email").innerText()).includes(`Hello ${TOKEN},`));
  check("fictional preview: Hello Sarah,", (await main.getByTestId("preview-email").innerText()).startsWith("Hello Sarah,"));
  await main.getByTestId("section-personalised-preview").getByRole("radio", { name: "Customer with no first name" }).click();
  check("fictional preview: Hello there,", (await main.getByTestId("preview-email").innerText()).startsWith("Hello there,"));
  check("placeholder not flagged by copy checks", (await main.getByTestId("review-flags-none").count()) === 1);

  // Edit + save + refresh.
  await main.getByRole("button", { name: "Edit draft" }).click();
  await main.getByRole("radio", { name: CAMPAIGN.subject_lines[1] }).check();
  await main.getByLabel("Main email").fill("Hello,\n\nEdited by the Nexai operator.\n\nKind regards,\nABC Plumbing & Heating");
  await main.getByRole("button", { name: "Save demo draft" }).click();
  await page.reload();
  await main.getByTestId("draft-editor").waitFor();
  check("edits survive a refresh", (await main.getByTestId("chosen-subject").innerText()) === CAMPAIGN.subject_lines[1] && (await main.innerText()).includes("Edited by the Nexai operator."));
  const stored1 = await page.evaluate(() => JSON.parse(localStorage.getItem("nexai-rr:demo-campaigns:v1")).find((d) => d.emailBody.includes("Edited by the Nexai operator.")));
  check("follow-up placeholder preserved after editing and saving", stored1.followUpEmail.startsWith(`Hello ${TOKEN},`) && !stored1.followUpEmail.includes("Sarah"));

  // Mobile layout (view and edit).
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(500);
  let o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("no horizontal overflow at 375px (view)", o <= 0, `${o}px`);
  await main.getByRole("button", { name: "Edit draft" }).click();
  await page.waitForTimeout(300);
  o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("no horizontal overflow at 375px (editing)", o <= 0, `${o}px`);
  await main.getByRole("button", { name: "Cancel edits" }).click();
  await page.setViewportSize({ width: 1280, height: 900 });

  // Return to analysis: shown again without re-running NRR 01; create a second draft.
  await main.getByRole("link", { name: "Return to analysis" }).click();
  await page.waitForURL(/\/customer-databases/);
  await main.getByTestId("analysis-results").waitFor({ timeout: 10000 });
  check("analysis restored without calling NRR 01", hits.nrr01.length === 1);
  await main.getByTestId("create-draft").getByRole("button", { name: "Create Campaign Draft" }).click();
  await page.waitForURL(/\/campaign-studio\?draft=/, { timeout: 20000 });
  await main.getByTestId("draft-list").waitFor();
  check("draft list shows two drafts", (await main.getByTestId("draft-list").getByRole("link").count()) === 2);

  // Reopen the first draft from the list, then discard the current one.
  await main.getByTestId("draft-list").getByRole("link").nth(1).click();
  await page.waitForTimeout(500);
  check("reopened draft keeps saved edits", (await main.innerText()).includes("Edited by the Nexai operator."));
  await main.getByRole("button", { name: "Discard draft" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard draft" }).click();
  await page.waitForTimeout(500);
  check("discard removes a draft", (await main.getByTestId("draft-list").getByRole("link").count()) === 1);

  check("browser never contacted Make.com directly", external.length === 0, external.join());
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await browser.close();
  mock.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); mock.close(); process.exit(1); });
