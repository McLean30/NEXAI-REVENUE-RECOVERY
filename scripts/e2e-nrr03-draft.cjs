/* Milestone 7 — Create Brevo Draft (NRR 03, TEST MODE), end to end, against a
 * LOCAL MOCK of the Make.com webhook. No real Make.com or Brevo activity.
 *
 * 1. Start the app with the mock webhook:
 *      MAKE_NRR03_WEBHOOK_URL=http://127.0.0.1:4014/nrr03 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1 npm start
 * 2. E2E_DEMO_PASSWORD=<password> node scripts/e2e-nrr03-draft.cjs   (MOCK_MAKE_PORT to change 4014) */
const http = require("node:http");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const PORT = Number(process.env.MOCK_MAKE_PORT || 4014);
const PW = process.env.E2E_DEMO_PASSWORD;
if (!PW) { console.error("Set E2E_DEMO_PASSWORD"); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { if (ok) pass++; else fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra !== "" ? ` (${extra})` : ""}`); };

const T = '{{ contact.FIRSTNAME|default:"there" }}';
const DRAFT = {
  id: "demo-campaign-m7e2e001", status: "demo_draft", clientId: "demo-client-abc-plumbing", clientName: "ABC Plumbing & Heating",
  campaignGoal: "Reactivate past customers who are due or overdue a boiler service or heating check",
  campaignName: "Winter Boiler Service Reminder", targetSegment: "Past boiler service customers", targetSegmentSource: "nrr02",
  subjectLines: ["Is your boiler ready for winter?"], subject: "Is your boiler ready for winter?",
  emailBody: `Hello ${T},\n\nIt has been a while since we last serviced your boiler.\n\nKind regards,\nABC Plumbing & Heating`,
  followUpEmail: "", callToAction: "Reply to this email to arrange a convenient time", warnings: [], approvedOffer: null, ctaUrl: null,
  createdAt: "2026-11-30T09:00:00.000Z", updatedAt: "2026-11-30T09:00:00.000Z", source: { nrr02CompletedAt: "2026-11-30T09:00:00.000Z", nrr02DurationMs: 20000, responseFields: [] },
};
const GOOD = { ok: true, campaign_id: 987654, campaign_name: DRAFT.campaignName, campaign_status: "draft", provider: "brevo", test_mode: true, sent: false, scheduled: false, recipients_attached: false };
const hits = [];
let mode = "good";
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const b = JSON.parse(body || "{}");
    hits.push({ path: req.url, body: b });
    const send = (status, obj, delay = 900) => setTimeout(() => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof obj === "string" ? obj : JSON.stringify(obj)); }, delay);
    if (b.draft_only !== true) return send(400, { ok: false, error: "campaign_preparation_blocked", message: "Campaign preparation blocked because human approval and/or verified marketing eligibility is missing. Demo requests keep both safety approvals false." });
    if (mode === "good") return send(200, GOOD);
    if (mode === "missing_id") return send(200, { ...GOOD, campaign_id: undefined });
    if (mode === "400") return send(400, { ok: false, error: "invalid_request", message: "subject_line is required" });
    if (mode === "401") return send(401, "Unauthorized");
    if (mode === "403") return send(403, "Forbidden");
    if (mode === "429") return send(429, "Too many requests");
    if (mode === "500") return send(500, "Scenario failed");
  });
});

async function session(browser, ip) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
  const page = await ctx.newPage();
  page.__api = []; page.__ext = []; page.__errors = [];
  page.on("request", (r) => {
    if (/\/api\/nrr0[124]\//.test(r.url())) page.__api.push(r.url());
    if (/make\.com|127\.0\.0\.1:4014|brevo\.com|sendinblue|openai/i.test(r.url())) page.__ext.push(r.url());
  });
  page.on("pageerror", (e) => page.__errors.push(e.message));
  await page.goto(BASE + "/campaign-studio");
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => u.pathname === "/campaign-studio", { timeout: 15000 });
  await page.evaluate((d) => localStorage.setItem("nexai-rr:demo-campaigns:v1", JSON.stringify([d])), DRAFT);
  await page.reload();
  const main = page.getByRole("main");
  const card = main.getByTestId("brevo-draft");
  await card.waitFor();
  return { ctx, page, main, card };
}
const confirmAndRun = async (card, dbl = false) => {
  await card.getByRole("button", { name: "Create Brevo Draft" }).click();
  const btn = card.getByRole("button", { name: "Confirm — Create Unsent Brevo Draft" });
  if (dbl) await btn.dblclick(); else await btn.click();
};

(async () => {
  await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();

  // --- A: happy path, duplicates, refresh, edits, mobile ------------------------
  const A = await session(browser, "198.51.100.201");
  const anonCtx = await browser.newContext();
  check("unauthenticated draft POST → 401", (await anonCtx.request.post(BASE + "/api/nrr03/create-draft", { data: {}, maxRedirects: 0 })).status() === 401);
  await anonCtx.close();
  check("cross-origin draft POST → 403", (await A.ctx.request.post(BASE + "/api/nrr03/create-draft", { data: { client_id: "demo-client-abc-plumbing" }, headers: { origin: "https://evil.example" } })).status() === 403);
  const noConfirm = await A.ctx.request.post(BASE + "/api/nrr03/create-draft", { data: { client_id: "demo-client-abc-plumbing", draft: {} }, headers: { origin: new URL(BASE).origin } });
  check("request without confirmation refused, nothing called", noConfirm.status() === 400 && hits.length === 0, noConfirm.status());
  check("nothing runs when Campaign Studio opens", hits.length === 0);
  const st = await A.card.getByTestId("draft-statuses").innerText();
  check("separate statuses shown", ["Demo draft saved locally", "No Brevo draft yet", "Human review pending", "Marketing eligibility unverified", "Not approved for sending"].every((t) => st.includes(t)), st.replace(/\n/g, " | "));

  await A.card.getByRole("button", { name: "Create Brevo Draft" }).click();
  const conf = await A.card.getByTestId("draft-confirm").innerText();
  check("confirmation shows warning and details", conf.includes("TEST MODE — Creates an unsent draft in Brevo. No recipients will be attached and no emails will be sent.") && conf.includes("info@nexai-digital.com") && conf.includes(DRAFT.subject) && /human_approved: false/.test(conf) && conf.includes(`Hello ${T},`));
  await A.card.getByRole("button", { name: "Cancel" }).click();
  check("cancel makes no request", hits.length === 0);

  mode = "good";
  await confirmAndRun(A.card, true);
  await A.card.getByText("Creating an unsent draft in Brevo (test mode)...").waitFor({ timeout: 5000 });
  check("loading message shown", true);
  await A.card.getByTestId("draft-created").waitFor({ timeout: 20000 });
  check("exactly one request despite double click", hits.length === 1, hits.length);
  const sent = hits[0].body;
  check("request booleans exact", sent.draft_only === true && sent.human_draft_approved === true && sent.test_mode === true && sent.human_approved === false && sent.marketing_eligibility_verified === false);
  check("request uses saved draft and server segment figures", sent.campaign_name === DRAFT.campaignName && sent.subject_line === DRAFT.subject && sent.segment_contact_count === 30 && sent.verified_eligible_contacts === 0 && sent.follow_up_email === null);
  check("placeholder preserved, no marker", sent.email_body === DRAFT.emailBody && !JSON.stringify(sent).includes("[[NRR_FIRSTNAME]]"));
  check("no recipients or personal data", !/recipient|list_id|@/.test(JSON.stringify(sent)));
  const ok = await A.card.getByTestId("draft-created").innerText();
  check("success panel complete", ["Brevo draft created successfully", "987654", "Draft", "info@nexai-digital.com", "Test mode", "No recipients were attached.", "No emails were sent or scheduled."].every((t) => ok.includes(t)));
  await A.page.reload(); await A.card.getByTestId("draft-created").waitFor();
  check("ID survives refresh", (await A.card.getByTestId("brevo-campaign-id").innerText()) === "987654");
  check("still not approved for sending", (await A.card.getByTestId("draft-statuses").innerText()).includes("Not approved for sending"));
  check("Create button blocked after success (no accidental duplicate)", await A.card.getByRole("button", { name: "Create Brevo Draft" }).isDisabled());
  await A.main.getByRole("button", { name: "Edit draft" }).click();
  await A.main.getByLabel("Call to action").fill("Reply to this email and we'll arrange a time");
  await A.main.getByRole("button", { name: "Save demo draft" }).click();
  await A.card.getByTestId("draft-content-changed").waitFor();
  check("editing later notes the change and sends nothing", hits.length === 1);
  await A.page.setViewportSize({ width: 375, height: 812 }); await A.page.waitForTimeout(500);
  let o = await A.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("no horizontal overflow at 375px (created state)", o <= 0, `${o}px`);
  await A.card.getByRole("checkbox").check();
  await A.card.getByRole("button", { name: "Create Brevo Draft" }).click(); await A.page.waitForTimeout(400);
  o = await A.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check("no horizontal overflow at 375px (confirmation)", o <= 0, `${o}px`);
  await A.card.getByRole("button", { name: "Cancel" }).click();
  check("no extra request from the mobile checks", hits.length === 1);

  // --- B: definite rejections (400, 401, 403) ------------------------------------
  const B = await session(browser, "198.51.100.202");
  for (const [m, re] of [["400", /No Brevo draft was created[\s\S]*subject_line is required/], ["401", /No Brevo draft was created/], ["403", /No Brevo draft was created/]]) {
    mode = m;
    await confirmAndRun(B.card);
    await B.page.waitForFunction((src) => new RegExp(src).test(document.querySelector("[data-testid=draft-error]")?.textContent || ""), re.source, { timeout: 20000 });
    check(`HTTP ${m} → not created, retry allowed`, (await B.card.getByRole("button", { name: "Create Brevo Draft" }).isEnabled()) && (await B.card.getByTestId("draft-uncertain").count()) === 0);
  }

  // --- C: uncertain outcomes (429 is definite; 500 and missing ID are uncertain) ---
  const C = await session(browser, "198.51.100.203");
  mode = "429";
  await confirmAndRun(C.card);
  await C.card.getByTestId("draft-error").waitFor({ timeout: 20000 });
  check("HTTP 429 → not created", (await C.card.getByTestId("draft-error").innerText()).includes("No Brevo draft was created"));
  mode = "500";
  await confirmAndRun(C.card);
  await C.card.getByTestId("draft-uncertain").waitFor({ timeout: 20000 });
  check("HTTP 500 → uncertain warning", (await C.card.getByTestId("draft-uncertain").innerText()).includes("a draft may already exist in Brevo"));
  await C.page.reload(); await C.card.getByTestId("draft-uncertain").waitFor();
  check("uncertain state survives refresh and blocks retry", await C.card.getByRole("button", { name: "Create Brevo Draft" }).isDisabled());
  await C.card.getByRole("checkbox").check();
  mode = "missing_id";
  await confirmAndRun(C.card);
  await C.page.waitForTimeout(2500);
  check("missing campaign ID → uncertain, never success", (await C.card.getByTestId("draft-uncertain").count()) === 1 && (await C.card.getByTestId("draft-created").count()) === 0);

  // --- D: existing NRR 03 safety-block preparation still works -------------------
  const D = await session(browser, "198.51.100.204");
  const prep = D.main.getByTestId("brevo-preparation");
  await prep.getByRole("button", { name: "Prepare Campaign" }).click();
  await prep.getByRole("button", { name: "Run test preparation (NRR 03)" }).click();
  await prep.getByTestId("preparation-blocked").waitFor({ timeout: 20000 });
  const last = hits[hits.length - 1].body;
  check("Prepare Campaign still returns the expected safety block", true);
  check("preparation request has no draft flags", last.draft_only === undefined && last.human_draft_approved === undefined && last.human_approved === false);

  const all = [A, B, C, D];
  check("only the NRR 03 webhook was called", hits.every((h) => h.path === "/nrr03"));
  check("no NRR 01, 02 or 04 calls", all.every((s) => s.page.__api.length === 0), all.map((s) => s.page.__api.length).join(","));
  check("browser never contacted Make.com or Brevo", all.every((s) => s.page.__ext.length === 0));
  check("no send/schedule/recipient controls", (await A.main.getByRole("button", { name: /send|schedule|recipient|contact list|import/i }).count()) === 0);
  check("no page errors", all.every((s) => s.page.__errors.length === 0), all.flatMap((s) => s.page.__errors).slice(0, 2).join(" | "));
  await browser.close();
  mock.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); mock.close(); process.exit(1); });
