/* NRR 03 Brevo Campaign Preparation (TEST MODE), end to end, against a LOCAL
 * MOCK of the Make.com webhook. No real Make.com, Brevo or email activity.
 *
 * 1. Start the app with the mock webhook:
 *      MAKE_NRR03_WEBHOOK_URL=http://127.0.0.1:4012/nrr03 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1 npm start
 * 2. E2E_DEMO_PASSWORD=<password> node scripts/e2e-nrr03.cjs   (MOCK_MAKE_PORT to change 4012) */
const http = require("node:http");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const PORT = Number(process.env.MOCK_MAKE_PORT || 4012);
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra !== "" ? ` (${extra})` : ""}`); };

const DRAFT = {
  id: "demo-campaign-e2e00001", status: "demo_draft", clientId: "demo-client-abc-plumbing", clientName: "ABC Plumbing & Heating",
  campaignGoal: "Reactivate past customers who are due or overdue a boiler service or heating check",
  campaignName: "Winter boiler service reminder", targetSegment: "Past boiler service customers", targetSegmentSource: "nrr02",
  subjectLines: ["Is your boiler ready for winter?", "A quick reminder about your boiler service"], subject: "Is your boiler ready for winter?",
  emailBody: "Hello {{ contact.FIRSTNAME|default:\"there\" }},\n\nIt has been a while since we last serviced your boiler. A routine service helps keep it running safely.\n\nKind regards,\nABC Plumbing & Heating",
  followUpEmail: "Hello {{ contact.FIRSTNAME|default:\"there\" }},\n\nJust a gentle reminder about your boiler service.", callToAction: "Reply to this email to arrange a convenient time",
  warnings: ["Marketing eligibility is unverified for every contact."], approvedOffer: null, ctaUrl: null,
  createdAt: "2026-11-29T10:00:00.000Z", updatedAt: "2026-11-29T10:00:00.000Z",
  source: { nrr02CompletedAt: "2026-11-29T10:00:00.000Z", nrr02DurationMs: 21000, responseFields: ["campaign_name"] },
};
const hits = [];
let mode = "blocked";
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits.push(body);
    const send = (status, obj, delay = 1200) => setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof obj === "string" ? obj : JSON.stringify(obj)); }, delay);
    if (mode === "blocked") return send(400, { error: "Campaign blocked: human_approved must be true and marketing eligibility must be verified" });
    if (mode === "invalid") return send(400, { error: "Missing required field: sender_name" });
    if (mode === "500") return send(500, "Scenario failed");
    if (mode === "simulated") return send(200, { status: "simulated", simulated: true, message: "Test mode: simulated Brevo draft only", draft: { campaign_name: DRAFT.campaignName, subject: DRAFT.subject, sender: "ABC Plumbing & Heating (demo)" } });
  });
});

(async () => {
  await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.80" } });
  const page = await ctx.newPage();
  const external = [];
  page.on("request", (r) => { if (/make\.com|127\.0\.0\.1:4012|brevo|sendinblue|openai/i.test(r.url())) external.push(r.url()); });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const anon = await ctx.request.post(BASE + "/api/nrr03/prepare", { data: {}, maxRedirects: 0 });
  check("unauthenticated NRR 03 POST → 401", anon.status() === 401, anon.status());

  await page.goto(BASE + "/campaign-studio");
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === "/campaign-studio", { timeout: 15000 });
  await page.evaluate((d) => localStorage.setItem("nexai-rr:demo-campaigns:v1", JSON.stringify([d])), DRAFT);
  await page.reload();
  const main = page.getByRole("main");
  const section = main.getByTestId("brevo-preparation");
  await section.waitFor();

  const cross = await ctx.request.post(BASE + "/api/nrr03/prepare", { data: { client_id: DRAFT.clientId, draft: {} }, headers: { origin: "https://evil.example" } });
  check("cross-origin POST → 403", cross.status() === 403, cross.status());

  const st = await section.getByTestId("preparation-statuses").innerText();
  check("statuses: Ready for review / Blocked — eligibility unverified / Awaiting Brevo setup / Not approved", /Ready for review/.test(st) && /Blocked — eligibility unverified/.test(st) && /Awaiting Brevo setup/.test(st) && /Not approved for sending/.test(st), st.replace(/\n/g, " | "));
  const txt = await section.innerText();
  for (const t of ["ABC Plumbing & Heating", DRAFT.campaignName, DRAFT.subject, DRAFT.targetSegment, DRAFT.callToAction, "0 of 100 verified eligible", "94 unverified, 6 suppressed/ineligible", "Not connected · awaiting Brevo setup"]) check(`summary shows “${t.slice(0, 40)}”`, txt.includes(t));

  // Preview first; no call yet.
  await section.getByRole("button", { name: "Prepare Campaign" }).click();
  const preview = section.getByTestId("preparation-preview");
  await preview.waitFor();
  const pv = await preview.innerText();
  check("preview shows DEMO MODE — NO EMAILS WILL BE SENT", pv.includes("DEMO MODE — NO EMAILS WILL BE SENT"));
  check("preview shows fictional count 30 and eligibility", /fictional customer count\s*30/i.test(pv) && /0 verified eligible/.test(pv));
  check("preview shows approval status not approved", pv.includes("Not approved for sending (human_approved: false)"));
  check("no NRR 03 call before confirming", hits.length === 0);
  await preview.getByRole("button", { name: "Back to editing" }).click();
  check("Back to editing opens the editor", await main.getByRole("button", { name: "Save demo draft" }).isVisible());
  await main.getByRole("button", { name: "Cancel edits" }).click();

  // Expected safety block, with duplicate-click protection.
  await section.getByRole("button", { name: "Prepare Campaign" }).click();
  await section.getByRole("button", { name: "Run test preparation (NRR 03)" }).dblclick();
  await section.getByText("NRR 03 is checking the campaign in test mode...").waitFor({ timeout: 5000 });
  check("loading text shown", true);
  await section.getByTestId("preparation-blocked").waitFor({ timeout: 20000 });
  check("one NRR 03 call despite repeated clicks", hits.length === 1, hits.length);
  const blk = await section.getByTestId("preparation-blocked").innerText();
  check("blocked message shown", blk.includes("Campaign preparation blocked: Marketing eligibility and final approval must be completed before progressing."));
  check("shown as expected safety block, not an error", blk.includes("expected safety block") && (await section.getByTestId("preparation-error").count()) === 0);
  const sent = JSON.parse(hits[0]);
  check("truthful values sent", sent.human_approved === false && sent.marketing_eligibility_verified === false && sent.verified_eligible_contacts === 0 && sent.test_mode === true, JSON.stringify({ a: sent.human_approved, e: sent.marketing_eligibility_verified, v: sent.verified_eligible_contacts, t: sent.test_mode }));
  check("aggregate count only, no personal data", sent.segment_contact_count === 30 && !JSON.stringify(sent).includes("@") && !/abc-demo-\d/.test(JSON.stringify(sent)));
  check("sent the campaign content", sent.campaign_name === DRAFT.campaignName && sent.subject_line === DRAFT.subject && sent.email_body === DRAFT.emailBody);
  check("Brevo placeholder reaches NRR 03 unchanged", sent.email_body.startsWith('Hello {{ contact.FIRSTNAME|default:"there" }},') && sent.follow_up_email === DRAFT.followUpEmail && !hits[0].includes("Sarah"));
  await page.reload();
  await section.getByTestId("preparation-blocked").waitFor();
  check("result persists after refresh", true);

  // Invalid request (400) and 500 → retry → simulated.
  mode = "invalid";
  await section.getByRole("button", { name: "Prepare Campaign" }).click();
  await section.getByRole("button", { name: "Run test preparation (NRR 03)" }).click();
  await section.getByTestId("preparation-error").waitFor({ timeout: 20000 });
  const inv = await section.getByTestId("preparation-error").innerText();
  check("HTTP 400 validation error shown clearly", inv.includes("Invalid request") && inv.includes("Missing required field: sender_name"), inv.replace(/\n/g, " | "));
  mode = "500";
  await section.getByRole("button", { name: "Try again" }).click();
  await section.getByRole("button", { name: "Run test preparation (NRR 03)" }).click();
  await page.waitForFunction(() => /couldn't be reached/.test(document.querySelector("[data-testid=preparation-error]")?.textContent || ""), null, { timeout: 20000 });
  check("HTTP 500 → friendly error", true);
  mode = "simulated";
  await section.getByRole("button", { name: "Try again" }).click();
  await section.getByRole("button", { name: "Run test preparation (NRR 03)" }).click();
  await section.getByTestId("preparation-simulated").waitFor({ timeout: 20000 });
  const sim = await section.getByTestId("preparation-simulated").innerText();
  check("simulated draft labelled SIMULATED DRAFT — NOT CREATED IN BREVO", sim.includes("SIMULATED DRAFT — NOT CREATED IN BREVO") && sim.includes(DRAFT.campaignName));
  check("never claims a real Brevo campaign", /No campaign exists in Brevo/.test(sim));

  // Editing clears the result; edits persist.
  await main.getByRole("button", { name: "Edit draft" }).click();
  await main.getByLabel("Call to action").fill("Reply to this email and we'll arrange a time");
  check("Prepare disabled while editing", await section.getByRole("button", { name: "Prepare Campaign" }).isDisabled());
  await main.getByRole("button", { name: "Save demo draft" }).click();
  await page.reload();
  await section.waitFor();
  check("edited draft saved and reopened after refresh", (await section.innerText()).includes("Reply to this email and we'll arrange a time"));
  check("old preparation result cleared after content change", (await section.getByTestId("preparation-simulated").count()) === 0);

  // Mobile layout.
  await page.setViewportSize({ width: 375, height: 812 });
  await section.getByRole("button", { name: "Prepare Campaign" }).click();
  await page.waitForTimeout(500);
  const o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const offenders = o > 0 ? await page.evaluate(() => [...document.querySelectorAll("main *")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > innerWidth + 1).slice(0, 8).map((e) => `${e.tagName}.${String(e.className).slice(0, 50)} r=${Math.round(e.getBoundingClientRect().right)} w=${Math.round(e.getBoundingClientRect().width)}`).join(" | ")) : "";
  check("no horizontal overflow at 375px (preview open)", o <= 0, `${o}px ${offenders}`);

  check("no send/schedule/approve/import/activate controls", (await main.getByRole("button", { name: /send|schedule|approve|import|activate/i }).count()) === 0);
  check("browser never contacted Make.com or Brevo", external.length === 0, external.join());
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await browser.close();
  mock.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); mock.close(); process.exit(1); });
