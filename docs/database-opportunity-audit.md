# Database Opportunity Audit

## Customer audit (`nrr_database_audit(client)`)

Every measure is counted over the client's customer records. Each percentage on screen states what it is out of.

| Group | Measures |
| --- | --- |
| Records | total; unique identities (records sharing an email or mobile counted once); possible duplicates; missing name, email, mobile, postcode |
| Validity | valid email (format), valid UK mobile, both, neither, invalid emails |
| Eligibility | email eligible (verified, not opted out, not suppressed), SMS eligible, eligible on any channel, suppressed, opted out |
| History | known history, bands (under 6, 6–12, 12–24, over 24 months, not recorded), active and dormant by the client's thresholds, high-value dormant, retained (active in 12 months, out of those with history) |
| Value | historical value total and average (over customers with a value only), average completed job value, repeat customers (2+ completed jobs), usual gap between jobs |
| Other | outstanding quotations (count, value, how many have no value), open opportunities by type, geography (postcode area), improvements |

**Missing history is never treated as inactivity.** It appears as "not recorded" and is left out of freshness.

### Health score (0–100)

| Part | Weight | Value (0–1) | Out of |
| --- | --- | --- | --- |
| Contactability | 25 | records with a valid email or mobile | all records |
| Eligibility | 20 | eligible on at least one channel | all records |
| Completeness | 20 | name, postcode, a channel and a date present | 4 × records |
| History | 15 | records with any date | all records |
| Duplicates | 10 | 1 − possible duplicates | all records |
| Freshness | 10 | records with history active within the long-dormancy threshold | records with history |

Score = Σ weight × value, rounded. It is null when there are no records, with no division by zero. Each part is stored with its points and explanation, so the score can be checked.

## Revenue potential calculator

The calculation is identical in SQL (`nrr_private.calc_scenario`) and TypeScript (`src/lib/customer-intelligence/scenario.ts`); both are tested with the same cases. Rates are basis points and amounts are integer pence.

```
responses   = floor(eligible × response rate)
qualified   = floor(responses × qualification rate)
paying jobs = floor(qualified × conversion rate)
gross       = paying jobs × average job value
refunds     = gross × refund rate              (half up to the penny)
net         = gross − refunds
commission  = net × commission rate            (half up)
costs total = commission + running costs + campaign costs
client revenue after fees = net − costs total
return multiple = net ÷ costs total  (2 dp; none when costs total = 0)
ROI %           = (net − costs total) ÷ costs total
```

- **Inputs:** missing required values or invalid ones (negative, fractional, rates over 100%, or eligible greater than the database) produce no figures. The fields at fault are listed instead.
- **Starting rates:** labelled "illustrative" placeholders, not benchmarks.
- **Starting average job value:** the client's average completed job value when one is recorded; otherwise empty.
- **Saving:** three scenarios (conservative, moderate, optimistic) per client or per prospect audit, with "include in report".
- Projections are never posted to any ledger.

## Branded audit report

`nrr_generate_audit_report(client, include_commission)` creates an `nrr_reports` row of kind `database_audit`, awaiting review. It reuses Build 1's versioning, approval (`nrr_report_approve`), distribution record and PDF fingerprint. The generic report generator refuses this kind.

- **Snapshot:** business, date, health, measures, geography, improvements, opportunity counts, the kept-apart values, the included scenarios and the limitations.
- **Privacy:**
  - totals only;
  - no individual customers, other clients, internal notes or operating costs;
  - commission inputs and fee-based results are removed unless an owner/admin ticks "include commission terms".
- **PDF** (`src/lib/customer-intelligence/audit-pdf.ts`), deterministic, with these sections:
  - cover and draft marker;
  - executive summary;
  - health score and its parts;
  - contactability and eligibility;
  - dormancy and history;
  - opportunities and values;
  - geography;
  - scenarios with their assumptions;
  - recommended campaigns and next steps;
  - limitations.
- **Preview:** the report page shows the same snapshot on screen. CSV export is not offered for this kind.

## Prospect audits (owner/admin only)

- **Create** with a label, trade, input kind (records or totals), and a statement of processing authority, which must be confirmed. Set an expiry of 1–90 days (`expires_at`), and choose whether to keep contact details (off by default).
- **Records:** the CSV is parsed in the browser and the admin maps the columns. A preview shows validation and duplicates before upload. Up to 2,000 rows go per call, with a 20,000 limit.
  - The database derives: a salted identity hash, has-name, email valid or present, UK mobile valid, postcode area, last date (future dates rejected), spend, service and issue codes.
  - **Names, emails, mobiles and full postcodes are stored only if the audit keeps contact details.**
- **Totals:** a fixed list of non-negative figures.
- **Analysis:** the same measures as the customer audit. Eligibility is *not assessed* for a prospect (consent is unknown), so the score is out of the other 80 points, rescaled to 0–100, and says so.
- **Isolation:** prospect tables have no link to customers, segments, campaigns, Atlas facts or Make. RLS allows reads for owner/admin only, and only before expiry. All changes go through functions.
- **Logging:** `nrr_prospect_audit_log` records created, rows added, analysed, viewed, presented, exported, deleted, expired and converted, with counts only. It has no foreign key, so it outlives the audit.
- **Deletion:**
  - "Delete now" removes the audit, its rows and its scenarios permanently.
  - `nrr_private.prospect_cleanup()` deletes expired audits. It runs on every new prospect audit and is safe to schedule.
- **Conversion** needs an explicit confirmation, retained details and an active client. Repeats and existing customers (same email or mobile) are skipped. **Every new customer starts unverified for email and SMS**, so ordinary eligibility review applies and importing grants no marketing permission. The retained details are then wiped from the audit.
- **Presentation mode** (`?present=1`) shows totals and scenarios in a large layout. The PDF is built from the summary and scenarios only.
