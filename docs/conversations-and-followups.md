# Conversations, replies, handover and follow-ups (Stage 4, Build 3)

**Status:** built and tested locally on fictional data. Migrations are **not** applied to the shared database. Every outbound path is **simulated**: no email, SMS, push or handover leaves NRR. Make is unchanged.

## What operators get

| Screen | Route | Notes |
| --- | --- | --- |
| Conversations | `/replies-leads/conversations` | One thread per client and customer; email + SMS together; search, filters, unread, priority, owner, review flags, Needs attention, refresh with last-updated time. |
| Thread | `/replies-leads/conversations/[id]` | Chronological history with channel badges, quoted history collapsed, links to lead/jobs/quotations/opportunities/profile; reply composer; Atlas assistance; qualification; handover; internal notes and reminders. Mobile: jump navigation. |
| Review queue | `/replies-leads/review` | Owner/admin only. Ambiguous (shared-number) messages, STOPs and emergencies; assign to one candidate client or dismiss, always with a reason (audited). |
| Client knowledge | `/atlas/knowledge` | Versioned facts per client: draft → in review → published (owner/admin) → retired. Atlas uses published records only. |
| Follow-ups | `/campaign-studio/follow-ups` | Non-responder sequences: editor, timeline, audience with exclusion reasons, approval, activate/pause/resume/cancel, dry run, per-step approval (simulated), local worker, history. |
| Alerts | Settings → Conversation alerts | Per-person choices; generic lock-screen text; mock outbox. |

## Rules enforced in the database

- **Matching:** a thread is keyed by `(client_id, contact_id)`. A phone or email shared by customers of two clients never merges them. An inbound SMS from a number more than one client texted goes to the review queue (`shared_number`); a STOP from it (`ambiguous_opt_out`) puts the number **on hold for every client** (`nrr_phone_holds`, enforced by a trigger on real SMS) until an owner/admin resolves it. Assigning it suppresses only the chosen client.
- **Replies** (`nrr_reply_drafts`): one open draft per thread; every save bumps `version` and withdraws approval; a stale tab is refused. Recipient and sender come from the record. Approval is for an exact version against the latest customer message; a new message withdraws it. `nrr_reply_send` rechecks role, approver still having access, recipient ownership/address, latest message, permissions (opt-outs, holds, review flags, SMS set-up, UK quiet hours, daily limit), and is idempotent by key. Statuses: draft, approved, queued, accepted, sent, delivered, failed, uncertain, simulated. Real sending is refused while `nrr_private.reply_send_config.enabled` is false (it is). Outcomes never move backwards; acceptance isn't delivery.
- **Review flags:** emergencies, complaints and "manual review" classifications mark the thread for review; replies and handover are blocked until an owner/admin clears it with a note.
- **Atlas** (`src/lib/conversations/assist.ts`, `agent.ts`): advisory only. Deterministic safety and opt-out handling first; prices only from this client's published knowledge (each £ figure checked); no bookings, discounts, payments, diagnoses or promises; customer text is untrusted (prompt-injection flagged and ignored); every answer has a source label (`local_rules` / `mock_agent`). Results are stored append-only in `nrr_atlas_assists` with the knowledge cited (only this client's published records). Classification changes are by a person, with a reason, in `nrr_classification_reviews`; a suggestion can't downgrade safety/complaint/opt-out.
- **Qualification:** per client/service checklists (heating, plumbing, electrical defaults). Facts are `customer_statement` or `operator_verified`, kept separately. Relative dates resolve from the message's UK date; a preferred date is labelled "preferred, not booked"; vague phrases don't fill technical details.
- **Handover** (`nrr_handovers`): readiness (required facts, no review, no decline, not already handed over); details limited to a whitelist (no notes, commission, history or prompts); destination is always the client's approved address; explicit confirmation; one live handover per thread; dispatch simulated with attempts; acknowledgement/assignment/quote/booking/job/outcome linked only to the same client's Build 1 records; one job per handover; overdue client updates tracked. Recovered revenue still counts only verified payments on attributed jobs (Build 1 ledger; no duplicate commission).
- **Follow-ups:** only from a genuinely sent original (not draft, failed, simulated, merely accepted or uncertain). Approval covers version, steps, senders, timings, limits and the exact eligible audience (fingerprint); cross-channel needs an explicit tick; edits withdraw approval. Default: no active sequence; automatic mode and dispatch are disabled. Any genuine reply on either channel stops pending steps at ingestion; unclear replies hold them. Evaluation, claim and "immediately before dispatch" all run the same check (`followup_check`): response, follow-ups stopped, handed over, recent/open direct reply, number hold, contact protections (excluding the campaign's own reservation), channel permission, min gap, expiry, UK quiet hours. One attempt per (customer, step), ever; uncertain is never retried.

## Event ids, failure handling and emergency stops

- Inbound messages are deduplicated by `(source_kind, source_id)` and by `(client, channel, provider_event_id)`.
- Replies use the caller's idempotency key; follow-up claims use a claim key. Repeating a key returns the first result.
- **Emergency stops** (each independent): `update nrr_private.reply_send_config set enabled = false`; `update nrr_private.followup_config set dispatch_enabled = false, auto_mode_enabled = false`; `select nrr_followup_set_status(id, 'pause')`; release nothing from `nrr_phone_holds` without review.

## Activation order (later, each step separately approved)

1. Apply migrations `20261222120000` → `20261222160000` after a backup; run the SQL suites.
2. Publish client knowledge; set SMS settings and limits within the Textbee plan.
3. Make changes listed in `docs/make-integration-contracts.md` §7, tested with fictional data in simulation scenarios.
4. Enable inbound only after device filtering is verified.
5. Only then consider `reply_send_config.enabled` (one client at a time), then follow-up dispatch. Automatic mode last, if ever.

## Local worker (disabled)

`src/lib/followups/worker.ts` evaluates active sequences and claims due steps **in simulation** as the signed-in user ("Run local worker" on a sequence). There is no scheduler. If one is ever wanted, it must be a single entry calling the worker with a least-privilege identity limited to the follow-up functions, added to the scheduled-jobs registry (`docs/opportunity-scanner.md`), never alongside NRR 11.

## Tests

- SQL: `nrr-conversations-test.sql` (46), `nrr-assist-handover-test.sql` (26), `nrr-followups-test.sql` (30), plus race tests in `rehearse-concurrency.sh` (duplicate reply clicks).
- Unit: `tests/conversations-lib.test.ts` (dates, DST, extraction, assistance, mock agent guards, safe rendering, handover, mapping).
- Browser (local fictional demo, desktop + mobile): see `docs/stage4-build3-test-report.md`.
