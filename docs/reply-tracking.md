# Automatic campaign reply tracking (NRR 06 capture, NRR 04 classification)

**Status (6 Dec 2026):**
- **Migration applied to live Supabase** as `20261210120000_nrr_reply_routing`.
  - A snapshot backup was taken first: `nrr_backup_20261206b` (`nrr_campaigns`, `nrr_inbound_messages`).
  - All existing data was verified unchanged.
- **Capture is still OFF:** no secret is stored, `enabled = false`, the machine functions are closed to every API role, and `NRR_INBOUND_REPLIES_ENABLED` is not set.
- The activation SQL has **not** been run.
- Make.com, Brevo and Production are unchanged.

## How it fits the existing system

Nothing is duplicated. The Phase 4 reply system is reused and extended:

| Existing (reused) | Added |
|---|---|
| `nrr_inbound_messages`: original captured reply, minimised; Message-ID key; unmatched queue; retention purge | `mailbox_id`, `routing_warning` columns |
| `nrr_capture_inbound_reply` (secret-gated, disabled by default) | routes by **mailbox token** + **campaign reference** within that client |
| `POST /api/inbound/reply`: HMAC-signed, replay-protected, minimisation, auto-reply filter | recipients/route token, campaign reference, NRR 04 input in the response |
| `nrr_replies`: the leads in Replies & Leads (`source = 'inbox'`, `inbound_message_id`) | `POST /api/inbound/classification` creates the lead from NRR 04's result |
| Replies & Leads: captured-reply queue, unsubscribe flag, "record suppression" | admins assign unmatched replies; routing reasons shown |
| `nrr_campaigns` | `reply_ref`: a random reference shown as `NRR-xxxxxxxxxxxx` in Campaign Studio |
| — | `nrr_reply_mailboxes`: each client's registered reply mailboxes |
| — | `POST /api/inbound/pending`: retry list after failures |

**Flow:**
1. The customer replies to the client's mailbox, e.g. `replies@clientdomain.co.uk`. The client receives the reply normally.
2. With the client's permission, the mailbox forwards a copy to its secret forwarding address, `replies+<route token>@<capture domain>`.
3. NRR 06 posts the copy to `/api/inbound/reply`.
   - NRR stores the minimised original first: the customer's new words, with quoted history, signatures, email addresses, phone numbers and postcodes removed. The sender's address is used only for matching and is stored as a hash.
   - NRR then routes the message.
4. If it was routed, NRR 06 sends the returned `analysis_input` to NRR 04 (unchanged contract), then posts NRR 04's result to `/api/inbound/classification`.
5. The reply appears in **Replies & Leads** under the right client, campaign and customer:
   - with its AI category and lead status "Awaiting review";
   - unsubscribes and complaints are flagged for the human suppression step.
6. **Nothing replies to, emails, schedules, suppresses or changes the eligibility of anyone. The client handles every conversation personally.**

## Routing rules (cannot be steered by a client name or ID)

1. **Client:**
   - **Only from the route token** of an **active** registered mailbox (128-bit random). Client names, client IDs or campaign UUIDs in the payload are ignored.
   - The client's registered reply address must also appear among the forwarded copy's original To/Cc/Delivered-To. So knowing a forwarding address alone isn't enough to inject messages.
2. **Campaign:**
   - **The reference** `NRR-<12 hex>` found in the subject, References/In-Reply-To headers or the quoted original. It is accepted **only if the campaign belongs to that client**; another client's reference is ignored and flagged.
   - **Otherwise the subject**, "Re: <subject>", if it matches exactly one of that client's campaigns with a Brevo draft.
3. **Customer:** the sender's address, **within that client only**.
4. **Anything else** is stored as **unmatched**: only owners/admins can see it in Replies & Leads, and they can assign or dismiss it. The `routing_warning` values are:
   - `no_route`: no token was found;
   - `unknown_mailbox`: the token doesn't match a registered mailbox;
   - `retired_mailbox`: the mailbox has been retired;
   - `recipient_mismatch`: a valid token, but the client's mailbox was not among the original recipients.

   A **paused** mailbox stores nothing; its messages return `mailbox_paused`.

**Deduplication:**
- **Captures:** `sha256(provider + "\n" + normalised Message-ID)` is unique. The Message-ID is trimmed, lower-cased and stripped of its surrounding `<` `>`, so `<a@b>` and `a@b` are the same message. `provider` must be the **same constant** in every scenario that posts the same mailbox (the live scenario and any recovery run), or the copies won't deduplicate. The key is global, not per client. A repeat returns `duplicate` with the original ID, and with its `analysis_input` while it is still waiting.
- **Classifications:** exactly one lead per message. A repeat returns `duplicate` with the existing `reply_id`.

## Authentication (all three endpoints)

| Requirement | Value |
|---|---|
| Method / content type | `POST`, `Content-Type: application/json` |
| Enabled | `NRR_INBOUND_REPLIES_ENABLED=true` on the deployment (otherwise **404** `disabled`) |
| `x-nrr-timestamp` | Unix time in seconds; must be within **±300 s** of the server time |
| `x-nrr-signature` | `v1=` + hex **HMAC-SHA256** of `"<timestamp>.<raw request body>"`, keyed with `NRR_INBOUND_SIGNING_SECRET` |
| Body | at most 256 KB; the signature covers the **exact bytes** sent |
| Database | the server also presents `NRR_INBOUND_DB_SECRET`, whose SHA-256 is stored in the database; capture must be enabled there. It is **never given to Make.com** and must differ from the signing secret (otherwise **503** `not_configured`) |
| Vercel Preview | if Deployment Protection is on for Preview, Vercel answers **401** before the app runs; Make would need Vercel's "Protection Bypass for Automation" header `x-vercel-protection-bypass` (a Vercel setting; not changed) |

**In Make.com:**
1. Build the body once with **Create JSON**.
2. Use that exact text for both the signature and the HTTP module's raw body.
3. Set `timestamp = formatDate(now; "X")`.
4. Set `signature = "v1=" + sha256(timestamp + "." + body; "hex"; SIGNING_SECRET)` (Make's `sha256` with a key is HMAC).
5. Store the secret in a Make **keychain or data store**, never in a module's visible text.

**Responses** are JSON `{ "ok": boolean, "status": "<outcome>", ... }`. They contain no sender address or personal data beyond the minimised reply text that NRR 04 needs.

**Common errors:**
- `401 unauthenticated`: bad or missing signature, or a stale timestamp;
- `404 disabled`;
- `413 too_large`;
- `400 bad_request`;
- `503 not_configured`: server secrets are missing, shorter than 32 characters, or identical;
- `503 refused_by_database`: capture is disabled, or the secret doesn't match;
- `500 error`.

**Retries:** retry 5xx responses and network errors with backoff. Don't retry 4xx except `409` after fixing the cause.

## 1. `POST /api/inbound/reply` (NRR 06: capture)

**Request:**

```json
{
  "provider": "make-gmail",
  "message_id": "<CAF1234abc@mail.gmail.com>",
  "received_at": "2026-12-06T11:58:00Z",
  "from": "Alex Customer <alex@customer.example>",
  "subject": "Re: Time for your boiler service",
  "recipients": [
    "Example Plumbing <replies@exampleplumbing.co.uk>",
    "replies+0123456789abcdef0123456789abcdef@capture.nexai.example"
  ],
  "text": "Yes please, can you quote?\n\nOn Mon, 1 Dec Example Plumbing wrote:\n> ...\n> Ref: NRR-a1b2c3d4e5f6",
  "html": "<optional; used only when text is missing>",
  "headers": { "References": "<...>", "In-Reply-To": "<...>", "Auto-Submitted": "no" },
  "route_token": "optional: 32 hex, if NRR 06 extracts it itself",
  "campaign_ref": "optional: NRR-a1b2c3d4e5f6, if NRR 06 extracts it itself"
}
```

**Fields:**
- **Required:** `provider` (`[a-z0-9_-]`, at most 40 characters), `message_id` (the Message-ID header, with or without `<>`), `received_at` (ISO 8601), and `text` or `html`.
- **Headers (Microsoft 365):** a mailbox redirect keeps the client's address in To/Cc, so the `+token` capture address survives only in envelope headers (`X-MS-Exchange-Organization-OriginalEnvelopeRecipients`, `Received … for <…>`, and `Delivered-To` / `X-Original-To` elsewhere). Pass the message's **internet headers** as `headers`, either as an object or as Graph's `internetMessageHeaders` list of `{ "name", "value" }`. The token is read from those envelope headers and from `recipients`, never from the body, Subject or Reply-To.
- **Recipients:** send the original **To, Cc and Delivered-To / X-Original-To** values. The route token is read from the capture address there; set `NRR_REPLY_CAPTURE_ADDRESS` on the server. The client's registered mailbox must appear there too.
- **Full text:** send the **full** text, including the quoted original. NRR finds the `NRR-…` reference in it, then keeps only the customer's new words.
- **Auto-replies and bounces** are ignored, and nothing is stored.

**Response 200 (captured and routed):**

```json
{
  "ok": true, "status": "captured", "id": "6c1e…uuid", "message_key": "9f86d0…64 hex",
  "needs_analysis": true,
  "analysis_input": {
    "business_name": "Example Plumbing", "campaign_name": "Winter boiler service",
    "target_segment": "Past boiler service customers",
    "reply_text": "Yes please, can you quote?", "test_mode": true
  },
  "routing": { "client_matched": true, "campaign_match": "reference", "customer_match": "sender_email", "warning": null }
}
```

**Other outcomes:**
- **Unrouted:** `"needs_analysis": false`, no `analysis_input`, and `routing.warning` gives the reason. It is waiting for an admin.
- **Duplicate:** `200 { "status": "duplicate", "id", "message_key", "needs_analysis", "analysis_input"? }`.
- **Not stored:**
  - `202 { "status": "mailbox_paused" }`;
  - `202 { "status": "ignored", "reason": "automated" | "empty" }`;
  - `422 contains_contact_details`: minimisation left an address in the text.

## 2. `POST /api/inbound/classification` (NRR 04 result: save the lead)

**Request:** pass `id` and `message_key` from step 1 unchanged, with NRR 04's output as `analysis`.

```json
{
  "inbound_message_id": "6c1e…uuid",
  "message_key": "9f86d0…64 hex",
  "analysis": {
    "category": "interested",
    "summary": "Wants a quote for a winter boiler service.",
    "recommended_action": "Call the customer to arrange a quote.",
    "requires_human": true,
    "stop_followups": true,
    "warnings": []
  }
}
```

**Validation:**
- `category` is one of `interested | question | not_interested | unsubscribe | complaint | other`. Case and spelling are normalised, e.g. "Not Interested".
- `requires_human` and `stop_followups` **must be `true`**. Otherwise the result is refused, nothing is saved, and the message stays waiting for a retry.
- `summary` and `recommended_action` must be at most 2,000 characters; there are at most 20 warnings.

**Response 200:**

```json
{ "ok": true, "status": "saved", "reply_id": "a4d2…uuid", "category": "unsubscribe",
  "contact_linked": true, "campaign_linked": true, "suppression_review": true }
```

**Other outcomes:**
- `200 { "status": "duplicate", "reply_id" }`: already saved.
- `404 unknown_message`: the ID and `message_key` don't belong together.
- `409 not_routed`: unmatched; an admin must assign it first.
- `409 dismissed`.
- `409 text_deleted`: retention ended.
- `422 invalid_classification`: unsafe or invalid; it includes `reason` / `missing`.

`suppression_review: true` (for unsubscribe or complaint) means a person must record the suppression in Replies & Leads. **NRR never suppresses automatically.**

## 3. `POST /api/inbound/pending` (retry list)

**Request:** `{ "limit": 20, "min_age_seconds": 300 }`. Both are optional; `limit` is 1–100 and `min_age_seconds` is 0–86,400.

**Response 200:**

```json
{ "ok": true, "status": "ok", "messages": [
  { "inbound_message_id": "6c1e…", "message_key": "9f86…", "received_at": "2026-12-06T11:58:00Z",
    "analysis_input": { "business_name": "…", "campaign_name": "…", "reply_text": "…", "test_mode": true } } ] }
```

The list contains only **routed** messages captured at least `min_age_seconds` ago that have no lead yet.

## Make.com relay (what Make calls)

Make can't hold the HMAC signing secret, so it calls two fixed relay routes with a separate API key. The server checks the key, signs the **exact raw body it received** (never re-serialised) with `NRR_INBOUND_SIGNING_SECRET`, and passes it to the handler above. Everything in sections 1 and 2 (switch, signature and timestamp check, validation, database secret and safeguards, responses) applies unchanged. There is no general-purpose signing route, and the direct routes still require a signature.

| | Value |
|---|---|
| Capture | `POST https://<deployment>/api/inbound/relay/reply` with the section 1 body, giving the section 1 responses |
| Classification | `POST https://<deployment>/api/inbound/relay/classification` with the section 2 body, giving the section 2 responses |
| Credential | header `x-nrr-relay-key: <NRR_RELAY_API_KEY>`. Only this header is accepted, not `Authorization` and not the query string. The key is `randomBytes(32)` (43 base64url characters), stored in Vercel as Sensitive, and must differ from both server secrets |
| Content type | `application/json`, body at most 256 KB |
| Relay-only errors | `401 unauthenticated` (key missing or wrong; checked before the body is read), `413 too_large`, `503 not_configured` (key unset, too short, reused, or signing secret missing) |
| While capture is off | a correct key gives `404 {"ok":false,"status":"disabled"}` and nothing is read or written. Use this to test the Make connection safely |
| Vercel Preview protection | if Preview has Vercel Authentication on, also send `x-vercel-protection-bypass: <Protection Bypass for Automation secret>` |

**Make HTTP module:** use **HTTP > Make an API Key Auth request**, with a keychain of type API Key: Key = the relay key, placement = Header, parameter name = `x-nrr-relay-key`. Method POST, body type Raw, content type JSON (application/json), request content = the JSON built by a **Create JSON** module, Parse response = Yes. The key stays in the keychain and never appears in module text or execution logs.

## What Maia needs to build

**NRR 06 (new scenario):**
1. **Trigger:** a new email in the central capture mailbox.
2. **Build the capture body:**
   - `provider` is a fixed slug, e.g. `make-gmail`;
   - `message_id`, `received_at`, `from`, `subject`;
   - `recipients`: To, Cc, Delivered-To / X-Original-To;
   - `text` (or `html`), and `headers` (References, In-Reply-To, Auto-Submitted, Precedence).
3. `POST /api/inbound/relay/reply` with the relay key header (no signing in Make).
4. **If `needs_analysis`:**
   1. Call **NRR 04's existing webhook** with `analysis_input` as the body. The contract is unchanged: `business_name`, `campaign_name`, `reply_text`, `target_segment`, `test_mode`.
   2. `POST /api/inbound/relay/classification` (relay key header) with `inbound_message_id`, `message_key` and NRR 04's JSON as `analysis`.
5. **On a 5xx or network error,** retry with backoff.
6. **Never reply to the customer**, forward elsewhere, or send anything.

**Recovery (a small scheduled scenario, e.g. every 15 minutes):** `POST /api/inbound/pending` still needs a signature, and there is no relay route for it yet. A Duplicate capture response carries `analysis_input` while the message is still waiting, so re-running a capture also recovers it. For the full list, for each message call NRR 04 and post the classification. Duplicates are safe.

**NRR 04 itself needs no change** if NRR 06 orchestrates as above. If Maia prefers NRR 04 to post back itself, add a final HTTP module to NRR 04 that signs and posts step 2 above. NRR 04 must then also receive `inbound_message_id` and `message_key` (pass them through). The dashboard's existing manual "Analyse" path still works for anything left waiting.

## Keeping the campaign identifier through a forwarded reply

Each campaign has a random reply reference, `NRR-<12 hex>`, shown in Campaign Studio. NRR looks for it in this order. **Use at least the first two.**

1. **Plus-addressed Reply-To (most reliable):** set the campaign's Reply-To to `replies+nrr-<ref>@clientdomain.co.uk`.
   - **Why it works:** it survives even when the customer deletes the quoted text. When forwarded, it stays in the copy's original **To** header, which NRR 06 passes as `recipients`.
   - **The registered-mailbox check ignores the `+tag`,** so `replies+nrr-…@` counts as `replies@`.
   - **Needs plus addressing on the client's mailbox:**
     - Google Workspace: on by default.
     - Microsoft 365: on by default for most tenants, but an admin can turn it off.
     - Many cheap hosting mailboxes: not supported.
2. **Footer reference:** put `Ref: NRR-<ref>` in the email footer. Most replies quote the original, and NRR reads the reference **before** removing the quoted text.
3. **Subject tag (optional):** `… [NRR-<ref>]` survives "Re:" unless the customer edits the subject.
4. **Fallback:** an exact subject match ("Re: <subject>") among that client's campaigns with a Brevo draft, used only if exactly one matches.

**Not used:** `In-Reply-To` / `References` Message-IDs would be ideal, but NRR doesn't learn Brevo's per-recipient Message-IDs. That would need Brevo webhooks, which are out of scope.

**Not yet done:** none of the above is added to emails automatically yet. NRR 03 and Brevo are unchanged. The Reply-To and footer reference must be set when the campaign email is prepared, by hand in Brevo for now, or later by updating NRR 03 with the owner's approval.

## Limitations of mailbox forwarding (to plan for)

- **Use a rule that keeps the original headers:**
  - Google: mailbox forwarding or a filter that forwards. A confirmation code is sent to the capture mailbox, which someone must open once.
  - Microsoft 365: **Redirect**, not "Forward". "Forward" rewrites From and To, so customer matching and the recipient check fail.
  - Either way the client keeps the original.
- **Microsoft 365 blocks automatic external forwarding by default.** The client's admin must allow it for that mailbox (the outbound spam policy, or a remote domain rule).
- **Deliverability of the copy:** forwarded mail can fail SPF/DMARC at the capture mailbox. Allow-list the client mailboxes or the forwarding route there, and make sure NRR 06 also reads anything that lands in spam.
- **Wrong reply address:** a customer who replies to a different address (the sender address instead of Reply-To, or a personal staff address) isn't forwarded, so no copy is captured. Set Reply-To to the client mailbox on every campaign.
- **Different sender address:** a customer replying from an address other than the one in NRR is routed to the right client and campaign, but not linked to the customer. Staff can link them in Replies & Leads.
- **Not addressed to the registered mailbox:** if the forwarded copy doesn't show the registered mailbox in To, Cc or Delivered-To, it is kept **unmatched** (`recipient_mismatch`) for an admin. Shared aliases and groups need the actual registered address.
- **Text only:** attachments aren't captured, and HTML-only mail is converted to text. Keep request bodies under 256 KB; send text, not attachments.
- **Retention:** captured text is deleted after 30 days. The lead keeps the reply text.
- **Paperwork:** a data processing agreement with each client and a line in their privacy notice. Nexai processes their customers' replies, and a copy goes to Nexai.
- **Secrecy of the forwarding address:** anyone who knows it can send mail to the capture mailbox. The recipient check stops casual injection, and **New address** rotates the token if needed.

## Registering client mailboxes and forwarding addresses

1. **One-off setup:**
   - Create the central capture mailbox, e.g. `replies@capture.<nexai domain>`, which must support plus-addressing.
   - Set `NRR_REPLY_CAPTURE_ADDRESS` to it on the Vercel deployment.
   - Connect it to NRR 06.
2. **Per client** (owner/admin): open the client → **Campaign reply mailboxes** → **Add mailbox**. Enter a label and the client's reply address, e.g. `replies@clientdomain.co.uk`.
3. NRR generates a **secret forwarding address**, `replies+<32-hex token>@capture…`. Only owners/admins see it. Copy it.
4. **With the client's written permission,** set up a forwarding rule on their mailbox that **keeps** the original and forwards a copy to that address. Use a forward that keeps the original To header, such as Google Workspace or Microsoft 365 forwarding rules.
5. **Per campaign:** Campaign Studio shows the campaign's **Reply reference** (`NRR-…`). Include it in the email, for example in the footer, and use the client's mailbox as the Reply-To. Brevo and NRR 03 are not changed by this work; adding the reference and Reply-To is done when the email is prepared.
6. **Manage:**
   - **Pause** stores nothing while paused;
   - **Resume**;
   - **New address** retires the old token immediately, after which the client updates their rule;
   - **Retire** routes anything later forwarded to it to the unmatched queue.
   - One live registration is allowed per mailbox address.

## Controlled end-to-end test: activation and rollback (owner approval needed; not done)

**Shared database.** Preview and Production use the same Supabase project. Activation turns capture on for the database as a whole, but only the Preview server holds `NRR_INBOUND_DB_SECRET` (Production has no reply-tracking variables), and the machine functions refuse without it. The test uses a separate fictional client, so Nexai Digital's data is never touched. That client is visible in the Production dashboard too while the test runs, and clean-up removes it completely. Rehearse the whole sequence locally with `scripts/db/rehearse-reply-e2e.sh`.

**Done:** the migration was applied on 6 Dec 2026; the Preview variables `NRR_INBOUND_SIGNING_SECRET`, `NRR_INBOUND_DB_SECRET`, `NRR_REPLY_CAPTURE_ADDRESS` and `NRR_RELAY_API_KEY` are set; the relay and gateway were verified (404 `disabled`).

| # | Step | Where | Check |
|---|---|---|---|
| 0 | Run `scripts/db/reply-tracking-preflight.sql` (read-only) | Supabase SQL editor | `capture_enabled` false, no hash, no anon access, 0 mailboxes, 0 inbound |
| 1 | Seed the fictional fixtures: `scripts/db/e2e-reply-test-seed.sql` with two dedicated test inboxes | Supabase SQL editor | Returns the client, the `NRR-` campaign reference and the mailbox route token |
| 2 | Forward the test reply inbox to `replies+<route token>@<capture domain>` (the client page in Preview shows the address to owners) | Test reply inbox | The forwarding verification email lands in the capture mailbox. Don't process it with NRR 06 |
| 3 | Activate: `scripts/db/activate-reply-tracking.sql` with the DB secret's SHA-256 | Supabase SQL editor | Check row `t t t t t f` |
| 4 | Add `NRR_INBOUND_REPLIES_ENABLED=true`, **Preview only, scoped to branch `claude/phase-6-segmentation`**, then redeploy that Preview | Vercel | Relay with a valid key: no longer 404 `disabled` |
| 5 | **Stage A (no mailbox):** in Make, run NRR 06's relay module once with a hand-built fictional payload (route token, reference, test customer address) | Make, Run once | 200 `captured`, routed to the test client; NRR 04 analysis; 200 `saved`; lead in Replies & Leads (Preview) |
| 6 | **Stage B (real forwarding):** from the test customer inbox, reply to the test reply inbox with `Ref: NRR-…` (and, separately, to `reply inbox+nrr-<ref>`). Run NRR 06 **once** manually | Test inboxes, Make Run once | The same results; the routing shows `campaign_match: reference`, `customer_match: sender_email` |
| 7 | Edge cases: send the same message again (duplicate); a reply with no reference (campaign "none", still routed); an "unsubscribe" reply (lead flagged, suppression offered to a human, nothing suppressed); an out-of-office (ignored) | As step 6 | See the expected statuses above |
| 8 | **Rollback:** remove `NRR_INBOUND_REPLIES_ENABLED` (or set `false`) and redeploy Preview; run `scripts/db/deactivate-reply-tracking.sql`; remove the inbox forwarding rule | Vercel, Supabase, test inbox | Check row `f f f f f`; relay with a valid key: 404 `disabled` |
| 9 | Clean up: `scripts/db/e2e-reply-test-cleanup.sql` | Supabase SQL editor | `e2e_client` 0; other counts as in step 0 |

NRR 06 stays **inactive** in Make throughout (Run once only). No campaign is sent, and nothing replies to anyone.

**Gmail test replies straight to the watched Microsoft 365 inbox (no forwarding).** Seed with `<TEST_REPLY_INBOX>` = `info@nexai-digital.com` and `<TEST_CUSTOMER_INBOXES>` = the test Gmail addresses (they may already be Nexai Digital contacts; those records aren't touched). Each test Gmail account then writes to `info+<route token>@nexai-digital.com`, with `Ref: NRR-<reference>` in the body or the subject. The token is in the visible To header, so no envelope headers are needed. This requires Microsoft 365 plus addressing (on by default; check `Get-OrganizationConfig | Format-List DisablePlusAddressInRecipients` is `False`).

**The watched inbox is also a real business inbox.** Mail without a route token is answered `202 ignored` (`not_a_tracked_reply`) and **nothing is stored**. Ask Maia to add a Make filter before the gateway, so only messages whose To/Cc contains `info+` are sent at all.

**Monitoring on the dashboard (Replies & Leads, Preview):**
- **Refresh** (top right) re-reads the database. New leads and captured messages appear without a reload or deployment, and returning to the page in the app also shows the latest data.
- **Inbox leads** show the client, campaign, customer (name and address when the sender is one of the client's customers), email subject, received time, message, AI category and human-review status.
- **Captured replies awaiting review:**
  - routed replies show "Being classified" until NRR 04 saves the lead;
  - after 10 minutes they show "Automatic classification didn't complete: analyse it here", with **Analyse**.
- **Not matched to a client** (owners/admins): the reason, subject and message, with **Assign** / **Dismiss**.

**Emergency stop at any point:** step 8, in any order. Either half alone closes capture: without the Vercel flag the endpoints answer 404; without the database activation, every call is refused.

## Retention and privacy

- **Captured message text** is purged after `retention_days` (30 by default). The lead keeps the reply text in `nrr_replies`.
- **Logs** contain outcome codes only.
- **Client isolation:**
  - Captured messages, mailboxes and leads are visible only to staff with access to that client.
  - Unmatched messages are visible to owners/admins only.
  - Client deletion removes mailboxes and captured replies too.

## Tests

- **SQL (`scripts/db/nrr-reply-routing-test.sql`, 29 checks):**
  - reply references (automatic, immutable);
  - mailbox registration (owner/admin only, unique address, per-client visibility);
  - closed by default, and the secret plus enabling;
  - correct routing; another client's reference ignored; no cross-client customer match; subject matching within the client;
  - unknown, retired and recipient-mismatched messages left unmatched; paused stores nothing; rotation;
  - Message-ID duplicates; the retry list;
  - classification needs the ID plus the key; unsafe or invalid results refused; one lead per message; unmatched messages refused;
  - an unsubscribe is flagged without automatic suppression;
  - no cross-client visibility; client deletion with mailboxes.
  - The Phase 4 suite was updated to the new routing (40 checks).
- **App:**
  - `tests/reply-tracking.test.ts`: signatures, replay and disabled state for all endpoints; routing extraction; ignoring client names and IDs; duplicates; paused; validation; mapping of every refusal; retry and failure recovery.
  - `tests/reply-mailboxes.test.tsx`: actions and the card.
  - `tests/phase4-proxy.test.ts`: the new endpoints are reachable only when enabled.
