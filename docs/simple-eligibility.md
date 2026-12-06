# Simple marketing eligibility

**Status (6 Dec 2026):**
- The database update `20261209120000_nrr_simple_eligibility` has been applied to the live project.
- A backup snapshot was taken first: `nrr_backup_20261206` (contacts, history, evidence batches, suppressions).
- The app is on Vercel Preview only. Not merged or deployed to Production.

## The screen

**Customer Databases → Marketing eligibility** (the address `/customer-databases/review` is unchanged).

**For each customer:**
- name and email;
- previous service;
- status, with a one-line reason;
- the last change, with date and who made it;
- the latest note.

**Statuses** (with counts and filters):
- Eligible for marketing;
- Not eligible;
- Needs review;
- Suppressed / Unsubscribed.

**Selecting customers:** tick one, all on the page, or **Select all** matching the current filter.

**Actions:**
- Mark eligible;
- Mark not eligible;
- Needs review;
- Suppress / unsubscribed;
- Add note.

**The one modal:**
- **Reason** (marking eligible only):
  - Controlled test inbox I own (test only);
  - Documented consent;
  - Existing customer — soft opt-in;
  - Corporate business contact.
- **Reason** (suppress only): Unsubscribed, Asked not to be contacted, or Other.
- **Optional note.**
- **Save changes.** Your name and the date are recorded automatically.

**Contact page:** the old evidence form is replaced by a compact **Marketing status** card with the same modal.

## Rules kept

- **Owner/admin only.** The app checks this, and so does the database, both in the function and in the contact guard.
- **Nobody is made eligible automatically.** Imports still start unverified, and the update changed no existing row.
- **Protections are never overridden.** An active suppression, unsubscribe, complaint, hard bounce, opt-out or stop on follow-ups is never overridden by "Mark eligible". Those customers are skipped and counted.
- **Suppressing an eligible customer also marks them Not eligible.**
- **Re-enabling a suppressed customer is a separate, explicit process.** An admin lifts the suppression on the customer's page, giving a written reason (supporting evidence) of at least 10 characters. Then someone marks them eligible again.
- **Test inboxes:** "Controlled test inbox" is **test only**.
  - Those customers are flagged everywhere.
  - A campaign audience that mixes test inboxes with real customers can't be synced or exported.
  - A test-only audience's Brevo list is named `NRR TEST | …`.
- **History:**
  - every change appears in the customer's history (from → to, reason, who and when);
  - notes are dated and attributed;
  - each bulk change has an audit entry with its counts.
- **Earlier evidence is kept:** consent dates, sources, and the 6 Dec 2026 evidence batch are unchanged. The batch is shown as "Earlier evidence reviews".

## Integration

Every count is calculated live from the same rules, so a change shows straight away on:
- Customer Databases;
- saved segments;
- Campaign Studio audience counts;
- the NRR 05 recipient list.

Someone marked Not eligible, Needs review or Suppressed is left out of the next NRR 05 sync, which replaces the campaign's Brevo list, so they are removed from it. Nothing is sent or scheduled.

## Existing data (Nexai Digital)

- The 15 Gmail contacts stay **Consent evidence recorded**, shown as **Needs review – earlier evidence recorded**, with their 6 Dec 2026 evidence intact.
- They are **not** eligible until you mark them, for example as "Controlled test inbox I own" for the Preview-to-Brevo test.

## Tests

- **SQL (`scripts/db/nrr-simple-eligibility-test.sql`, 29 checks):**
  - existing data kept;
  - operator and anon refused;
  - lists and counts;
  - one customer, all 15, an idempotent repeat;
  - segment and audience counts, with the test-inbox flag;
  - reversing a change;
  - notes;
  - suppression never overridden, and lifting a suppression doesn't make anyone eligible;
  - another client untouched;
  - bad input refused;
  - the old evidence path still enforced;
  - audit entries.
- **App:**
  - action tests (owner-only, one call for 15, select-all, validation, error mapping);
  - UI tests (rows, select all, the reason requirement, the test-only warning, reversing, notes, read-only for others, the contact card);
  - NRR 05 tests: a mixed audience is refused; a test-only list is named `NRR TEST`; a re-sync drops a newly ineligible person.
- **Live rehearsal on the 15 contacts (rolled back; nothing kept):**
  - 1 marked eligible, then all 15 as test inboxes. The segments showed 7/4/4/2/2 eligible and the three campaign audiences 7/4/4, all flagged as test inboxes.
  - 3 reversed; 1 suppressed, then "mark all eligible" skipped it.
  - History entries and notes were recorded with the owner's name.
