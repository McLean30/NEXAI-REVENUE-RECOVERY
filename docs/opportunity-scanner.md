# Opportunity scanner

The scanner reads each client's records and keeps one row per real-world opportunity in `nrr_opportunities`. It runs natively in the database (Supabase/Postgres). It never contacts anyone and never changes money, consent or suppressions.

## Running scans

- **Manual, one client:** `nrr_run_opportunity_scan(client, kind, types)`, available from the Overview, Reactivation and Cross-Selling pages.
- **Manual, every client (owner/admin):** `nrr_start_opportunity_scan(null, …)` returns the scan id and the list of clients. The server action then calls `nrr_run_opportunity_scan_client(scan, client)` once per client, each in its own transaction, and finishes with `nrr_finish_opportunity_scan`. Clients already finished are skipped, so a failure part-way leaves the finished clients saved and the scan can be resumed.
- **Kinds:**
  - `full` covers every customer.
  - `incremental` covers only customers whose contact, jobs, replies, quotations, claims or notes changed since the last successful full scan. If there has never been a full scan, it runs a full scan and records a warning.
- **Type filter:** scans can be limited to opportunity types. Expiry then applies only to those types.
- **History:** `nrr_opportunity_scans` records the kind, types, trigger, status (`running`, `succeeded`, `partial`, `failed`), the counts (analysed, discovered, updated, excluded, expired), warnings, error and duration.

### Concurrency and duplicates

- A per-client advisory lock (`pg_try_advisory_xact_lock`) stops two scans of the same client running at once. The second one is skipped with a `busy` warning and the scan is marked `partial`.
- Starting a scan with the same scope while one is running returns the running scan instead of creating another. A running scan with no progress for 15 minutes is closed as failed.
- **Stable identities** (`unique(client_id, identity_key)`):

| Type | Identity key |
| --- | --- |
| service due/overdue | `svc:contact:service:YYYY-MM(due)` |
| dormancy | `dorm:contact:last-activity-date` |
| repeat | `repeat:contact:last-job-date` |
| interest | `interest:contact:date` |
| seasonal | `season:contact:service:year` |
| cross-sell | `xsell:contact:target` |
| quotations | `quote:id` |
| capacity | `slot:id` |
| cancelled | `cancel:claim` |
| leads | `type:reply` |

  A new real-world instance, such as next year's service or a new dormancy period after new activity, gets a new row. Repeat scans update rows in place.
- Upserts never revive `dismissed`, `lost`, `paid` or `completed` rows. Snoozed rows stay snoozed until their date, then return as `new` if the evidence still holds. `expired` rows that are found again return as `new`.
- Open rows (`new`, `under_review`, or snoozed rows past their date) that a scan no longer finds are marked `expired` with an event. This only applies within the scope the scan covered.

## What it finds (evidence only)

| Type | Evidence and rules |
| --- | --- |
| `service_due` / `service_overdue` | Approved, active catalogue service with a repeat interval, counted in calendar months from the last completed job or recorded service. The customer's own `next_service_due` is also used. Due within the reminder window. Left out when the customer has a matching held or confirmed booking or an open job, and until the minimum reactivation delay has passed. |
| `dormant_emerging` / `dormant_long` / `high_value_dormant` | Months since the last purchase, service, completed job or payment, using the client's thresholds. One per customer; high value takes precedence. **No recorded date means no dormancy.** |
| `repeat_business` | 2+ completed jobs, and the customer's own average gap has passed (90% of it). Not raised when the customer is already dormant. |
| `unconverted_interest` | An "interested" reply 30–365 days ago with no later job and no booking. |
| `seasonal` | A non-repeating service the customer had in its season, when the next month is in that season and at least 180 days (or the reactivation delay) have passed. |
| `cross_sell` | Only approved, active rules. Checks: the required evidence, the months-after window, already owned (when the rule says so), incompatible services, seasons, service areas (unknown postcode means no match), a matching booking, and the minimum days since another cross-selling approach. |
| `lost_quote` / `expired_quote_review` | Outstanding quotations in imported, awaiting review, eligible or price-review stages. Expired or price-review quotations are typed as needing a review. |
| `spare_capacity` | Open slots in the next 14 days with free places. No customer is attached. |
| `cancelled_appointment` | Cancelled or no-show claims in the last 60 days with no newer booking. |
| `stalled_lead`, `unconverted_enquiry`, `later_contact`, `missed_followup` | Qualified but not handed over for 7+ days; a client outcome with no update for 21+ days; "later" after 75 days; follow-up due date passed. |

Each opportunity stores its rationale, evidence quality, confidence, missing data, contact window, eligible channels, blocking reasons, value and value basis. The value is null when there is no basis for one.

## Priority (0–100, never a probability)

`nrr_private.opportunity_priority(weights, components)` is a weighted average over **only the factors that apply** to that opportunity. Each factor is scored from 0 to 1. Factors that don't apply are left out of both the top and bottom of the average, so a quotation isn't penalised for having no "capacity" factor.

Default weights (editable per client):

| Factor | Weight |
| --- | --- |
| urgency | 25 |
| quote_age | 10 |
| recorded_value | 15 |
| engagement | 15 |
| historical_value | 10 |
| geography | 5 |
| capacity | 5 |
| timing | 10 |
| completeness | 5 |

The breakdown (`points of max` per factor) is stored and shown. Recorded and historical value are measured against the client's high-value threshold.

Bands: high is 70–100, medium is 40–69, low is 0–39.

**Distribution check:**
- In the 10,000-customer benchmark, priorities ranged from 10 to 100 with 82 distinct values: high 4,231, medium 5,003, low 220.
- In the demo, after value was added as a factor, there were 46 distinct values and 2 of 119 opportunities at 100.

**Primary and secondary:** each customer's open opportunities are ranked by snoozed last, then priority, then value. `contact_rank` 1 is the primary and 2 the secondary. Estimated opportunity totals use only the primary, to avoid counting the same customer twice.

## Stages and outcomes

Manual transitions, from `nrr_private.opportunity_transition_ok`:

| From | To |
| --- | --- |
| new | under_review, approved, dismissed (reason), snoozed (date) |
| under_review | new, approved, dismissed, snoozed |
| approved | under_review, scheduled, dismissed, snoozed |
| scheduled | approved, dismissed, snoozed |
| draft_created | approved, dismissed, lost |
| snoozed | new, under_review, dismissed |
| expired | under_review, dismissed |
| dismissed | under_review |
| contacted … booked | lost (reason) |

Approval rechecks the contact protections. Every change is recorded in `nrr_opportunity_events` (append-only) and the audit log.

**Outcomes** come from linked records in `refresh_opportunity_outcomes`, which runs after every scan. Stages only ever move forward:

| Stage | Comes from |
| --- | --- |
| contacted | linked email campaign sent, or a real text accepted, sent or delivered |
| replied, qualified, handed_over | replies after detection |
| quoted | a quotation after detection |
| booked | a confirmed claim after detection |
| completed | a completed job after detection |
| paid | recognised payments allocated to this opportunity |

## Daily scan (disabled)

`nrr_scan_schedule` holds one row: `enabled = false`, `local_time = 08:00`, `timezone = Europe/London`. `nrr_private.run_scheduled_scans()` compares London local time, so daylight saving is handled by the time zone. It runs at most once per London date, and only for clients whose `daily_scan_enabled` is set (owner/admin only). Each client gets an incremental scan. **No pg_cron job or other scheduler is created.**

### Scheduled jobs (Build 3 correction; disabled)

Migration `20261222130000_nrr_scheduled_jobs` adds one registry (`nrr_job_schedules`) and run history (`nrr_job_runs`) for:

| Job | When | What it does |
| --- | --- | --- |
| `daily_opportunity_scan` | 08:00 Europe/London (follows BST/GMT) | Incremental scan of each client whose `daily_scan_enabled` is on. One client failing doesn't stop the others; its scan row records the error and the run is `partial`. |
| `prospect_cleanup` | Hourly (keyed by UTC hour) | Deletes expired prospect audits (see below). |

Both are `enabled = false` and **no scheduler exists**. `nrr_private.run_due_jobs(now)` is the single entry point; activation creates one pg_cron entry that calls it every 15 minutes (`scripts/db/scheduling/activate-scheduled-jobs.sql`, not run). `nrr_private.run_scheduled_scans()` now delegates to the same runner, so there are never two competing schedulers. Emergency stop and rollback: `scripts/db/scheduling/deactivate-scheduled-jobs.sql`, then `supabase/rollbacks/20261222130000_nrr_scheduled_jobs.rollback.sql`.

- **Idempotency:** each scheduled run has a key (London date for the scan, UTC hour for cleanup) and `(job, run_key)` is unique. However often the tick fires, a job runs once per key. The repeated 01:00 hour when the clocks go back gives two distinct UTC keys; the 08:00 scan exists on both change days.
- **Overlap:** a transaction-level advisory lock per job. A second caller records a `skipped` run (`already_running`) and does nothing.
- **Failures:** the body runs in a savepoint; its changes roll back, the run is recorded as `failed` with the error and is **not retried automatically** for the same key. Owners/admins see the last result and history in Customer Intelligence > Catalogue > Scheduled jobs.
- **Manual runs:** `nrr_run_job_now(job)` (owner/admin) works while schedules are off, under the same lock. For a large database, prefer the per-client "Run scan" button, which uses one request per client.
- **Tests:** `scripts/db/nrr-scheduled-jobs-test.sql` (38 checks, including both DST change days) and an overlap race in `rehearse-concurrency.sh`.

**What prospect cleanup purges:** the `nrr_prospect_audits` row (label, authority statement, aggregate inputs, summary), all of its `nrr_prospect_rows` (hashes, outward postcodes, dates, values and any retained names, emails, mobiles and postcodes), and every `nrr_revenue_scenarios` row attached to that audit. **Kept:** `nrr_prospect_audit_log` entries (audit id, action, counts, actor and time; no contact details), and operational client records. A converted audit's customers were copied into the client's own `nrr_contacts` and are unaffected; the audit's `converted_client_id` link is deleted with it.

**Expired data is inaccessible without cleanup:** row policies on audits, rows and (now) scenarios require `expires_at > now()`; analysis, conversion, logging and scenario saving refuse expired audits (a trigger blocks scenario writes). So expired data stops being readable at its expiry instant even if cleanup is off; cleanup only deletes it.

## Performance (local benchmark, 10,000 fictional customers)

`scripts/db/benchmark-customer-intelligence.sql`; see the progress document for the exact numbers and environment.

Measures taken:
- set-based protections, with window counts for duplicates;
- working sets for candidate generation materialised into analysed temporary tables;
- small pure helpers left inlinable;
- JIT turned off on the analytical functions (JIT compilation took about 5 s of a 5 s query);
- a rule-to-SQL compiler for segments, instead of evaluating each row separately.
