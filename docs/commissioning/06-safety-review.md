# Safety review: emergency stop, approvals, duplicates, personalisation, opt-outs, client isolation

Each control below is enforced **in the database**, unless marked "app". The evidence column names the test that proves it. All of these tests pass in this stage.

## Emergency stop

| Control | Behaviour | Evidence |
| --- | --- | --- |
| Integration Control Centre stops (owner or admin, reason required, audited) | `all`, `email_replies`, `sms_replies`, `sms_campaigns`, `campaign_email`, `followups`, `atlas_make`, `web_push`, `handover_delivery`, `scheduled_jobs`, `email_capture`, `sms_capture`. "All" never stops capture, so replies keep being recorded. | live-integration suite |
| **Corrected in this stage** | Before this stage, the `campaign_email` and "All" stops did **not** block bulk Brevo sends; `sms_campaigns` and "All" did not block live SMS campaign batches; and `scheduled_jobs` was not read anywhere. Now each one does (`nrr_begin_campaign_send`, `nrr_sms_prepare_batch` for live batches, `nrr_private.run_due_jobs`). SMS simulations remain possible. | pilot-corrections suite: 5 checks |
| Already covered | personalised campaign emails, one-to-one email and SMS replies, follow-ups, Atlas, handover delivery, web push, late-confirmation recheck | live-integration and pilot suites |
| SMS-specific stops | `nrr_sms_controls`: sending paused, and emergency shutdown, which blocks even simulations. Per-device pause. Fresh pre-send check (10 minutes) for any live text. | sms-controls suite |
| Environment switches | Every live path also needs its `*_ENABLED` variable, so unsetting it and redeploying stops it (app). | unit tests |

## Approvals

- **Bulk campaigns:** owner or admin; the approval fingerprint covers content, audience and Brevo draft. Any change withdraws the approval. The Brevo draft must match list, sender, Reply-To and subject, and now also must carry the unsubscribe link.
- **Personalised campaigns:** an approval fingerprint over subject, body and recipient set, and a batch of at most 10 per click.
- **SMS campaigns:** approval fingerprint, plus pre-send checks.
- **Replies:** every reply is approved by a person, and rechecked immediately before dispatch (newer message, permission, phone health).
- **Follow-ups:** each step approved, unless automatic mode is switched on. It is off, and it is the last step of commissioning.
- **Handovers:** a verified destination per client.

**Evidence:** send-boundary, campaign-delivery, conversations, follow-ups and pilot suites; campaign-delivery unit tests.

## Duplicate prevention

- Request ids are unique everywhere:
  - campaign send claims (`for update`);
  - individual sends: one row per campaign and contact;
  - SMS batches are idempotent by request id; contacts already messaged are excluded from later batches;
  - reply dispatches; follow-up attempts; Atlas runs.
- An uncertain outcome is never retried automatically.
- The concurrency rehearsal covers:
  - double sends;
  - 12 individual recipients across two workers, each claimed once;
  - simultaneous late confirmations;
  - overlapping job runs;
  - double reply clicks.

## Personalisation

- Only verified context for the same client and customer is used.
- Unknown or unverified fields block the email, never a blank.
- Exclusions and basis are recorded.
- The NRR 14 drafts default to deterministic.
- Evidence: personalisation and pilot suites; renderer unit tests.

## Opt-outs

- Suppressions are permanent until an owner or admin lifts one, with a reason, audited.
- They are checked in every audience, every send and every reply.
- Sources:
  - imports;
  - manual;
  - replies, through NRR 04 classification and the opt-out keywords;
  - SMS STOP, through NRR 08;
  - **now, the unsubscribe link and one-click** (immediate).
- Reply-based opt-outs are kept.

## Client isolation

- RLS on every `nrr_*` table (verification check 02). `can_view_client` and `can_manage_client` apply in every function.
- Unsubscribe links are scoped to one send, and so to one client.
- Suppressions are per client.
- Brevo transactional writes no shared contact attributes.
- Atlas tool tokens are bound to client, run and request.
- Evidence:
  - the RLS, workflow-RLS and contacts-RLS suites;
  - the unsubscribe "one client only" checks (SQL and browser);
  - the client-deletion suite.

**Exception (documented, needs a decision):** Brevo's own bulk-campaign unsubscribes are account-wide in Brevo. NRR doesn't import them. See `03-unsubscribe-and-nrr07.md`.
