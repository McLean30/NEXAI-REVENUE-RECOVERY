import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { reviewFlags, MAX_WORDS, type CopyFields } from "@/lib/campaigns/review-checks";
import { BREVO_FIRSTNAME_TOKEN, previewPersonalisation } from "@/lib/campaigns/personalisation";
import { EmailText } from "@/components/campaigns/email-text";
import { RECOMMENDED_BRAND_TONE, BRAND_TONE_MAX } from "@/lib/campaigns/writing-style";
import { containsContactDetails } from "@/lib/integrations/contact-details";

/*
 * Phase 1 content checks: they only flag things for a person to review. They
 * never change text, approve a campaign or touch marketing eligibility.
 */

const T = BREVO_FIRSTNAME_TOKEN;
const good: CopyFields = {
  subject: "Is your boiler ready for winter?",
  emailBody: `Hello ${T},\n\nIt's been a while since we last looked after your boiler, so we wanted to check in before the cold weather arrives.\n\nIf you'd like us to pop round for a service, just reply to this email and we'll find a time that suits you.\n\nKind regards,\nNexai Digital`,
  followUpEmail: `Hello ${T},\n\nJust a quick follow-up in case our last email got buried. Reply any time if you'd like a service.\n\nNexai Digital`,
  callToAction: "Reply to this email to arrange a time",
};
const ctx: { approvedOffer: string | null; ctaUrl: string | null; businessName: string } = { approvedOffer: null, ctaUrl: null, businessName: "Nexai Digital" };
const flags = (over: Partial<CopyFields>, c: Partial<typeof ctx> = {}) => reviewFlags({ ...good, ...over }, { ...ctx, ...c });
const messages = (over: Partial<CopyFields>, c: Partial<typeof ctx> = {}) => flags(over, c).map((f) => `${f.part}: ${f.message}`);

describe("review checks: clean copy", () => {
  it("raises nothing for short, plain copy using Brevo's exact first-name placeholder", () => {
    expect(flags({})).toEqual([]);
  });
});

describe("placeholders and personalisation", () => {
  it("flags unresolved single-brace placeholders like {calendar_link}", () => {
    expect(messages({ emailBody: `${good.emailBody}\n\nBook here: {calendar_link}` }).join()).toMatch(/unresolved placeholder \(\{calendar_link\}\)/);
  });
  it.each(["{{ contact.FIRSTNAME }}", '{{ contact.FIRSTNAME|default:"friend" }}', "{first_name}", "{{first_name}}", "[First Name]", "[[NRR_FIRSTNAME]]", "*|FNAME|*", "%FIRSTNAME%"])(
    "flags the unsupported first-name placeholder %s and names Brevo's exact syntax", (p) => {
      const m = messages({ emailBody: good.emailBody.replace(T, p) }).join();
      expect(m).toContain("unsupported first-name placeholder");
      expect(m).toContain(T);
    });
  it("never flags Brevo's exact placeholder, including its fallback", () => {
    expect(messages({ emailBody: `Hello ${T}, hello again ${T}.\n\nNexai Digital` }).join()).not.toMatch(/placeholder/);
  });
});

describe("offers, claims and wording", () => {
  it.each(["Get 20% off this month.", "Save £30 on your next service.", "Book now and get a free inspection.", "A special offer just for you."])(
    "flags an unapproved offer: %s", (t) => {
      expect(messages({ emailBody: `${good.emailBody}\n\n${t}` }).join()).toMatch(/no offer was approved/);
    });
  it("doesn't flag an offer the business approved", () => {
    expect(messages({ emailBody: `${good.emailBody}\n\nGet 10% off.` }, { approvedOffer: "10% off" }).join()).not.toMatch(/no offer was approved/);
  });
  it.each(["We noticed you haven't booked in a while.", "Our records show your boiler is overdue.", "On your last visit we replaced a valve."])(
    "flags unsupported claims about the customer: %s", (t) => {
      expect(messages({ emailBody: `${good.emailBody}\n\n${t}` }).join()).toMatch(/claim about the customer's own history/);
    });
  it.each(["This is not a marketing email.", "Don't worry, this isn't a sales email.", "This is just a courtesy reminder."])(
    "flags wording that presents re-engagement as non-marketing, without implying it bypasses eligibility: %s", (t) => {
      const m = messages({ emailBody: `${good.emailBody}\n\n${t}` }).join();
      expect(m).toMatch(/still direct marketing/);
      expect(m).toMatch(/eligibility and consent rules apply/);
    });
  it("doesn't mistake an ordinary boiler 'service reminder' for a non-marketing claim", () => {
    expect(messages({ subject: "Your boiler service reminder" }).join()).not.toMatch(/direct marketing/);
  });
  it("flags generic, salesy phrasing", () => {
    expect(messages({ emailBody: `Dear valued customer,\n\nDon't miss out on this exclusive chance.\n\nNexai Digital` }).join()).toMatch(/generic or salesy/);
  });
});

describe("sender and length", () => {
  it("flags an email that never says who it's from", () => {
    expect(messages({ emailBody: `Hello ${T},\n\nJust checking in.\n\nThanks` }).join()).toMatch(/Doesn't mention Nexai Digital/);
  });
  it("flags long emails and subject lines", () => {
    const long = `Hello ${T},\n\n${"word ".repeat(MAX_WORDS["Main email"] + 5)}\n\nNexai Digital`;
    const m = messages({ emailBody: long, subject: "A".repeat(70) }).join();
    expect(m).toMatch(/Long for a re-engagement email/);
    expect(m).toMatch(/Long subject line/);
  });
  it("doesn't count the Brevo placeholder as words", () => {
    const n = MAX_WORDS["Main email"] - 3;
    expect(messages({ emailBody: `Hello ${T},\n\n${"word ".repeat(n)}\n\nNexai Digital` }).join()).not.toMatch(/Long for/);
  });
});

describe("readable email display", () => {
  it("shows paragraphs and keeps the stored Brevo placeholder exactly as saved", () => {
    const text = `Hello ${T},\n\nFirst paragraph.\nSecond line.\n\nKind regards,\nNexai Digital`;
    const { container } = render(<EmailText text={text} />);
    const ps = container.querySelectorAll("p");
    expect(ps).toHaveLength(3);
    expect(ps[0].textContent).toBe(`Hello ${T},`); // the visible syntax is exactly the stored token
    expect(ps[1].querySelectorAll("br")).toHaveLength(1);
    expect(container.querySelector("code")?.textContent).toBe(T);
  });
  it("preview mode shows the human-readable version without touching the source text", () => {
    const text = `Hello ${T},\n\nThanks.`;
    const { container } = render(<EmailText mode="preview" text={previewPersonalisation(text, "Sarah")} />);
    expect(container.textContent).toBe("Hello Sarah,Thanks.");
    expect(text).toContain(T);
  });
});

describe("recommended writing brief (sent as NRR 02's brand_tone)", () => {
  it("fits the existing field and contains no contact details", () => {
    expect(RECOMMENDED_BRAND_TONE.length).toBeLessThanOrEqual(BRAND_TONE_MAX);
    expect(containsContactDetails(RECOMMENDED_BRAND_TONE)).toBe(false);
  });
  it("asks for plain UK English and forbids invented offers, histories and links", () => {
    for (const phrase of ["UK English", "Short paragraphs", "Do not invent", "booking links", "soft call to action"]) expect(RECOMMENDED_BRAND_TONE).toContain(phrase);
  });
});
