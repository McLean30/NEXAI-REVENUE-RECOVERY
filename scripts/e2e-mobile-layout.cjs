/* Mobile layout audit (demo mode, fictional data only), Android-sized viewports.
 * Seeds this browser's demo storage with deliberately awkward content (long
 * unbroken words, long placeholders, the Brevo first-name token, many warnings)
 * and checks every page at 360 / 390 / 412 px for:
 *   - horizontal page scrolling;
 *   - elements that spill past the right edge of the screen;
 *   - text squeezed into very narrow columns.
 * Usage: E2E_DEMO_PASSWORD=<password> BASE_URL=http://localhost:3000 node scripts/e2e-mobile-layout.cjs   (SHOT=<dir> for screenshots) */
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const PW = process.env.E2E_DEMO_PASSWORD;
const SHOT = process.env.SHOT;
let failed = 0;
const check = (name, ok, extra) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && extra !== undefined ? ` ${JSON.stringify(extra)}` : ""}`); if (!ok) failed++; };

const T = '{{ contact.FIRSTNAME|default:"there" }}';
const LONG = "Supercalifragilisticexpialidocious-boiler-servicing-reminder-for-the-whole-household";
const now = new Date().toISOString();
const draft = {
  id: "demo-draft-mobile", status: "demo_draft", clientId: "demo-client-abc-plumbing", clientName: "ABC Plumbing & Heating",
  campaignGoal: "Book annual boiler services before winter", campaignName: `Winter reminder ${LONG}`,
  targetSegment: "Past boiler service customers overdue an annual service", targetSegmentSource: "nrr02",
  subjectLines: ["Is your boiler ready for winter?", `A quick reminder ${LONG}`, "Keeping your home warm this winter"],
  subject: "Is your boiler ready for winter?",
  emailBody: `Hello ${T},\n\nIt has been a while since your last boiler service. ${LONG}\n\nBook here: {calendar_link_for_the_winter_boiler_service_campaign_2026}\n\nKind regards,\nABC Plumbing & Heating`,
  followUpEmail: `Hello ${T},\n\nJust a gentle reminder. https://example.test/a-very-long-link-without-any-breaks-${LONG}`,
  callToAction: `Reply to this email to arrange a convenient time ${LONG}`,
  warnings: ["Marketing eligibility is unverified.", `Check consent before any contact ${LONG}`, "Do not include offers that have not been approved by the business owner."],
  approvedOffer: null, ctaUrl: null, createdAt: now, updatedAt: now,
  source: { nrr02CompletedAt: now, nrr02DurationMs: 12000, responseFields: ["campaign_name"] },
};
const analysis = {
  analysis: {
    recommended_segment: `Past boiler service customers ${LONG}`, reasoning: `Many customers are overdue. ${LONG}`,
    campaign_strategy: "A friendly reminder that it has been a while, with an easy way to reply.",
    subject_lines: ["Is your boiler ready for winter?", `Winter checks ${LONG}`, "A quick hello from ABC"],
    email_draft: `Hello there,\n\n${LONG}\n\nKind regards`, follow_up_draft: "Just a quick follow-up.", call_to_action: `Reply to book ${LONG}`,
    warnings: ["No contacts are verified eligible for marketing.", LONG],
  },
  token: "x", approvedOffer: null,
  meta: { test_mode: true, segments_sent: 4, contacts_summarised: 100, verified_eligible_contacts: 0, duration_ms: 9000, completed_at: now },
};
const reply = {
  id: "demo-reply-mobile", clientId: "demo-client-abc-plumbing", clientName: "ABC Plumbing & Heating", campaignName: `Winter reminder ${LONG}`,
  targetSegment: "Past boiler service customers", replyText: `Hi, yes please, I would like a service. ${LONG}`,
  analysis: { category: "interested", summary: `Wants a service. ${LONG}`, recommended_action: "Contact the customer personally to arrange a time.", requires_human: true, stop_followups: true, warnings: [LONG] },
  status: "contact_required", note: "", history: [{ status: "awaiting_review", at: now }, { status: "contact_required", at: now }],
  createdAt: now, updatedAt: now, meta: { durationMs: 1200, completedAt: now },
};

async function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const out = { scroll: document.documentElement.scrollWidth - vw, spill: [], squeezed: [] };
    // Deliberately scrollable areas (overflow auto/scroll) are fine; clipped (hidden) content is not.
    const scroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX)) return true; } return false; };
    for (const el of document.querySelectorAll("main *, header *, [role=dialog] *")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      if (r.right > vw + 1 && !scroller(el)) out.spill.push(`${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ""} "${(el.textContent || "").trim().slice(0, 40)}" right=${Math.round(r.right)}`);
      // Text wider than its own box (e.g. a no-wrap button label cut off or spilling out).
      if (/^(BUTTON|A)$/.test(el.tagName) && el.scrollWidth > el.clientWidth + 1 && !scroller(el)) out.spill.push(`${el.tagName.toLowerCase()} "${(el.textContent || "").trim().slice(0, 40)}" text overflows its box by ${el.scrollWidth - el.clientWidth}px`);
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 12);
      if (own && r.width < 110 && r.height > 60) out.squeezed.push(`${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 40)}" w=${Math.round(r.width)}`);
    }
    out.spill = [...new Set(out.spill)].slice(0, 8);
    out.squeezed = [...new Set(out.squeezed)].slice(0, 8);
    return out;
  });
}

(async () => {
  const browser = await chromium.launch();
  for (const width of [360, 390, 412]) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: width === 360 && SHOT ? 2 : 1, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/sign-in`);
    await page.locator('input[name="password"]').fill(PW);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL((u) => u.pathname === "/", { timeout: 15000 });
    await page.evaluate(([d, a, r]) => {
      localStorage.setItem("nexai-rr:demo-campaigns:v1", JSON.stringify([d]));
      localStorage.setItem("nexai-rr:demo-nrr01-analysis:v1", JSON.stringify(a));
      localStorage.setItem("nexai-rr:demo-replies:v1", JSON.stringify([r]));
    }, [draft, analysis, reply]);
    const pages = [
      ["overview", "/"], ["clients", "/clients"], ["client-detail", "/clients/demo-client-abc-plumbing"],
      ["customer-databases", "/customer-databases"], ["campaign-studio", "/campaign-studio?draft=demo-draft-mobile"],
      ["replies-leads", "/replies-leads"], ["revenue", "/revenue-commissions"], ["settings", "/settings"],
    ];
    for (const [name, path] of pages) {
      await page.goto(BASE + path);
      await page.waitForLoadState("networkidle");
      if (name === "campaign-studio") {
        const create = page.getByRole("button", { name: "Create Brevo Draft" });
        if (await create.isEnabled().catch(() => false)) {
          await create.click();
          await page.getByTestId("draft-confirm").waitFor();
        }
      }
      const m = await measure(page);
      check(`${width}px ${name}: no horizontal scroll`, m.scroll <= 1, m.scroll);
      check(`${width}px ${name}: nothing spills past the screen`, m.spill.length === 0, m.spill);
      check(`${width}px ${name}: no squeezed text columns`, m.squeezed.length === 0, m.squeezed);
      if (SHOT && width === 360) await page.screenshot({ path: `${SHOT}/mobile-${name}.png`, fullPage: true });
    }
    await ctx.close();
  }
  await browser.close();
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
})();
