# Recommended Make.com changes: email-copy quality (Phase 1)

**Status: proposal only. Nothing in Make.com has been changed.** Apply these by hand,
in test mode, only after approval.

## Where the writing instructions live

| Part | Where | Who changes it |
| --- | --- | --- |
| The instructions that tell the AI *how to write* (tone, length, rules) | The OpenAI step inside the **NRR 01** and **NRR 02** Make.com scenarios | You, in Make.com |
| The facts the AI writes from (business details, segment, goal, strategy) | Sent by the dashboard | Already in place |
| The writing brief (`brand_tone`) | Sent by the dashboard to NRR 02 | **Done in Phase 1**: now pre-filled with a plain, conversational UK English brief that you can edit per client |
| Checking the result before anything leaves the dashboard | Campaign Studio's automatic review checks | **Done in Phase 1**: flags placeholders, invented offers, generic wording, unsupported claims, long emails |

The dashboard can only *ask* for a style through `brand_tone`. If the scenario's own
prompt asks for something else (for example "persuasive marketing copy"), the
prompt wins. That is why the most reliable fix is in the scenario prompts.

## Proposed addition to the NRR 02 prompt (AI Campaign Creator)

Add this to the system or instruction text of the OpenAI step. It does **not**
change any input or output field names, the `[[NRR_FIRSTNAME]]` marker, or the
JSON structure the dashboard reads.

```text
Write like a real person from the business, not a marketing department.
- Plain, warm, conversational UK English with British spelling.
- 80–150 words for the main email; 40–80 for the follow-up.
- Paragraphs of one to three short sentences, separated by a blank line.
- Greet with "Hello [[NRR_FIRSTNAME]]," exactly. Do not use any other placeholder.
- Use only the facts provided: the business, its services, the customer segment
  and the campaign goal. Do not invent past jobs, dates, visit histories,
  discounts, offers, prices, guarantees, deadlines, booking links or URLs.
- Never describe the email as "not marketing", a "service message" or similar.
- No jargon or pressure: avoid phrases such as "valued customer", "exclusive",
  "don't miss out", "act now", "limited time", "we'd love to", "reach out".
- One soft call to action (for example "Just reply to this email and we'll
  find a time that suits you."). No buttons or links unless provided.
- Subject lines: three options, each under 50 characters, plain and specific,
  no capitals for emphasis, no emojis, no question-mark clickbait.
- Sign off with the business name only.
- Follow the brand tone provided.
```

## Proposed addition to the NRR 01 prompt (Customer & Campaign Analyser)

NRR 01's `email_draft` is a first idea; NRR 02 writes the campaign. Keep it short
so it doesn't set a long, corporate pattern:

```text
For email_draft: 60–120 words, plain conversational UK English, short paragraphs,
no invented offers, histories, prices or links, and one soft call to action.
For subject_lines: under 50 characters each, plain and specific.
```

## How to apply safely

1. Duplicate each scenario in Make.com (keep the original unchanged) and edit the copy.
2. Keep the webhook, the input fields, the output JSON keys and `test_mode` handling exactly as they are.
3. Run one test from the dashboard (NRR 01, then NRR 02) with the fictional client.
4. Check the result in Campaign Studio: the automatic review checks should show few or no flags.
5. Only then switch the dashboard's webhook URL (a Vercel setting) or replace the original scenario. Webhook authentication is still recommended before routine use.

## NRR 03: safety-block message wording

During live testing, NRR 03's safety block returned reason text that refers to
"demo requests", although the dashboard is now live (still in test mode). The
dashboard shows that text word for word, so it isn't rewritten silently. From
Phase 1 it is labelled "NRR 03's own message (from Make.com)" under the
dashboard's own accurate summary.

Recommended (in Make.com, test mode first): change the scenario's block reason to
something like *"Blocked in test mode: human approval and verified marketing
eligibility are required before a campaign can progress."* Keep the HTTP status,
the response fields and the blocking logic exactly as they are.
