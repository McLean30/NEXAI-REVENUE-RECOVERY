# Customer Intelligence (Stage 4, Build 2)

Customer Intelligence works out what is in each client's customer database, who is due, dormant or ready for something new, and what that could be worth. It turns this into opportunities that people review, and lets them build draft campaigns from them. It builds on Build 1 (Revenue Intelligence) and uses the same customers, campaigns, SMS, quotations, diary, jobs, payments, commission, reports and Atlas.

**Nothing in Build 2 sends a message, schedules a send, changes consent or suppressions, or moves money.** Approving an opportunity gives no authority to send. Drafts still go through Campaign Studio's normal approval, and eligibility is checked again at the existing send boundary.

Related documents:
- [opportunity-scanner.md](opportunity-scanner.md): the scanner, scoring and outcomes.
- [database-opportunity-audit.md](database-opportunity-audit.md): the audit, health score, calculator, report and prospect audits.
- [stage4-build2-progress.md](stage4-build2-progress.md): progress and verification record.

## Status

| Capability | Status |
| --- | --- |
| Workspace, overview, drill-downs | Implemented |
| Database audit, health score, improvements | Implemented |
| Revenue potential calculator (3 scenarios, save, report) | Implemented (illustrative only) |
| Branded audit report (Build 1 approval and PDF) | Implemented |
| Prospect audits (CSV or totals, expiry, deletion, conversion) | Implemented (owner/admin only) |
| Service catalogue and trade templates | Implemented |
| Predictive reactivation | Implemented |
| Cross-selling rules and suggestions | Implemented |
| Opportunity scanner, full and incremental, manual | Implemented |
| Daily 08:00 Europe/London scan and hourly prospect cleanup | Implemented through the scheduled-jobs registry, **disabled**: no pg_cron job is created (see opportunity-scanner.md) |
| Opportunity Centre (table, board, actions, drafts) | Implemented |
| Contact protections, frequency limits, cooldowns | Implemented (see Enforcement below) |
| Dynamic segments (nested AND/OR) | Implemented |
| Customer profile extension | Implemented |
| Atlas advisory actions | Implemented (built-in provider; the Make NRR 10 scenarios are unchanged) |
| Make NRR 10A–10D, NRR 12 | **Future**. The contracts are below. Make is unchanged and not connected to Build 2 |

## Routes

| Route | What it shows |
| --- | --- |
| `/customer-intelligence` | Overview: customers, opportunities, kept-apart values, top opportunities, morning briefing, scanner |
| `/customer-intelligence/audit` | Database audit, calculator, audit report, prospect audits (admins) |
| `/customer-intelligence/audit/prospects/[id]` | Prospect audit: upload or totals, analysis, scenarios, PDF, `?present=1` presentation mode |
| `/customer-intelligence/reactivation` | Service due or overdue, dormancy, repeat, interest and seasonal opportunities |
| `/customer-intelligence/cross-selling` | Rules in use, and cross-selling opportunities |
| `/customer-intelligence/opportunities` | Opportunity Centre: filters, table or board, bulk actions, drafts |
| `/customer-intelligence/opportunities/[id]` | Evidence, priority breakdown, protections, history, actions |
| `/customer-intelligence/segments` | Dynamic segment builder with a live estimate, saved segments |
| `/customer-intelligence/catalogue` | Services, templates, approval, cross-selling rules, thresholds and limits |
| `/customer-databases/contacts/[id]` | Adds Customer Intelligence to the customer record |
| `/` | Home dashboard "Customer opportunities" section |
| `/api/customer-intelligence/prospects/[id]/pdf` | Prospect audit PDF (owner/admin; logged as an export) |
| `/api/revenue-intelligence/reports/[id]/pdf` | Also renders `database_audit` reports |

Every page shows a "not set up in this database yet" state when the Build 2 migrations are absent. The home section and the profile panel are hidden in that case. Demo mode shows a restricted notice.

## Permissions

| Action | Viewer | Operator (manage access) | Owner / admin |
| --- | --- | --- | --- |
| See overview, audit, opportunities, profile (for clients they can see) | ✓ | ✓ | ✓ |
| Run a scan for one client | | ✓ | ✓ |
| Scan every client | | | ✓ |
| Review, approve, snooze, dismiss, assign, create drafts | | ✓ | ✓ |
| Add or edit services, add templates | | ✓ | ✓ |
| Approve services | | | ✓ |
| Create, edit or approve cross-selling rules | | | ✓ |
| Thresholds, cooldowns, limits, weights | | ✓ | ✓ |
| Include a client in the daily scan | | | ✓ |
| Generate an audit report | | ✓ | ✓ |
| Include commission terms in a report, approve reports | | | ✓ |
| Prospect audits (all actions) | | | ✓ |

Every read goes through Row Level Security or a SECURITY DEFINER function that checks `can_view_client` or `can_manage_client` again. Opportunities can't be inserted through the API (only the scanner creates them). Changes to stage, priority or value go through functions. Guard triggers are invoker functions, so they see the caller's role.

## Enforcement of contact protections

`nrr_private.contact_protections(client, contact?)` is a single set-based definition. It is used:
- by the scanner, which attaches the reasons to each opportunity;
- at approval: blocked customers can't be approved;
- at draft creation from opportunities and from segments: it is rechecked per channel, and customers who fail are left out;
- in segment previews and estimates;
- at the SMS send boundary: the `nrr_sms_messages_protection` trigger enforces the client's frequency limits on non-simulated batches.

- at the **email send boundary** (Build 3 correction, migration `20261222120000_nrr_send_boundary`). Every marketing email goes through Brevo `sendNow` from `sendApproved`, including older campaigns and follow-up campaigns. Inside the same transaction as the send claim, `nrr_begin_campaign_send`:
  1. takes the client's contact-limit lock (`nrr_private.cap_lock`), which the SMS trigger also takes, so a concurrent email and text can't both use the last allowance;
  2. recomputes the exact final recipients (`campaign_final_recipients`): eligibility, suppression, skip campaigns, and every block-level protection above. The campaign's own reservation is excluded (`p_exclude_campaign`), so its own draft, segment and opportunities don't count as conflicts;
  3. compares the count and sha256 with the approved snapshot. Any difference returns `blocked / audience_changed`, withdraws approval and writes a `campaign_send_blocked` audit entry. The list is never silently shrunk or grown; the operator re-syncs and approves again;
  4. otherwise records a `reserved` touch per recipient in `nrr_contact_touches`. These become `sent`, `released` (failed) or `uncertain` with the send outcome. Uncertain touches keep counting against limits until Brevo is checked.

  Before the claim, the app reads the **whole Brevo list** (`listContactEmails`) and requires exactly the checked recipients to be on it (case-insensitive; blacklisted Brevo contacts are ignored because Brevo never emails them). Any extra or missing address fails with `provider_list_mismatch`, withdraws the Brevo verification and sends nothing. If the list can't be read in full, nothing is sent.

  The audience export also drops blocked customers, so a fresh sync can't include them.

**Residual provider races (documented, not closable from NRR):**
- A contact can be added to or removed from the Brevo list, or unsubscribe in Brevo, between the list check and `sendNow`. The window is the length of one request. NRR's lists are owned by NRR and named per campaign, which makes outside edits unlikely.
- Brevo sends asynchronously after accepting `sendNow`. A complaint or opt-out arriving during that processing can't recall the email. NRR records it immediately for every later send.
- If `sendNow` times out, the send is `uncertain`; its touches keep counting until Brevo's status is checked.
- Texts sent outside NRR (for example from the Textbee dashboard) aren't in the ledger and aren't counted.

| Reason | Level | Rule |
| --- | --- | --- |
| not_eligible | block | Not verified for email and not verified for SMS, or suppressed or opted out |
| unresolved_complaint | block | Complaint reply not closed |
| safety | block | A reply flagged as a possible safety emergency |
| declined_recently | block | "Not interested" in the last 180 days |
| asked_for_later | block | "Interested later" in the last 90 days |
| upcoming_appointment | block | A held or confirmed claim from today onwards |
| uncertain_send | block | A real text with an uncertain outcome in the last 30 days |
| frequency_limit | block | The client's 30 or 90 day maximum reached (email and SMS together) |
| campaign_conflict | block | Already in an unsent Customer Intelligence draft (last 30 days), or an opportunity in draft or scheduled |
| email_cooldown / sms_cooldown / recent_contact | channel | Per-client cooldowns |
| unanswered_question / possible_duplicate / followups_stopped | review | Shown to people; doesn't block |

Scores, approvals and saved segments can't override any of these.

## Financial integrity

The figures are kept separate and never added together: historical value, outstanding quotation value, capacity value (free places × estimated job value), estimated opportunity value, scenario projections, confirmed recovery and commission.
- **Estimated opportunity** comes only from the primary open opportunity per customer in reactivation, cross-sell and lead categories. It uses a catalogue price range or the customer's own average job value. It is null when there is no basis for it; no value is ever invented.
- **Confirmed recovery** uses only Build 1 recognised payments (verified, attributed, not disputed). Each paying job is credited to exactly one opportunity of that customer that was found before the job existed. This means a customer's overlapping opportunities never count the same payment twice.
- Totals come from database functions or exact counts, never from a page of rows.

## Atlas

The new advisory request types are: `database_audit`, `top_opportunities`, `service_reminders`, `high_value_dormant`, `overdue_quotes`, `spare_appointments`, `explain_opportunity`, `explain_customer`, `weekly_priorities`, `contact_conflicts` and `database_health`. Existing types also use the new facts: `cross_selling` (when Customer Intelligence exists) and `morning_briefing`.

Atlas facts carry aggregates and opportunity explanations only, never names or contact details. They are read as the operator through RLS. Suggested actions are restricted to the existing advisory kinds. Atlas can't message, launch, approve, change suppressions, make appointments, edit financial records or change permissions.

To explain one record, use `/atlas?ask=explain_opportunity&opportunity=<id>` or `/atlas?ask=explain_customer&contact=<id>`. This shows a highlighted button, which never runs automatically.

### Future Make contracts (not built, not connected)

All money values are integer pence (`GBP_minor`); unknown values are null, never 0. Each scenario receives a read-only facts snapshot through the existing tool-token mechanism (`/api/atlas/*`, disabled by `NRR_ATLAS_ENDPOINTS_ENABLED`).

- **NRR 10A Customer**: input is `customer-intelligence` boundary output, which now includes `customer_intelligence` (open counts by type, health score, conflicts, the top 8 opportunities without names, improvements). Output is the existing Atlas response schema; `opportunities[].value.kind` must be `estimated_opportunity_value`.
- **NRR 10B Leads**: input is replies and inbox counts plus the lead-category opportunities (`stalled_lead`, `unconverted_enquiry`, `later_contact`, `missed_followup`). The output may suggest `review_leads` or `call_customer` only.
- **NRR 10C Revenue**: input is the revenue boundary (Build 1 ledger) plus `confirmedRecoveredMinor` and `estimatedOpportunityMinor`, which are kept separate. It must never add estimates to revenue.
- **NRR 10D Operations**: input is the operational boundary plus spare capacity and protection conflicts.
- **NRR 12 Scanner** (future): may *trigger* `nrr_start_opportunity_scan` / `nrr_run_opportunity_scan_client` / `nrr_finish_opportunity_scan` as an operator-scoped service. The backend keeps ownership of permissions, history, eligibility and amounts. NRR 12 may not write opportunities directly or contact anyone.

## Environment variables

There are no new environment variables. `NRR_CAMPAIGN_SENDING_ENABLED` and the SMS, Atlas and Make switches stay unset. The daily scan is switched off in the database (`nrr_scan_schedule.enabled = false`, and every client's `daily_scan_enabled = false`). Running it also needs a scheduler that calls `nrr_private.run_scheduled_scans()`. No scheduler is set up.

## Steps before Production (not done)

1. Back up Production, then apply the 11 earlier pending migrations followed by `20261221120000` and `20261221130000`, in order. Rehearse first on a branch database.
2. Run `scripts/db/nrr-customer-intelligence-test.sql` against a disposable copy.
3. For each client, approve its services and rules, then run a manual scan.
4. Only then decide whether to schedule the daily scan.
