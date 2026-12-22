# Pre-pilot corrections (22 December 2026)

Branch `claude/nrr-multichannel-foundations`. This build follows the Make owner's report of what has changed in Make.

**Status labels used in this document:**
- **Verified:** tested in this repository against a local database.
- **Mocked:** tested with fictional provider responses.
- **Reported:** told to us by the Make owner; not inspected.
- **Untested live:** never run against a real provider.

Nothing is applied to the shared database, nothing is activated, and nothing is sent.

## 1. NRR 13: automatic late confirmation (read-only)

**Initial dispatch (unchanged):** NRR starts NRR 13 once and polls the execution for 25 seconds. A clear answer is recorded; anything else is **uncertain** and never resent.

**New: bounded recheck of the ORIGINAL execution.** Code: `src/lib/live/reply-recheck.ts`; database: migration `20261225120000`.

- **Which replies are rechecked:** every uncertain Microsoft 365 reply that has a stored Make execution id. The first recheck is due 5 minutes after the uncertain outcome.
- **What a recheck does:** it calls only `GET /api/v2/scenarios/9340458/executions/{executionId}`. It never calls `/run`, never starts a new execution and never resends. Unit tests assert that no `/run` call is made.
- **How many:** at most **6** checks, at about 5 minutes, 15 minutes, 1 hour, 4 hours, 12 hours and 24 hours. After that the reply stays uncertain for an owner.
- **When it's marked sent:** only when the execution's output has:
  - the same `request_id`;
  - `status: "sent"`, `simulation: false`, `sent_count: 1`;
  - **both** `provider_message_id` and `internet_message_id`.
- **Database checks on those ids:** they must not match:
  - the customer's original message;
  - any incoming message of that conversation, or any captured inbound email;
  - any other reply.

  If they pass, the reply becomes `accepted` with `resolution = late_confirmation`. A contact touch and an audit entry are recorded.
- **Never "not sent" automatically.** If the execution reports a pre-send refusal with `sent_count: 0`, this is logged and audited as "not sent reported". The reply stays uncertain until an owner confirms.
- **Human decisions are final.** Once an owner reconciles a reply, its resolution is `owner`. Later rechecks are logged as `skipped_human_decision` and change nothing, and a trigger forbids changing an owner's resolution.
- **Pauses and permissions:**
  - an `email_replies` pause, or the emergency stop, means nothing is due;
  - the service functions need the integration secret, and are closed to API roles until the activation grant;
  - "Recheck now" in the reconcile panel is for owners and admins. It still counts towards the six checks.
- **No duplicates:**
  - one recheck worker at a time (lease `reply_recheck`);
  - row locks; "unchanged" once resolved.
  - Tested: two simultaneous confirmations give exactly one.
- **History:** `nrr_reply_recheck_log` (append-only) records every check, its outcome and its detail.
- **Trigger:** `POST /api/internal/replies/recheck` with `Authorization: Bearer <NRR_INTERNAL_API_SECRET>`. **No schedule is created.** Suggested schedule once live: every 5 minutes.

**Limitation (important).** An execution that already **finished** with `pending_verification` will return the same output every time it is re-read. Only an execution that was **still running** at the 25-second timeout can produce new information this way.

**Optional read-only verification (designed, not built).** A separate Make scenario, **"NRR 13V — Sent Items verification"**:
- **Input:** `{ request_id, mailbox, candidate_provider_message_id, candidate_internet_message_id }`. The candidates are stored from the uncertain answer (`nrr_reply_dispatches.candidate_*`).
- **What it does:** with `Prefer: IdType="ImmutableId"`, `GET /users/{mailbox}/messages/{candidate_provider_message_id}?$select=id,internetMessageId,isDraft,sentDateTime,parentFolderId`. If that isn't found, `GET /users/{mailbox}/mailFolders/SentItems/messages?$filter=internetMessageId eq '{candidate_internet_message_id}'`.
- **Output:** `{ request_id, status: "found_sent"|"not_found", provider_message_id, internet_message_id, sent_at }`.
- **Rules:** it must have no send, reply or create modules.

If you want it, NRR would call it in place of re-reading the execution, using the same `nrr_reply_recheck_result` checks. **Not implemented**, because it needs a new scenario.

**`duplicate_request`** is now **uncertain**, never "definitely not sent". Make should replay the first run's stored result (see the Make actions).

## 2. NRR 07: 50-message batches and personalisation

- **Batch size:** NRR never sends more than **50** messages in one request (`NRR07_MAX_BATCH`), whatever `NRR_SMS_BATCH_SIZE` says. The default is now **10**; the maximum accepted is 50.
- **Splitting a large audience:**
  - The database prepares one batch per run, with a unique `batch_id` and `request_id`, and a unique (campaign, customer) row, so a recipient can't appear twice or overlap.
  - Eligibility, fingerprint, quiet hours, the device check and plan limits are rechecked before **every** batch.
  - Each recipient's result is recorded separately; a batch is never assumed to have fully succeeded.
- **Allowances across batches:** the plan-limit guard checks Textbee usage for **each live message**. Splitting can't exceed the allowance (SQL test: a third batch is refused after the daily limit of 3 is used up).
- **Per-message fields on campaign texts:** `personalisation_json`, `body_core`, `kind: "campaign"`, `conversation_id: null`, `reference_id`.
  - The `message` is the exact text the dashboard rendered and checked.
  - A recipient whose verified details can't be loaded stops the batch before submission: "local:missing_personalisation".
- **`make_limit`:** recorded as "refused before sending", with the explanation: "NRR 07 refused the batch: it allows at most 50 texts per request. Nothing was sent. Lower NRR_SMS_BATCH_SIZE and run the next batch."

**Timeout analysis.**
- NRR waits **30 seconds** for NRR 07's webhook response. NRR 07 calls Textbee once per message, one after another.
- If a Textbee call takes 1–2 seconds, a 50-message batch takes 50–100 seconds: NRR would record the **whole batch as uncertain** (paused, never resent).
- **Safe size with the current synchronous design: 10** (the default). Up to about 15 if Textbee is consistently under 1.5 seconds.
- To use 50, NRR 07 would need an asynchronous design:
  1. it answers at once with `status: "accepted_for_processing"` (NRR records this as uncertain/pending);
  2. it then posts one result per message to an NRR callback.

  That callback isn't built. Keep batches at 10 for the pilot.

## 3. NRR 12: the current flat output

`parseNrr12Flat` (`src/lib/live/nrr12.ts`) reads the scenario's **current separate outputs**. `parseNrr12Any` accepts either those or the proposed `report_json`.

The whole report is refused if it has any of:
- a different `request_id` or `client_id`;
- `automatic_action_allowed: true`;
- `sent_count` other than 0, or `success: false`;
- a non-integer or negative count;
- a non-integer `*_minor` / `*_pence` amount in `financial_summary`, or a non-integer `financial_value_minor` on any opportunity.

Opportunities without a valid `opportunity_id`, UUID `customer_id` or type are dropped and counted.

The result is labelled "simulation (fictional fixtures; not your records)" unless `simulation_mode` is `false`. It is **never written** to opportunity, campaign or revenue records and can't affect dispatch. The dashboard scanner stays authoritative. **No Make change is required.**

## 4. Brevo: full campaign personalisation

**The limitation (from the Brevo architecture as this codebase uses it; Brevo's documentation site wasn't reachable from the build environment to re-check):**
- A Brevo campaign personalises per recipient only through contact attributes, such as `{{ contact.LAST_SERVICE }}`.
- A Brevo account has **one contact per email address**, and Nexai clients share one account. The same person can be a customer of two clients.
- So any shared attribute would be overwritten by, or leak into, another client's campaign. There is no safe isolation, so NRR never writes history attributes.

**What is implemented (off by default):** individually personalised campaign emails (`src/lib/campaigns/individual-email.ts`, `src/lib/actions/individual-email.ts`, migration `20261225120000`).
- **Delivery mode per email campaign:**
  - `brevo_campaign` (unchanged; first name only);
  - `individual_personalised`.
- **Approval:** an owner or admin approves the exact individual send for the recipient count shown. This creates a **snapshot**: one row per recipient, from the current final-recipient rules (eligibility, suppression, protections, cooldowns, personalisation).
- **Send (owner/admin, batches of 10):**
  1. Each recipient is re-checked at claim time. Anyone no longer allowed, for example after an opt-out, is **withdrawn** with the reason.
  2. Each email is rendered from **that client's** verified facts.
  3. It is sent once through Brevo transactional (`POST /v3/smtp/email`, one recipient, full text and escaped HTML, header `X-NRR-Request-Id`, tags `nrr-campaign` and `nrr-individual`, `List-Unsubscribe: <https://…/api/unsubscribe/<token>>, <mailto:reply-to?subject=unsubscribe>`, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`).
  4. An accepted email without a `messageId` is **uncertain** (never resent; an owner reconciles it).
- **Preview = send.** The preview page renders with the same function as the send: subject, body and unsubscribe line. The send records the SHA-256 of the exact text.
- **Isolation:** no Brevo contact attributes are written. The same email address at two clients gives two separate rows and two separate renders. Tested in SQL and in unit tests.
- **Kept:**
  - eligibility, suppression and cooldowns (touches recorded per recipient);
  - campaign attribution (`email_campaign` touches);
  - reply routing (the campaign's reply-to address, so NRR 06 captures replies);
  - the emergency stop (`campaign_email` pause).
- **Cost:** shown before approval ("N recipients = N individual emails"). Each is one Brevo transactional email.
- **Switches:** `NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED`, the database `personal_email_config.enabled`, and no `campaign_email` pause. All are off.

**Limitations:**
- Brevo transactional mail has no Brevo-managed unsubscribe link. **Superseded in the commissioning stage:** every email now carries its own signed unsubscribe link and RFC 8058 one-click header (`/u/<token>`, `/api/unsubscribe/<token>`); unsubscribing suppresses the address immediately, for that client only. The reply option ("UNSUBSCRIBE") and the mailto header remain as additional ways. See `docs/commissioning/03-unsubscribe-and-nrr07.md`.
- Brevo campaign reports don't include transactional sends. Results are in NRR (per-recipient rows) and in Brevo's transactional logs.
- Untested live: Brevo transactional limits and deliverability for marketing volume; the exact `List-Unsubscribe` handling by mail providers.
- A Brevo-campaign body that uses history tokens is still blocked (only the first-name token is allowed there).

## 5. Atlas endpoints

| Endpoint | Auth | Returns |
|---|---|---|
| `POST /api/atlas/customer-intelligence` | `Bearer {{intelligence_token}}` + `{ request_id }` | customers and opportunities slice |
| `POST /api/atlas/campaign-intelligence` | same | campaigns and leads slice |
| `POST /api/atlas/revenue-performance` | same | revenue slice (integer pence, kinds kept apart) |
| `POST /api/atlas/operational-intelligence` | same | operations slice |
| `POST /api/atlas/conversation-context` | same (conversation_assist run token) | one conversation's context |

- **Token use (verified in SQL and unit tests):**
  - **A token is not consumed by use.** All four specialists (and repeat calls) work with the same token during one run, for example a morning briefing.
  - It stops working when the run finishes or after **15 minutes** (10 for conversation_assist).
  - Its scope is that one request's facts snapshot, and each specialist receives only its own slice.
  - Rate limit: 30 calls per minute per request id, per server instance.
  - Replays within the window return the same snapshot; nothing can be changed through these endpoints.
- **Off by default:** every endpoint answers 404 unless `NRR_ATLAS_ENDPOINTS_ENABLED=true` and `NRR_ATLAS_TOOLS_DB_SECRET` are set. **Keep them off on Preview.**
- **Preview and production data.** The Preview deployment probably uses the same Supabase project as Production; this couldn't be checked from here. If so, enabling the endpoints on Preview would expose production data to Make.
  - Enable them on Preview only if Preview points at a separate, non-production Supabase project.
  - Otherwise test Atlas end-to-end against the local demo, or Production once approved.
- **Stable URL:**
  - Vercel gives each branch a stable "branch URL" (Vercel → project nexai-revenue-recovery → the branch's deployment → Domains). It follows the latest deployment of `claude/nrr-multichannel-foundations`. Because the name is long, Vercel shortens it with a hash, so **copy the exact domain from Vercel** rather than building it.
  - Better: assign a custom domain to the branch (Vercel → Settings → Domains → Git branch).
  - Don't use commit-specific URLs: they change on every push.
- **Deployment protection:** if Vercel Authentication protects Previews, Make's calls get a Vercel login response, not NRR. Use Vercel's "Protection Bypass for Automation": Make sends header `x-vercel-protection-bypass: <secret>`. Store the secret in Make only.

## 6. NRR 06: immutable message ids

| Case | Dashboard behaviour |
|---|---|
| Valid immutable id in `X-NRR-Microsoft-Message-Id` | Stored (fills blanks only); live replies thread to it |
| Missing id | No id stored. A live reply is **refused** ("The original email's provider message id is missing, so this reply can't be threaded. It was not sent."), and the composer explains it in advance. Never a new email. |
| Original moved between folders | Immutable ids survive moves. A regular REST id may not: NRR 13 then answers `original_not_found` and nothing is sent |
| Emails captured before immutable ids | Their stored id may be a regular REST id. It works while the message stays in place. If it fails, `original_not_found` means nothing is sent |
| Duplicate capture | Same `message_key`: answered `duplicate`; ids only fill blanks, never overwrite |
| Original deleted | `original_not_found`, nothing sent; the reply can be simulated and answered from Outlook |

Untested live: whether Graph accepts an older REST id under `Prefer: IdType="ImmutableId"`. NRR's behaviour is safe either way.

## 7. Integration Control Centre

- **Cards added:**
  - Brevo personalised campaign emails;
  - SMS delivery callbacks;
  - inbound SMS privacy verification;
  - follow-up workers;
  - opportunity scanning;
  - client handovers;
  - personalisation.
- **"Ready" now reads "Configured, not verified".** A card turns green ("Verified, last 24 h") only after a recorded successful check, and red if a later check failed.
- Each card lists "Action required". Emergency stops and pauses are unchanged.

## 8. Tests

| Check | Result |
|---|---|
| Database suites | 31/31 (new pilot suite: 42 checks) |
| Rollback rehearsal | 21 rollbacks OK |
| Concurrency | 8/8 (new: individual claims; simultaneous late confirmations) |
| Unit tests | 1,263 passed (22 new) |
| Production build | succeeds |
| Unit tests (after a config test update) | 1,263 passed |
| Local integration (adapters → local database) | 3/3 |
| Browser, production build, desktop + iPhone 13 | pilot 16/16, alignment 28/28, control centre 18/18, Build 3 regression 39/39 |

## 9. Controlled pilot checklist

1. Back up the shared database.
2. Apply the eight migrations in order.
3. Confirm NRR 06 still captures a fictional reply.
4. Set the integration secret's hash and run `scripts/db/live-integration-grant-service-functions.sql`.
5. Set `NRR_INTERNAL_API_SECRET`, `MAKE_API_ZONE`, `MAKE_API_TOKEN`, `NRR_M365_MAILBOX`, and leave `NRR13_SCENARIO_ID` at its default of 9340458.
6. In the control centre, run the connection tests (all read-only).
7. Make the NRR 13 changes and test them with fictional inputs in simulation.
8. Activate NRR 13 with its live lock still on, and send one simulated request. Expect `simulated`.
9. Set `NRR_M365_REPLIES_ENABLED=true`, turn on the database switch (`reply_send_config.enabled`, `email_enabled`), and remove the NRR 13 live lock.
10. Reply once to an **internal test mailbox**. Check Sent Items, the dashboard status, `provider_message_id` and `internet_message_id`.
11. Force a delayed case in Make (for example a deliberate wait in a test copy). Confirm the reply is uncertain, then confirmed by the recheck, or reconciled by an owner. Confirm nothing is sent twice.
12. SMS:
    1. enter the Textbee plan limits and the device id;
    2. press "Recheck phone" (NRR 09C);
    3. reply once to an internal number;
    4. then a 3-recipient internal campaign at batch size 10.
13. Personalised email:
    1. switch one internal-only campaign to individual mode;
    2. approve it;
    3. set `NRR_PERSONALISED_CAMPAIGN_EMAIL_ENABLED` and the database switch;
    4. send one batch to internal addresses, and check Brevo's transactional log and the reply routing.
14. Atlas: use a non-production Preview, or Production after approval. Enable the endpoints, then test a morning briefing (four specialists, one token).
15. Follow-ups, push and handovers, one at a time. Automatic follow-up mode last.
16. At any point, Control centre → Pause everything stops every send. Capture continues.
