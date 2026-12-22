# Unsubscribe for personalised Brevo emails, and NRR 07 compatibility

## 1. Unsubscribe: what changed

**Before:** each individually personalised campaign email (and each follow-up email) said "reply with UNSUBSCRIBE" and carried a `mailto:` List-Unsubscribe header. There was no link.

**Now:**

| Part | Behaviour |
| --- | --- |
| **Recipient-specific link** | Every email gets its own link, `https://<NRR_PUBLIC_BASE_URL>/u/<token>`. The token names exactly one send (campaign send row, or follow-up attempt) and is signed with HMAC-SHA256 using `NRR_UNSUBSCRIBE_SECRET`. It can't be guessed or edited to reach another customer or another client. |
| **Footer** | "You're receiving this because you're a customer of {business}. To stop these emails, unsubscribe here: {link} (or reply with UNSUBSCRIBE)." In the HTML version the URL is a real link. **The reply option is kept**: NRR 06 and NRR 04 still record a reply-based opt-out. |
| **Headers** | `List-Unsubscribe: <https://…/api/unsubscribe/<token>>, <mailto:reply-to?subject=unsubscribe>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058 one-click, as mailbox providers expect). |
| **Opening the link** | A public page (no sign-in) asks "Unsubscribe from {business} emails?" with one button. **Opening it changes nothing**, so link scanners and prefetchers can't unsubscribe anyone. The page doesn't show the email address. |
| **The button / one-click POST** | `POST /api/unsubscribe/<token>` suppresses that email address **immediately**, for **that client only** (channel `email`, reason `unsubscribed`). The action is audited. Repeat clicks are harmless. A GET is refused. A tampered or unknown link does nothing. |
| **Effect** | The suppression removes the customer from every future campaign audience of that client, at once. The database's final-recipient check enforces this, and so does the pre-send check of the individual batch. Other clients' customers with the same email address are untouched. |
| **No link, no email** | Personalised campaign sending refuses to start without `NRR_PUBLIC_BASE_URL` (https) and `NRR_UNSUBSCRIBE_SECRET`. A follow-up email step is **held** with that reason, never sent without a link. The Campaign Studio card and the Integration Control Centre list both settings as outstanding. |
| **Bulk Brevo campaigns** (NRR 03 → Brevo) | These use Brevo's own unsubscribe. The dashboard now **refuses to approve or send a Brevo draft whose HTML has no `{{ unsubscribe }}` tag**, or when Brevo returns no HTML to check. NRR 03 must put the tag in an `<a href>`. |

**Database:** one secret-gated function, `nrr_unsubscribe`, in the unapplied migration 20261225120000. It has a rollback, is closed to API roles until the grant script, and is in the grant script.

**Tests:**
- SQL, 10 checks: secret, closed by default, viewing changes nothing, one-click suppresses immediately for one client only, idempotent, audience exclusion, audit, unknown references, unknown kind.
- Unit, 3 groups: signing and tampering, configuration, headers, footer and HTML link; plus follow-up "no link → held".
- Browser end-to-end on the local production build, 12 checks, all passed:
  - confirmation without sign-in;
  - viewing changes nothing;
  - the button unsubscribes;
  - suppression for one client only;
  - tampered link refused;
  - one-click 200, unknown 404;
  - GET does nothing (refused by the proxy with 401, before the route; the route itself answers 405);
  - unconfirmed POST 400;
  - audit;
  - mobile layout.

### Provider requirements: NOT verified against current documentation

developers.brevo.com and help.brevo.com are not reachable from this environment's network, so the requirements could not be checked against the live pages. What the implementation follows, from general knowledge:

- **Brevo:** marketing emails need a working unsubscribe link, and this includes marketing content sent as transactional. Custom headers go in `headers` on `POST /v3/smtp/email`.
- **Gmail and Yahoo bulk-sender rules:** one-click unsubscribe (RFC 8058 `List-Unsubscribe-Post`) for marketing mail, honoured within two days. NRR honours it immediately.
- **UK PECR / ICO:** every marketing message needs a simple, free way to opt out.

**ChatGPT to confirm** against current Brevo documentation:

1. A custom `List-Unsubscribe` / `List-Unsubscribe-Post` passed in `headers` on transactional sends is delivered unchanged, and Brevo doesn't add a conflicting header of its own.
2. Brevo accepts NRR's own unsubscribe page in place of Brevo's for transactional marketing.
3. The exact bulk-campaign tag: `{{ unsubscribe }}` is what the dashboard checks for, and the legacy `[UNSUBSCRIBE]` is also accepted.

### Existing opt-outs held in Brevo: now enforced at send time (staging stage)

For the pilot, only individually personalised emails are used. Before any of them is sent, NRR applies **every** existing opt-out:

1. **NRR's own**, in the database at claim time, recipient by recipient:
   - active email or all-channel suppressions: imported opt-outs, manual, reply "UNSUBSCRIBE", the unsubscribe link, SMS STOP for all channels;
   - contacts marked as having opted out;
   - ineligible or unverified eligibility;
   - protections and cooldowns.
2. **Brevo's transactional blocklist:** read in full before the batch is claimed. If it can't be read, **nothing is sent**.
3. **Brevo's marketing unsubscribe flag** (`emailBlacklisted`, for example from an earlier bulk campaign): looked up per recipient just before sending. If it is set, the recipient is withdrawn and never sent. If the lookup fails, the recipient goes **back into the queue**, not sent.

Brevo's flags are account-wide, so they are honoured for every client. That is safe over-suppression. NRR does not turn them into client suppressions, because it can't tell which client the opt-out came from. They appear as withdrawn, with the reason, in the batch result.

**Tests:**
- unit tests for both lookups (paging, 404, errors, malformed answers);
- SQL: a released recipient returns to the queue and is claimed again, with the same request id.

**Still to test against Brevo itself** (item 7, from staging with internal addresses only): see `docs/staging/README.md` §E.

## 2. NRR 07: individual Textbee ids, uncertain outcomes and lookup time

| Item | Dashboard behaviour | Compatible? |
| --- | --- | --- |
| Per-recipient results | NRR reads `messages[]` with `customer_id`, `phone_number`, `status`, `provider_message_id`, and matches **our** message by customer id plus phone, never by position. Unmatched, duplicate or conflicting entries are recorded and never applied. | yes: NRR 07 must keep these exact keys |
| Accepted **with** its Textbee id | Message `accepted`, Textbee id stored. Delivery receipts (NRR 09) reconcile by that id. | yes |
| Accepted **without** an id (lookup failed or slow) | **Changed in this stage:** the message is `uncertain`, not accepted. The batch and campaign become uncertain and pause; the message is never resent; reconcile on the phone. | yes: the safe interpretation |
| Batch "accepted" with no per-recipient list | **Changed:** every recipient is `uncertain` (previously all were accepted on the count). | yes |
| Rejected or failed per recipient | Recorded. Released only if nothing at all was sent. | yes |
| `make_limit` | Rejected before sending; recipients released. | yes |
| Lookup time | **Changed:** NRR now waits **55 s** for NRR 07 (previously 30 s). The pages and worker that call NRR 07 allow 90 s (`maxDuration = 90`). A later answer is recorded as uncertain, never resent. | yes: NRR 07 should answer within about 45 s for 10 recipients |
| One-to-one SMS replies and follow-up SMS (`nrr07-single`) | Accepted without a provider id is already uncertain. Same 55 s wait. | yes |
| Pilot batch size | Default **10** (`NRR_SMS_BATCH_SIZE` unset). The code allows up to 50, so **leave it unset, or set it to 10 or lower, for the pilot.** NRR 07's own `make_limit` still applies. | yes |

**Tests:**
- SQL: accepted with id → accepted; without → uncertain; bare batch "accepted" → uncertain. The SMS foundations suite was updated to send ids.
- The existing unit tests for parsing, matching, `make_limit` and uncertain all pass.

**Not verified:** real NRR 07 timings with the Textbee lookup. ChatGPT to measure one fictional 10-recipient simulation in Make and report the duration.
