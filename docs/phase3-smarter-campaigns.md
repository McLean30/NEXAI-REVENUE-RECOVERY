# Phase 3: smarter AI campaigns (application side)

Status: built and tested locally on branch `claude/phase-3-smarter-campaigns`, on
top of Phase 2. Nothing is pushed, merged, deployed or applied to Supabase. The
Make.com scenarios and their prompts are untouched; ChatGPT is handling those
separately.

## 1. NRR 01 analysis screen (Customer Databases)

The NRR 01 output is unchanged (`recommended_segment`, `reasoning`,
`campaign_strategy`, `subject_lines`, `email_draft`, `follow_up_draft`,
`call_to_action`, `warnings`), and so is the webhook request. Only the display
changed:

| Section | Source |
| --- | --- |
| Summary: recommended segment plus the first two sentences of the AI's reasoning | AI (labelled "AI-generated") |
| Your database: total contacts, contacts eligible for marketing, size of the recommended segment | Database (labelled "From your database") |
| Why this segment / Suggested campaign strategy: the AI text split into short points, words unchanged | AI |
| Key opportunities: the largest segments by verified-eligible customers | Database (counts only, no revenue estimate) |
| Missing information and risks: nobody eligible, missing purchase dates, no approved offer, segment not matched, plus the AI's own warnings | Each item labelled by source |
| Next step: upload a database, review eligibility, or create a campaign draft | Worked out from the database figures |
| Detailed reasoning and first draft ideas | Expandable, full AI text |

**Segment counts are never invented.** A count appears only when the AI's
segment text matches exactly one database segment, by name or by category plus
recency. If several could fit, all of them are listed with their real counts. If
none fits, the screen says "Not matched" and shows no number.

New analyses now also store the aggregate segment figures they were based on,
in the existing `input_summary` JSON column (counts only, the same figures sent
to NRR 01). Older analyses show today's figures, labelled as such. If a saved
analysis can't be read, the screen says so and leaves the record untouched.

## 2. Campaign Studio

- **Progress tracker:** AI analysis → Campaign draft → Review & edit → Save →
  Human approval → Brevo draft. Status badges: Generated / Edited / Updated,
  Awaiting review, Unsaved changes, Prepared as unsent Brevo draft, and Brevo
  draft out of date.
  - These are worked out from the states the app already had. No campaign
    status was added: the database still allows only `draft` or `archived`.
  - **Human approval** always shows as not recorded in this app, because the
    app has no approval state. NRR 03 keeps refusing to progress until
    eligibility and final approval are completed.
- **Subject lines:**
  - The three suggestions are shown as cards side by side, each with its length
    and its own checks.
  - Pick one, then edit the wording; a character counter is shown, and a note
    appears when the wording is your own.
  - The AI's original suggestions are kept.
- **Editing:**
  - Edit the campaign name, subject, main email, follow-up and call to action,
    then save or cancel. The existing Edit / Save / Cancel flow is kept, so
    preparation and Brevo draft creation stay locked while you edit.
  - Word counts are shown, and the page warns before leaving with unsaved
    changes.
  - New AI runs always create a separate draft (NRR 02 inserts a new row), so
    they never replace saved edits. The overview says so.
- **Phone preview:**
  - The main email and the follow-up are shown in phone-width frames with the
    sender, subject and call to action.
  - Preview names are "Sarah" or no first name (Brevo's "there" fallback); no
    customer name is ever used.
  - A "Brevo-ready text" panel shows exactly what is saved.
  - Unresolved placeholders are flagged in red.
- **Checks:** grouped as "Must fix", "Check this" and "Style suggestions", with
  concrete suggestions. They're described in the next section.

## 3. Content checks

New or expanded checks:

- Claims that the customer gave marketing permission ("you agreed / signed up /
  opted in / gave us permission") → **must fix**.
- Loyalty or tenure claims ("as one of our loyal customers") → **check this**.
- First-name placeholder in the subject or call to action → **must fix**.
- No call to action → **check this**.
- Repeated four-word phrases → **style**.
- A follow-up that reuses at least 35% of the main email's wording → **style**.
- Follow-up without the business name → **style**.

Severity levels for the existing checks:

- **Must fix:** placeholders, unapproved offers or prices, invented links,
  non-marketing claims, internal notes, empty subject or body.
- **Check this:** guarantees, testimonials, claims about the customer's history,
  phone numbers, a missing business name.
- **Style:** generic wording, length, long subjects.

**Style suggestions never block anything** and don't count as issues to resolve.
The checks never change saved text or approve anything.

## 4. Personalisation

The conversion is unchanged: NRR 02 writes `[[NRR_FIRSTNAME]]`, and the server
replaces it with `{{ contact.FIRSTNAME|default:"there" }}`. A response with a
missing marker or any other placeholder is rejected.

Regression tests cover:

- the conversion;
- the token surviving edit, save and reopen (demo and live);
- the readable preview, including the "there" fallback;
- the exact Brevo-ready text;
- the AI marker typed by a person being flagged rather than silently converted;
- unresolved placeholders being flagged.

## 5. Database migration (prepared, not applied)

`supabase/migrations/20261204120000_nrr_campaign_edit_tracking.sql`

- **What it adds:**
  - one nullable column, `nrr_campaigns.content_edited_at`;
  - a trigger that sets it when the name, subject, bodies or call to action
    change. The browser can't set or clear it.
- **Why:** `updated_at` also changes when NRR 03 stores a preparation result or
  a Brevo draft ID, so it can't tell a person's edit apart.
- **Impact:** additive only; existing rows get NULL, and no status, policy or
  eligibility changes.
- **Independence:** it doesn't depend on Phase 2. Tested on a database without
  Phase 2, and with it.
- **Works before it's applied:** the column is read through `select *`. Without
  it, Campaign Studio shows "Updated" (only when `updated_at` is clearly later
  than `created_at`) rather than claiming a person edited the draft.
- **Rollback:**
  `supabase/rollbacks/20261204120000_nrr_campaign_edit_tracking.rollback.sql`.
  Tested: the schema after rollback is identical to before.
- **Test:** `scripts/db/nrr-phase3-test.sql`, 16 checks. Preparation and Brevo
  records don't count as edits, every content field does, the client can't
  forge the value, viewers can't edit, no approved state exists, and the
  placeholder is stored exactly.

## 6. Make.com boundary

- No scenario, prompt, webhook URL or request field was changed. The NRR 01 and
  NRR 02 request bodies are asserted unchanged in tests.
- The app accepts the current response shapes, plus the alternative field names
  already supported for NRR 02.
- Malformed or incomplete responses are rejected with a clear message, and
  nothing already saved is discarded.
- Automated tests use fictional fixtures and mocked responses only.

**Optional contract additions for review (not implemented):**

1. **NRR 01:** add `executive_summary` (one or two sentences), `key_opportunities`
   (a list) and `missing_information` (a list).
   - Today the app derives a summary from `reasoning` and builds opportunities
     from database figures. Dedicated fields would read better.
   - The app would treat them as optional, so older responses keep working.
2. **NRR 01:** add `recommended_segment_key`, set to one of the `segment_name`
   values the app sends. This would let the app match counts exactly instead of
   by text. The prompt would need to say "choose exactly one of the segment
   names provided".
3. **NRR 02:** add an optional `follow_up_subject`. Today the follow-up preview
   shows "Re: <subject>" for illustration only.

Each would need a matching, optional parser change in the app, made only after
you approve it.

## 7. Future: AI-assisted column mapping (approved in principle, not built)

The proposed hybrid design:

1. The existing pattern-matching rules map every column first. Most columns
   never need AI.
2. For columns that remain ambiguous or low-confidence, the browser sends only:
   - the column heading;
   - a profile of its values: what kinds of values it holds ("email-shaped",
     "UK mobile", "date, day-first", "short text"), how full it is, how many
     distinct values it has, typical length;
   - never the values themselves.
3. That goes through the existing Make.com/OpenAI route, as a new scenario that
   needs your approval. The answer only pre-fills the mapping screen with
   "Suggested by AI", and the owner confirms it.
4. No customer value ever leaves the browser, and the deterministic rules still
   decide anything they're confident about.

## 8. Known limitations

- "Edited" needs the Phase 3 column. Until it's applied, live drafts show
  "Generated" or "Updated".
- Segment matching is text-based (see contract item 2). When unsure, it shows no
  number.
- The repetition and follow-up checks are simple word-overlap heuristics. They
  are style tips only, so a miss or a false alarm doesn't block anything.
- Approval to send is not recorded in this app (by design). The progress tracker
  says so rather than inventing a state.
