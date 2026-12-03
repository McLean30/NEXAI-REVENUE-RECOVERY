# Manual test checklist (Android phone)

Use this on the deployed app in Chrome on Android, signed in as the owner.

**Before you start:**
- Use only the fictional **Nexai Digital** test client and its fictional customers.
- Use fictional names and addresses, for example `@example.test`.
- **Never** use a real customer email, send an email, or change a real customer's marketing permission.

**How to record a result:**
- **Pass** = matches "Expected". **Fail** = anything else. Note what you saw and take a screenshot.
- Each test lists how to **clean up**. In this app "clean up" means *archive* or *leave labelled as test*. Never delete test records: the audit trail must stay complete.

**Order.** Tests 1–4 are safe on Production right after the Phase 2–5 migrations. Run 9 (Brevo draft) only with Make.com in test mode and the owner present.

Result key: ☐ Pass ☐ Fail. Write notes next to a failure.

---

## 1. Sign-in and dashboard

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 1.1 | Open the app URL in Chrome while signed out | The sign-in page shows. No data is visible. | ☐ Pass ☐ Fail | — |
| 1.2 | Enter a wrong password 3 times | A generic error each time. It never says whether the email exists. | ☐ Pass ☐ Fail | Wait 15 min if throttled |
| 1.3 | Sign in with the correct password | The Overview loads, with no layout overflow at phone width. | ☐ Pass ☐ Fail | — |
| 1.4 | Open `/api/nrr01/analyse` in a private tab | `401` JSON. No data. | ☐ Pass ☐ Fail | Close the tab |
| 1.5 | On Overview, check the recovery report card | Figures match the Revenue page. No error banner. | ☐ Pass ☐ Fail | — |

## 2. Client management

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 2.1 | Clients → open **Nexai Digital** | Details load. The commission rate is shown. | ☐ Pass ☐ Fail | — |
| 2.2 | Edit → change the contact name to "Test Contact (P5)" → Save | Saved message. The change persists after a refresh. | ☐ Pass ☐ Fail | Change it back |
| 2.3 | Edit → enter commission `150` → Save | Validation error. Nothing saved. | ☐ Pass ☐ Fail | — |
| 2.4 | Clients → New → "P5 Archive Test Ltd" (fictional) → Save, then Archive it | Created, then shown as Archived. It can't receive imports. | ☐ Pass ☐ Fail | Leave archived |

## 3. Customer import

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 3.1 | Customer Databases → Import → choose Nexai Digital → pick a small fictional CSV (5 rows, `@example.test`) | A preview with column mapping. Nothing is saved yet. | ☐ Pass ☐ Fail | — |
| 3.2 | Include one cell starting with `=SUM(` | Flagged "Looks like a spreadsheet formula (left blank)" | ☐ Pass ☐ Fail | — |
| 3.3 | Include one row marked unsubscribed | It shows as a suppression in the summary | ☐ Pass ☐ Fail | — |
| 3.4 | Confirm the import | Created count matches. The import page shows provenance. | ☐ Pass ☐ Fail | Keep (fictional) |
| 3.5 | Import the same file again | The app warns that it was imported before. Existing customers are not duplicated. | ☐ Pass ☐ Fail | Cancel |
| 3.6 | Try a file over the size limit, or a `.txt` | A clear refusal before upload | ☐ Pass ☐ Fail | — |

## 4. Database health

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 4.1 | Customer Databases → Nexai Digital | Totals add up: eligible + unverified + ineligible = total | ☐ Pass ☐ Fail | — |
| 4.2 | Open a customer | Evidence fields and history entries for the import are visible | ☐ Pass ☐ Fail | — |
| 4.3 | Segments page | Segment counts load with no errors | ☐ Pass ☐ Fail | — |

## 5. Bulk eligibility (fictional evidence only)

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 5.1 | Review → select the fictional imported customers → "Mark pending review" → Preview | The preview lists counts, and suppressed customers are excluded | ☐ Pass ☐ Fail | — |
| 5.2 | Apply with the confirmations ticked | Applied count = previewed count. A history entry appears on each customer. | ☐ Pass ☐ Fail | Leave pending |
| 5.3 | Try to verify the **suppressed** fictional customer as eligible (customer page) | Refused: "A suppressed contact cannot be verified as eligible" | ☐ Pass ☐ Fail | — |
| 5.4 | Verify one fictional customer with consent date and source "Fictional test form P5" | Becomes verified eligible. The evidence is recorded. | ☐ Pass ☐ Fail | Set it back to pending review |

## 6. NRR 01: analysis

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 6.1 | Nexai Digital → Analyse database | Within 60 s, an analysis appears. Database facts are shown apart from the AI text. | ☐ Pass ☐ Fail | — |
| 6.2 | Turn on aeroplane mode, then analyse | Friendly "couldn't reach" error. No partial save. | ☐ Pass ☐ Fail | Aeroplane mode off |

## 7. NRR 02: create and edit a campaign

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 7.1 | From the analysis → Create campaign | The campaign opens in Campaign Studio with the `[[NRR_FIRSTNAME]]` marker | ☐ Pass ☐ Fail | Name it "P5 test" |
| 7.2 | Edit the subject → Save → refresh | The edit persists. "Edited" time shown. | ☐ Pass ☐ Fail | — |

## 8. Content warnings

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 8.1 | Add "Call 07700 900123" to the body | A warning about contact details. Draft creation blocked. | ☐ Pass ☐ Fail | Remove the text |
| 8.2 | Remove the first-name marker | Personalisation warning | ☐ Pass ☐ Fail | Restore the marker |
| 8.3 | Phone preview | Readable at phone width. No horizontal scroll. | ☐ Pass ☐ Fail | — |

## 9. NRR 03: draft only (owner present; Make in test mode)

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 9.1 | Prepare for Brevo | A summary with truthful eligible counts. "Test mode" label shown. | ☐ Pass ☐ Fail | — |
| 9.2 | Create Unsent Brevo Draft → tick the confirmation | "Draft created", with the Brevo ID. The button is then locked. | ☐ Pass ☐ Fail | — |
| 9.3 | In Brevo (desktop is fine) open that draft | Status **Draft**, **no recipients**, not scheduled. Sender and Reply-To `info@nexai-digital.com`. The first name shows as the Brevo placeholder. An unsubscribe link is present. | ☐ Pass ☐ Fail | Leave as draft. **Don't touch draft ID 2.** |
| 9.4 | Try Create again without the tick | Refused | ☐ Pass ☐ Fail | — |

## 10. Manual NRR 04

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 10.1 | Replies & Leads → Analyse a reply → paste the fictional text "Yes please, can you book me in next week? (P5 test)" | Category "interested", summary and suggested action | ☐ Pass ☐ Fail | — |
| 10.2 | Paste the same text again | A duplicate warning with "Open existing record" | ☐ Pass ☐ Fail | Open existing |
| 10.3 | Check the inbound panel | "Automatic reply capture: not activated" | ☐ Pass ☐ Fail | — |

## 11. Leads and notes

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 11.1 | Open the reply → link it to a fictional customer | Linked. A history entry is added on the customer. Their eligibility is unchanged. | ☐ Pass ☐ Fail | — |
| 11.2 | Add a note and a lead action (call) | Shown in the timeline with the correct local time | ☐ Pass ☐ Fail | — |
| 11.3 | Void the lead action | Shown as voided, not deleted | ☐ Pass ☐ Fail | — |
| 11.4 | Mark the reply as Archived | Leaves the active list. It can be found under Archived. | ☐ Pass ☐ Fail | Leave archived |

## 12. Attribution

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 12.1 | Link the reply to the P5 campaign | The campaign name appears on the reply | ☐ Pass ☐ Fail | — |
| 12.2 | Try to link it to a campaign of another client (if one exists) | Not offered, or refused | ☐ Pass ☐ Fail | — |

## 13. Revenue and commission

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 13.1 | From the reply → Record sale £100.10 (fictional, "P5 test") | Commission = rate × amount, shown in £ with pence | ☐ Pass ☐ Fail | — |
| 13.2 | Change the status to Verified | Verified date set. The report totals update. | ☐ Pass ☐ Fail | — |
| 13.3 | Archive the sale | It leaves the totals. It is still visible under archived. | ☐ Pass ☐ Fail | Leave archived |

## 14. Settings

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 14.1 | Settings → configuration status | Shows configured or missing only. **No values** are shown. Make webhook API key: configured (after F1 is done). | ☐ Pass ☐ Fail | — |
| 14.2 | Notification preferences → switch one off → refresh | It persists | ☐ Pass ☐ Fail | Switch it back on |

## 15. Android PWA and push

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 15.1 | Chrome menu → Install app | The app installs with the Nexai icon and opens full-screen | ☐ Pass ☐ Fail | — |
| 15.2 | Settings → Enable notifications on this device → Allow | The device is listed | ☐ Pass ☐ Fail | — |
| 15.3 | Send test notification | It arrives within about 10 s with a monochrome status-bar badge. Tapping it opens the app. | ☐ Pass ☐ Fail | — |
| 15.4 | Send 6 tests quickly | The 6th is refused (limit of 5 per 10 minutes) | ☐ Pass ☐ Fail | — |
| 15.5 | Aeroplane mode → open the app | The offline page shows. No stale customer data. | ☐ Pass ☐ Fail | Aeroplane mode off |

## 16. Persistence after refresh

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 16.1 | Pull to refresh on each page touched above | Every change from sections 2–14 is still there | ☐ Pass ☐ Fail | — |
| 16.2 | Close the app completely and reopen it | Still signed in (within 7 days of activity) | ☐ Pass ☐ Fail | — |

## 17. Final security checks

| # | Action | Expected | Result | Clean-up |
|---|---|---|---|---|
| 17.1 | Sign out → press Back | No data. Redirected to sign-in. | ☐ Pass ☐ Fail | — |
| 17.2 | Private tab → `/customer-databases` | Redirected to sign-in | ☐ Pass ☐ Fail | — |
| 17.3 | Private tab → POST is not possible from a browser, so instead open `/api/inbound/reply` | `401` or `404`. Capture is not active. | ☐ Pass ☐ Fail | — |
| 17.4 | Supabase → Advisors → Security (after the Phase 5 migration) | Only `nrr_login_throttle` is listed as anon-executable. Leaked-password protection is still listed (it needs a paid plan). | ☐ Pass ☐ Fail | — |
| 17.5 | Brevo → Campaigns | No campaign sent or scheduled by these tests. Draft ID 2 is unchanged. | ☐ Pass ☐ Fail | — |
