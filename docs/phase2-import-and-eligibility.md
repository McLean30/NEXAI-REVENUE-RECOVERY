# Phase 2: customer database importer and bulk eligibility review

Status: built and tested locally on branch `claude/phase-2-importer-eligibility`.
The database migration is **not applied** to Supabase. Nothing has been pushed,
merged or deployed.

## 1. Importer workflow

`/customer-databases/import`. Nothing is written to the contact list until the
final confirmation.

| Step | What happens |
| --- | --- |
| Upload | Choose the client, then a `.csv` or `.xlsx` file (5 MB maximum). The file is read in the browser. `.xls` and other types are refused with an explanation. |
| Analyse | For a workbook: choose the sheet (row counts shown, hidden sheets marked). Choose the heading row; title rows above it are skipped automatically. Counts of rows, columns, blank rows and formula cells. Two sample rows are shown as cards. |
| Map | Each column gets a suggested field, a confidence (high, medium or low), the detected content type, how full it is, examples, "why this suggestion?" notes and alternatives. Ambiguous or low-confidence columns are highlighted. A preview shows how the first rows will be stored. |
| Validate | If dates such as `03/04/2025` appear, or the file mixes day-first and month-first dates, the owner must choose the date order before the check can run. Then every row is checked and existing records **of the selected client only** are matched (email, or phone/reference for phone-only rows). |
| Review | Health report with actual counts. Choices: leave existing customers unchanged or fill blanks only; include rows needing review; leave out possible duplicates. The owner must acknowledge that no contact becomes eligible. |
| Confirm | Summary, plus before-and-after cards (original values, then what will be stored). |
| Results | Rows go to a holding table in batches of 500, then one database transaction saves them all. If anything fails or the owner stops, nothing is saved and the held rows are deleted. |

### What is detected

- Duplicate emails (repeats with conflicting details are flagged separately).
- Phone-only repeats.
- One customer reference used by different emails.
- Suspected duplicates: same name with the same phone or reference but a different email. These are never merged.
- Missing names, emails or phones.
- Invalid emails, which are left blank; the row is kept if it has a phone.
- Unrecognised phones; UK numbers are normalised to `+44…`.
- Invalid, impossible or future dates, which are left blank.
- Formula text such as `=…`, which is left blank.
- Empty rows.
- Unexpected columns, which can be kept as additional information or excluded.
- Columns that look sensitive (passwords, card numbers and similar) are excluded by default.

### Provenance stored with each import

- File name, size and SHA-256.
- Format, and the sheet for a workbook.
- Date order chosen.
- Column mapping, with each suggestion's confidence or "chosen by you".
- The health report (counts only).
- Options chosen and issue codes by row number.
- On each new contact: the source row it came from.

No customer values are stored in the provenance.

## 2. Mapping approach and AI status

The mapping is **deterministic pattern matching**, not AI. It scores each heading against a list of aliases, and profiles the values underneath: email shape, UK phone shape, dates, money, yes/no answers, name shape, codes. The two signals are combined into a confidence level. The screen says plainly that suggestions come from pattern-matching rules and that nothing leaves the browser.

No secure AI inference service is available inside the app today. NRR 01 and NRR 02 use OpenAI through Make.com, but only for aggregated analysis and campaign copy. Sending raw customer rows there would be a new disclosure of personal data to a third party, so it was not done.

**Proposal (needs your approval; not built):** an optional "suggest mappings with AI" button that sends **only column headings and up to three de-identified examples per column**, with emails, phones and names masked. It would go through the existing Make.com/OpenAI route, and the response would only pre-fill the same mapping screen for the owner to check. The cost is per call on the existing OpenAI key. This needs a data-processing check before use.

## 3. Bulk eligibility review rules

`/customer-databases/review`. This records the owner's review of evidence. It is not legal advice or a certification.

The ICO website could not be reached from the build environment (DNS blocked), so these rules follow the ICO's published PECR and UK GDPR direct-marketing guidance as already understood. **Please check them against current ICO guidance before relying on them.** In particular, check any changes made under the Data (Use and Access) Act 2025.

- **Routes:**
  - **Consent:** a specific, informed, unticked opt-in. The records must show who agreed, when, how and to what wording.
  - **Soft opt-in:** details were collected during a sale, or negotiations for a sale. Marketing covers only the business's own similar products or services. People could refuse at collection and in every message. Nobody has refused.
  - **Corporate subscriber:** a company, LLP, Scottish partnership or public body. PECR's email consent rule doesn't apply to these, but sole traders and other partnerships count as individuals. UK GDPR still applies to named people, so a lawful basis must be recorded, and a legitimate interests assessment confirmed when relying on legitimate interests. Every message must identify the sender and offer an opt-out.
- **Conservative defaults:**
  - Subscriber type defaults to "not known (treated as an individual)".
  - The corporate route needs the type set to corporate explicitly.
  - Recording evidence never makes anyone marketable. Only "verify as eligible" does, and only the owner can apply it.
  - A spreadsheet, a purchase history or the owner's assertion is not treated as evidence on its own; a source or reference must be recorded.
- **Never changed by a positive action:**
  - suppressed contacts (suppression always wins);
  - opted-out contacts;
  - contacts marked ineligible;
  - contacts without an email;
  - already-verified contacts, when only recording evidence;
  - individuals, on the corporate route.
- **Held back for individual review (flagged):**
  - soft opt-in with no purchase recorded;
  - corporate route with a personal webmail address;
  - verifying consent without a consent date;
  - consent already recorded on a different basis.
- **Safeguards:**
  - The preview evaluates every selected contact with the same database rules.
  - The owner ticks every route condition and confirms they reviewed the evidence.
  - The owner then types the exact number of contacts that will change.
  - The database re-checks everything. If the number differs, for example because a contact was suppressed in the meantime, nothing is changed.
  - Each review is stored as an insert-only record with the evidence, confirmations, selection description, counts and held-back reasons. It is also written to the audit log, and each contact's history records "Bulk review" with the evidence before and after.
- **Selection:** one or several contacts, a page, or every contact matching the filters (up to 5,000), with individual exclusions.

## 4. Database migration

File: `supabase/migrations/20261203120000_nrr_import_eligibility_review.sql`.

- **Impact:** additive and widening only.
  - `nrr_contacts.email` becomes nullable, with a new rule that every contact has an email or a phone.
  - New nullable or defaulted columns are added.
  - Two tables are new (`nrr_contact_import_rows`, `nrr_eligibility_batches`), plus the enum value `corporate_subscriber`.
  - New functions are added, and four trigger functions are replaced with supersets of their old behaviour.
  - No existing row is rewritten. Tested locally with 200 pre-existing contacts: zero changed. They keep eligibility `unknown`, subscriber type `unknown` and lawful basis `not_recorded`.
- **Compatibility:**
  - The existing CSV import path (`nrr_import_contacts_batch`) still works.
  - Campaign audiences still require `verified_eligible`, which the database refuses for contacts without an email. Phone-only contacts can therefore never reach NRR 03/04 or Brevo.
  - Imports never send anything to Brevo or Make.com.
  - NRR 01's analysis payload is aggregated and unaffected.
- **RLS:**
  - Staged rows are readable and writable only by staff who can manage that client.
  - Batches are readable by staff who can view the client, and can only be inserted through the apply function by an owner or admin.
  - New functions are revoked from `anon`. All tenant checks go through the existing `nrr_private` helpers.
- **Limits:**
  - Supabase's `authenticated` role has an 8 s statement timeout, which a function setting can't raise.
  - Measured locally: 5,000 rows staged in 1.9 s (in the app this is ten requests of 500). The 5,000-row commit took 3.6 s. Previewing 5,200 contacts took 0.4 s and applying the review took 3.7 s.
  - Imports are therefore capped at 5,000 customers and a bulk review at 5,000 contacts.
  - A timeout cancels the whole transaction, so nothing is saved.
- **Apply steps (when approved):**
  1. Back up the project, or confirm Point-in-Time Recovery covers it.
  2. Run the migration file in the Supabase SQL Editor (or `supabase db push`).
  3. Run `scripts/db/nrr-phase2-test.sql` against a **local** copy only. Never run it against production; it creates test users.
  4. Deploy the app.
  5. In the app, import one of the `samples/phase2` files into a test client only if you approve creating test contacts.
- **Rollback:** `supabase/rollbacks/20261203120000_nrr_import_eligibility_review.rollback.sql`.
  - It refuses to run once any Phase 2 data exists.
  - Tested: all migrations followed by the rollback give the same schema as before Phase 2, except the enum value, which PostgreSQL can't remove. Existing contacts are kept.

## 5. Security and privacy

- **Files:**
  - Size cap of 5 MB.
  - XLSX archive limits: at most 2,000 entries, 60 MB per entry and 120 MB in total (against zip bombs).
  - Sheet limits: 50 sheets, 20,000 rows and 200 columns.
  - XML with a DOCTYPE is refused (against entity expansion).
  - Formulas are never evaluated; the saved value is used, and formula-looking text is blanked.
  - No new dependency: the XLSX reader uses the browser's built-in `DecompressionStream` and `DOMParser`.
- **CSV parsing:** done on the main thread. A background worker that fails to start never reports back, which could leave the page stuck, and 5,000 rows parse in about 0.1 s.
- **Server validation:** every row is validated again on the server with strict schemas. The database validates once more through checks and triggers. Values are always bound parameters.
- **Logging:** no customer values are logged. Health reports, issue lists and batch records hold counts, row numbers and codes only.
- **Privacy:** the original file is never stored or sent anywhere.

## 6. Synthetic test data

`samples/phase2/`, generated by `scripts/generate-phase2-samples.mjs`. All data is fictional: `.example` domains and Ofcom drama numbers.

- **01:** a clean list of 100.
- **02:** a messy 1,000-row workbook: title rows, a "Read me" sheet, 200 formula cells, mixed phone formats.
- **03:** 5,000 contacts.
- **04:** missing and inconsistent values.
- **05:** repeated and conflicting rows.
- **06 and 06b:** ambiguous and conflicting date formats.
- **07:** custom fields, including a Password column that is excluded by default.
- **08:** mixed eligibility evidence.
