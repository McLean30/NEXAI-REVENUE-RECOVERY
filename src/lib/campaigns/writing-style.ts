/**
 * Writing brief sent in NRR 02's existing `brand_tone` field (free text, max
 * 1,000 characters). The email-writing instructions themselves live in the
 * Make.com scenario; this is the one style input the dashboard already sends,
 * so improving it needs no change to the request contract or the scenario.
 * The owner can edit it before every run.
 */
export const RECOMMENDED_BRAND_TONE =
  "Warm, plain, conversational UK English, like a short personal note from the business owner. " +
  "Short paragraphs of one to three sentences, about 80 to 150 words in total. " +
  "Simple subject lines under 50 characters, no clickbait or capitals. " +
  "Only mention what we genuinely know: the customer used the business before and the type of service. " +
  "Do not invent past jobs, dates, discounts, offers, prices, guarantees, deadlines or booking links. " +
  "No marketing jargon (such as \"valued customer\", \"exclusive\", \"don't miss out\", \"act now\"), no hard selling and no repeated phrases. " +
  "End with one soft call to action, such as replying to this email. Use British spelling and sign off with the business name.";

/** Short brief used in hints and tests. */
export const BRAND_TONE_MAX = 1000;
