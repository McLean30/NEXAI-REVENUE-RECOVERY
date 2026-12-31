# Atlas intelligence corrections (January 2027)

Atlas now names the specific people and records that need attention. All specialists report one set of figures, and briefings come back faster. Atlas stays advisory and read-only: it can't send, approve, book, change a customer record or change a financial record.

This document is the hand-off for the Make side (NRR 10, scenario 9299508, tools 10A–10D). Nothing in Make was changed from the dashboard.

## 1. What was wrong (live briefing, 31 December 2026, 23:28 UTC)

| Symptom | Root cause | Fix |
|---|---|---|
| Finance said 21 quotations worth £32,100; Customer said 1 quotation worth £1,500 | Two different things under similar names. Finance read every outstanding quotation, which is correct. Customer read `customer_intelligence.quotationValueMinor`: only the quotations the opportunity scanner had flagged for follow-up. One quotation (a `lost_quote` opportunity worth £1,500) was flagged out of 21. | One authoritative `metrics.outstanding_quotations` in every endpoint, and the scanner subset separately as `metrics.quotation_follow_up_opportunities`. The ambiguous fields are removed from the customer endpoint. |
| A free-text question about outstanding quotation value went to the Customer specialist and got £1,500 | Routing in NRR 10 sent a money question to the customer tool, and that tool carried the subset figure. | Every tool now returns the same `metrics`, so any route gives £32,100. Routing corrections are in §4. |
| Two dormant counts: 11 and 109 | The 11 counted only customers with a **last purchase date** (15 of 215 have one) older than a fixed **18 months**. The 109 is the database audit's measure: the latest of purchase, **service** (180 customers have a last service date) or completed job, against the client's **12-month** setting. | 109 is authoritative everywhere (`metrics.dormant_customers`), with 48 dormant for 24 months or more and 19 whose history is unknown, counted separately. |
| Service due / overdue: 0 and 0 in one place, 21 and 45 in another | The old counts read `next_service_due`, which no import fills. Customer Intelligence works it out from service history and catalogue intervals. | Customer Intelligence's counts are used everywhere. |
| "SMS eligible: 0" next to "200 with a mobile" | Both figures are correct, but they weren't explained. A mobile number isn't permission: 180 are awaiting review, 20 are ineligible and 15 have not been assessed. | `metrics.sms` gives the full breakdown. |
| "SMS phone critical or offline" | The single registered phone (Textbee) is **not authorised** and has **never reported a status check**. Unknown was shown as offline. | `metrics.sms_phones.status = "not_checked"`. Only a real failure gives `needs_attention`. |
| The answer took ~80 s although Make took ~43 s | The dashboard waited 30 s, then stopped. The answer was saved only when someone clicked **Check for answer** (23:29:19). Each check also re-read every dashboard figure. Inside Make, the AI agent called the four specialist tools **one after another**, and each call is a separate AI round trip. | The page checks automatically every ~1.5 s (read-only: it never starts the scenario again) and picks up a run after a reload. Checks reuse the stored snapshot, Make is polled every 1–2.5 s instead of up to every 5 s, and the dashboard's own reads run in parallel. A combined endpoint answers a briefing in **one** tool call (§3). |

## 2. Authoritative figures (`metrics`, in every endpoint response)

Money is integer pence (`unit: "GBP_minor"`). Every money figure has `basis`: `potential` (not won) or `confirmed` (verified). Unknown is `null`, never 0.

| Key | Meaning | Production, Nexai Digital, 31 Dec 2026 |
|---|---|---|
| `outstanding_quotations` `{count, value_minor, expiring_30_days, basis: potential}` | Every quotation still outstanding. A revised price replaces the original. **The** quotation figure. | 21, 3210000 (£32,100), 1 |
| `quotation_follow_up_opportunities` `{count, value_minor}` | The scanner's subset flagged for follow-up. Never describe this as "outstanding quotations". | 1, 150000 (£1,500) |
| `dormant_customers` `{value, threshold_months, long_dormant, long_threshold_months, history_unknown}` | No purchase, service or completed job for `threshold_months`+ (the client's setting). | 109, 12, 48, 24, 19 |
| `high_value_dormant_customers` | Dormant and at or above the high-value threshold | 0 |
| `service_reminders_due` / `service_reminders_overdue` | Open scanner opportunities | 21 / 45 |
| `estimated_opportunities` `{count, value_minor, basis: potential}` | Scanner estimates. Estimates only. | — |
| `confirmed_revenue_this_month`, `commission_this_month`, `commission_outstanding` `{value_minor, basis: confirmed}` | The Jobs & Payments ledger. Commission is shown to owners and admins only; for anyone else it is `null`. | — |
| `email_eligible_customers` | Verified eligible for marketing email | 205 |
| `sms` `{with_mobile, approved_for_sms, awaiting_review, ineligible, not_assessed}` | A mobile number ≠ permission | 200, 0, 180, 20, 15 |
| `sms_phones` `{registered, authorised, reporting, status, last_heartbeat_at}` | `status` is one of `no_phone` / `not_checked` / `healthy` / `needs_attention` / `unknown` | 1, 0, 0, `not_checked`, null |
| `leads_needing_attention` | Open conversations needing a person (of the 60 most recent) | — |

Each metric carries a `definition` string. Quote it when a user asks what a figure means.

## 3. Endpoints

Authentication is unchanged: header `Authorization: Bearer {{intelligence_token}}`, body `{ "request_id": "{{request_id}}" }`. Each request returns only that request's facts snapshot, for that request's client, taken as the operator who asked. It is valid for 15 minutes while the run is unfinished. Responses are `no-store`.

| Endpoint | Returns (besides `ok`, `request_id`, `scope`, `generated_at`, `units`, `metrics`) | `worklists` keys |
|---|---|---|
| `POST /api/atlas/customer-intelligence` | `customers`, `top_services`, `customer_intelligence` (without the quotation subset) | `dormant`, `service_reminders`, `high_value`, `cross_sell` |
| `POST /api/atlas/campaign-intelligence` | `campaigns`, `replies` | `leads_total`, `leads`, `follow_ups` |
| `POST /api/atlas/revenue-performance` | `quotations`, `revenue`, `revenue_intelligence` | `quotations`, `lost_quotations`, `unpaid_jobs`, `high_value` |
| `POST /api/atlas/operational-intelligence` | `sms`, `replies`, `capacity`, `follow_up` | `leads_total`, `leads`, `follow_ups`, `diary` |
| **NEW** `POST /api/atlas/briefing-context` | Everything above in one response | all |

### Worklists

Each list holds at most 8 entries (`limit_per_list`), most important first. A list that couldn't be read is `null`; an empty list means there are none. Customers are identified **by name only**. No email address, phone number, address or raw message text is included; a lead carries only a short summary of the latest reply. Every entry has a `link` (a dashboard path to that record) and a `next_action` for a person.

- **`leads[]`**: `customer`, `interest` (their quotation or campaign), `channel`, `latest_reply {received_at, classification, summary, text_captured}`, `priority`, `lead_status`, `qualification_status`, `handover_status`, `follow_up_due`, `history {previous_service, last_activity_on, lifetime_value, outstanding_quotations}`, `attention_score`, `reasons[]`, `next_action`, `value` (their outstanding quotation, potential), `link` → `/replies-leads/conversations/<id>`.
  - Ranked by: safety emergency, complaint, urgent or high priority, quotation, appointment or callback request, interest, unread, days waiting for an answer, overdue next step or follow-up, ready to hand over.
  - Opt-outs and not-interested replies are excluded.
- **`quotations[]`**: `reference`, `customer`, `service`, `value` (potential), `issued_on`, `expires_on`, `stage`, `follow_ups`, `last_contacted_on`, `price_review_required`, `reasons[]`, `next_action`, `link` → `/revenue-intelligence/quotations/<id>`.
- **`dormant[]`, `service_reminders[]`, `lost_quotations[]`, `high_value[]`, `cross_sell[]`**: `customer`, `type`, `service`, `priority`, `rationale`, `value` (estimate, potential), `can_contact`, `protections[]`, `next_action`, `link` → `/customer-intelligence/opportunities/<id>`. When `can_contact` is false, `next_action` says not to contact them, and why.
- **`diary[]`**: `date`, `start_time`, `service`, `free_places`, `value` (if filled, an estimate), `suggested_customers[] {first_name, score, reasons[]}` (top 3 slots only), `next_action`, `link` → `/revenue-intelligence/diary/<id>`.
- **`unpaid_jobs[]`**: `customer`, `service`, `stage`, `completed_on`, `value` (not yet paid), `reasons[]`, `next_action`, `link` → `/revenue-intelligence/jobs/<id>`.
- **`follow_ups[]`**: `kind` (`conversation` | `handover` | `sequence`), `customer`, `due`, `reason`, `next_action`, `link`.
- For an all-clients request, each entry also has `client` (the business name).

## 4. Make changes for ChatGPT (NRR 10, scenario 9299508)

1. **Add a tool `briefing_context`** (HTTP module, same pattern as 10A–10D): `POST https://nexai-revenue-recovery.vercel.app/api/atlas/briefing-context`, headers `Authorization: Bearer {{intelligence_token}}` and `Content-Type: application/json`, body `{"request_id": "{{request_id}}"}`. Description for the agent: *"Everything Atlas knows for this request in one call: authoritative metrics and the named worklists. Use for briefings and any question spanning several areas."*
2. **Routing (agent instructions).**
   - For `request_type` in `morning_briefing`, `top_actions`, `weekly_priorities`, `losing_revenue`, `explain_month`, and for `chat` questions spanning areas: call **`briefing_context` once and no other tool**.
   - Otherwise call **one** specialist:
     - Quotations, revenue, commission, jobs or payments, including *any* question about quotation value → **revenue-performance** (Finance).
     - Leads, replies or follow-ups (`priority_leads`) → **campaign-intelligence**.
     - Dormant, service reminders, cross-selling or high-value customers → **customer-intelligence**.
     - SMS phone, diary or capacity, follow-up queues → **operational-intelligence**.
   - Never call the same tool twice in one request.
3. **Figure rules (agent instructions).**
   - Take every headline number from `metrics`.
   - Never present `quotation_follow_up_opportunities` as the outstanding quotation total.
   - When two numbers differ, name both using their `definition`.
   - Say "potential" for `basis: potential` and "confirmed" for `basis: confirmed`; never add the two together.
   - Use £ in text and integer pence in fields.
4. **Name people (agent instructions).**
   - For lead, quotation and opportunity questions, list the entries from `worklists` by `customer` name, with their `reasons` and `next_action`.
   - Use only names that appear in `worklists`. Never invent a person, value or outcome.
   - If a list is `null`, say that information couldn't be read; if it is empty, say there are none.
5. **Output contract additions.**
   - `recommendations[].link` and `opportunities[].link` (string or null): copy the entry's `link` exactly. The dashboard shows an **Open** button only for links that were in the facts snapshot (or fixed section pages). Any other link is removed.
   - Recommended shape per named item: `title` = "Name — interest", `detail` = the reasons plus "Next step: …", `amount_pence` = the entry's `value.amount_minor`, `link`.
6. **Warnings.**
   - Report a genuine issue once.
   - `sms_phones.status = "not_checked"` is not a warning: mention it once, in `supporting_evidence`.
   - Don't repeat a warning in `analysis`. The dashboard also removes duplicates.
7. **Speed.** In the agent module:
   - Lower the maximum iterations: one tool call plus the answer is enough.
   - Allow parallel tool calls if the module supports them.
   - Keep the scenario on demand (no scheduling).

Your earlier NRR 10 changes (currency presentation, advisory formatting, warning de-duplication) stay as they are.

### Retest checklist (internal client only)

1. Morning briefing. Expect:
   - The summary names the top leads.
   - "21 outstanding quotations worth £32,100 (potential)".
   - No "critical or offline" phone warning.
   - One tool call in the Make execution log.
   - An answer on screen without clicking anything.
2. "What's the total value of outstanding quotations?" → £32,100 (not £1,500), whichever specialist answers.
3. "How many dormant customers?" → 109 (12 months+), with 48 for 24 months+ and 19 with unknown history.
4. "Which leads need attention first?" → the actual people, each with reasons, a next step and an **Open** button that lands on the right conversation.
5. A non-financial question (e.g. dormant customers) → no financial summary panel.
6. Confirm nothing was sent, approved, booked or changed.

## 5. Safeguards (unchanged and tested)

- **Read-only, filtered by client and limited by RLS.** Every query is filtered to the requested client and also passes through Row Level Security as the operator (tested: every table read in the worklists carries the client filter). On the fictional dataset, every linked record belongs to the requested client and none of another client's links appear.
- **Bounded.** Every query is limited; lists hold at most 8 entries. The stored snapshot is kept under the database's 64 KB limit by trimming lists, never figures.
- **Advisory.** Suggested actions that would act (send, approve, schedule, confirm, mark paid, change permissions) are still removed by the response validator.

## 6. Tests

- `tests/atlas-intelligence.test.ts` (unit tests). Covers:
  - Metric definitions, and the SMS phone shown as not checked (not offline).
  - Identical metrics in every endpoint.
  - Verified links and de-duplicated warnings.
  - Named leads, and no money panel on non-financial questions.
  - The briefing.
  - Snapshot trimming and client filtering.
- `tests/atlas-intelligence.local-db.test.ts` (the fictional Glasgow dataset through PostgREST and RLS; runs when the local demo is running). Covers:
  - Quotation totals, dormant counts and service counts against independent queries.
  - Named leads, ranking, links and reasons.
  - No contact details.
  - Cross-client isolation.
  - The all-clients audit sum.
  - Snapshot size and timing.
