# Phase 4: customer replies, lead management and revenue attribution

Status: built and tested locally. The migration `20261205120000_nrr_reply_attribution.sql`
is **prepared, not applied**. Automatic reply capture is **built but switched off**: no
mailbox is connected, no credentials exist and no forwarding rules have been created.

The manual NRR 04 workflow works as before. Paste a reply, analyse it and record what you
decide. The NRR 04 webhook body has not changed.

## 1. Attribution: how records connect

```
customer (nrr_contacts) ─┐
                         ├─> reply (nrr_replies) ──> sale (nrr_revenue_entries) ──> commission
campaign (nrr_campaigns) ┘          │                     ▲
                                    └─ lead actions       └─ optional direct customer / campaign link
```

| Link | Stored as | Set by |
| --- | --- | --- |
| Reply → campaign | `nrr_replies.campaign_id` (existing column) | Chosen when analysing, matched by a captured email, or linked later by a person |
| Reply → customer | `nrr_replies.contact_id` (new) | A person searches the client's database and picks the customer, or capture matches the sender's address to exactly one customer |
| Sale → reply | `nrr_revenue_entries.reply_id` (existing) | Chosen when recording a sale, or edited later |
| Sale → customer / campaign | `contact_id`, `campaign_id` (new) | Optional and manual. Without them, the sale takes the reply's links ("via reply") |

Rules (`src/lib/attribution/attribution.ts`, enforced again by the database):

- **Only stored links count.** A campaign name typed on a reply isn't a link, and nothing
  is inferred from text, timing or similar names. Anything unlinked shows **"Not linked"**,
  and a sale with no campaign link counts as **not attributed**.
- A sale's own link wins. Otherwise it inherits the link of its reply, shown as "via reply".
- The database refuses links that disagree. A sale's customer or campaign can't conflict
  with the reply it is linked to. A reply's customer can't be changed if that would make
  a linked sale disagree. Campaigns and customers must belong to the same client.
- **Customer matching is conservative** (`customer-match.ts`). Only an exact email, phone or
  customer reference counts as a match. A name only produces suggestions for a person to
  choose from. Capture links a customer only when the sender's address matches exactly
  one customer of the matched client.
- **Historical records stay as they were.** Existing replies and sales gain empty link
  columns and show "Not linked" until someone links them. No financial value is ever
  recalculated: linking a sale writes only the three link columns.
- Every link change is timestamped (`contact_linked_at`, `campaign_linked_at`,
  `attribution_updated_at`) and audited (`reply_attribution_changed`,
  `revenue_attribution_changed`).

## 2. Lead workspace (Replies & Leads)

For each analysed reply the page shows:

- **Summary:** customer, source campaign, the date the customer replied ("Not recorded"
  if unknown, never guessed), and human review status.
- **Classification:** the AI classification, summary, recommended action and warnings,
  all labelled as AI suggestions. This is unchanged.
- **Customer:** the details held in the client's database (name, reference, email, phone,
  previous service, last purchase, customer type), with "Not recorded" for blanks. Contact
  details are never invented. Search and link, change, or unlink. **None of these details
  are sent to the AI.**
- **Source campaign:** link, change or unlink.
- **Opt-out and marketing permission:** shows the AI's "stop follow-ups" recommendation
  side by side with the actual recorded state (suppressed / unsubscribed / eligible / not
  eligible / unknown). If a customer asked to unsubscribe but isn't suppressed, a
  confirmed action records the suppression on their customer record. This is the only
  permission change on the page, and it can only remove permission. Suppression always
  takes precedence. Only an owner or admin can lift it, with a written reason, from the
  customer record.
- **Manual lead management:** the existing statuses, private note and status history,
  unchanged.
- **Actions you've taken:** phone calls, personal emails, meetings, booked appointments
  (with the appointment time), follow-up notes and client updates. Actions are
  append-only: a mistake is voided with a reason rather than edited or deleted. They
  can't be dated in the future. Their text is private and isn't copied into the
  customer's contact history, which records only the kind of action.
- **Related sales:** sales linked to this reply or to the same customer, with their
  status and commission, plus a "Record a sale" link that opens the sale form with this
  reply preselected.
- **Contact history:** a single timeline of when the reply was received and analysed,
  status changes, links, actions (voided ones shown struck through) and note saves.

Duplicate protection: analysing text that has already been analysed for the same client
gives a warning, with the options **Open existing record** or **Analyse anyway**. The
check happens before NRR 04 is called, so no AI run is spent by accident.

## 3. Revenue and reporting

The Revenue page shows each sale's customer, campaign and reply. Each appears as linked,
"via reply" or "Not linked". The page also shows the verification date, or "date not
recorded" for sales verified before Phase 4. The database sets `verified_at` when a sale
first becomes verified, invoiced or paid, and clears it if the sale returns to pending or
is cancelled.

Commission is unchanged. It is the generated column
`floor((pence × round(rate×100) + 5000) / 10000)`, never AI. The app only adds up
stored values.

The **Recovery report** appears on the Revenue page (per client or for all clients) and in
compact form on the Overview. It shows:

- replies analysed;
- interested leads;
- leads awaiting contact;
- appointments recorded;
- verified revenue;
- commission earned, outstanding and paid;
- revenue attributed to a campaign vs not attributed.

Open rate, click rate, conversion rate and ROI are listed as **Not available**, with the
reason. They are never estimated.

## 4. Automatic reply capture (prepared, not active)

### What we know

Campaigns are prepared as Brevo drafts. The sender and reply-to address is
`info@nexai-digital.com`. Customers' replies go to that mailbox, not to Brevo. Which
provider hosts that mailbox couldn't be established from this environment: the DNS
lookup was blocked, and the repository has no mailbox configuration. **The owner needs
to confirm the provider** (for example, by checking the MX record of `nexai-digital.com`
in the domain registrar).

### Provider options (decision required)

| Option | How replies would arrive | Cost / notes |
| --- | --- | --- |
| A. Make.com mailbox watcher (Gmail / Google Workspace or Microsoft 365 module) | A new scenario watches `info@`, signs each message and POSTs it to `/api/inbound/reply` | Uses existing Make.com operations. Needs a mailbox connection in Make.com, which must be approved |
| B. Brevo Inbound Parsing | MX for a reply subdomain (e.g. `reply.nexai-digital.com`) points to Brevo; Brevo posts parsed emails to a webhook | Needs a DNS change and a reply-to change on campaigns. A relay is still needed for signing, because Brevo's webhook doesn't use our HMAC format |
| C. Provider forwarding rule | `info@` forwards copies to an inbound-parse service | A new service may be paid. Forwarding rules need approval |
| D. IMAP polling job | A scheduled job reads `info@` over IMAP | Needs stored mailbox credentials and a scheduler. Not recommended |

Recommendation: **option A** once the provider is confirmed. It uses tools already in
place and keeps the mailbox credentials in Make.com rather than in this app.

### What is built

1. **Endpoint `POST /api/inbound/reply`** (`src/lib/inbound/handler.ts`). It returns 404
   unless `NRR_INBOUND_REPLIES_ENABLED=true`, and the proxy only lets it through without a
   session when that flag is set.
2. **Authentication:** an HMAC-SHA256 signature over `"<timestamp>.<raw body>"` using
   `NRR_INBOUND_SIGNING_SECRET` (at least 32 characters), sent in the header
   `x-nrr-signature: v1=<hex>`, with `x-nrr-timestamp` as Unix seconds. The signature is
   compared in constant time. Bodies over 256 KB are refused.
3. **Replay protection:** the timestamp must be within 5 minutes. Each message's
   provider and Message-ID are hashed into a unique `message_key`, so a repeat delivery
   is a no-op that returns `duplicate`.
4. **Ignored messages:** auto-replies, out-of-office messages, bounces and delivery
   reports are not stored.
5. **Minimisation** (`src/lib/inbound/minimise.ts`): only the customer's new words are
   kept. Quoted history, signatures and device footers are removed. Email addresses,
   phone numbers and postcodes are replaced with placeholders. The text is capped at
   3,000 characters. The database refuses an excerpt that still contains an email
   address.
6. **Database function `nrr_capture_inbound_reply`**. It does nothing unless
   `nrr_private.inbound_reply_config.enabled` is true and the secret's sha256 matches.
   It:
   - matches the campaign: an explicit reference first, then the subject (with
     "Re:"/"Fwd:" removed) against campaigns that have a Brevo draft;
   - matches the customer by the sender's address;
   - stores the client only when the match is unambiguous;
   - stores only a hash of the sender's address, never the address itself.
7. **Review queue:** captured messages appear on Replies & Leads under "Captured replies
   awaiting review". A person chooses **Analyse**, which sends the minimised text to NRR
   04 through the normal route and links the message, or **Dismiss** with a reason.
   Messages not matched to a client are visible to admins only.
8. **Retention:** stored text, subject and sender hash are deleted after `retention_days`
   (default 30). The purge runs each time a message is captured. A scheduled purge via
   pg_cron is optional and not enabled.

### Awaiting integration and approval

- The mailbox provider, and a connection to it (none exists).
- Automatic NRR 04 analysis of captured replies. This is deliberately not built: a person
  starts each analysis.
- Push notification of interesting captured replies. Notifications are sent in the
  owner's session today. An unattended sender would need a server credential, which is
  not added.

### Activation steps (each needs owner approval)

1. Apply the Phase 2, 3 and 4 migrations (with a backup).
2. Generate two random secrets of at least 32 characters. Store them in Vercel as
   `NRR_INBOUND_SIGNING_SECRET` and `NRR_INBOUND_DB_SECRET`.
3. In the SQL editor:
   `update nrr_private.inbound_reply_config set secret_sha256 = encode(sha256(convert_to('<DB secret>', 'UTF8')), 'hex'), enabled = true;`
4. Set `NRR_INBOUND_REPLIES_ENABLED=true` and redeploy.
5. Build the mailbox scenario. It posts JSON with these fields:
   `{ provider, message_id, received_at, from, subject, text | html, headers?, campaign_reference? }`,
   signed as described above.
6. Test with a fictional mailbox before connecting `info@`.

To switch capture off, take any one of these steps: unset the environment flag, set
`enabled = false`, or clear `secret_sha256`.

## 5. Security

- RLS:
  - lead actions are readable and writable only by staff permitted for the client;
  - captured messages are readable by permitted staff, and unmatched messages by
    admins only;
  - no API role can insert captured messages directly.
- Triggers enforce several rules:
  - lead actions are append-only: they can only be voided, once, with a reason;
  - captured messages can't be marked "analysed" by hand;
  - a message's fixed fields can't be changed after capture.
- Audit entries are written for link changes, lead actions and capture-queue decisions.
  The new audit entity types are `lead_action` and `inbound_message`.
- No personal data in logs: the inbound route logs result codes only, and AI payloads
  contain only the reply text, as before.
- Linking, recording actions and recording sales never change eligibility. Recording a
  suppression can only remove permission, and nothing in Phase 4 can lift one.

## 6. Migration and rollback

- Migration: `supabase/migrations/20261205120000_nrr_reply_attribution.sql`. It depends
  on Phase 2, because it re-declares the audit entity list.
- Rollback: `supabase/rollbacks/20261205120000_nrr_reply_attribution.rollback.sql`. Run
  it first if rolling back several phases. It refuses to run once lead actions, captured
  messages, links or Phase 4 audit entries exist.
- Tests: `scripts/db/nrr-phase4-test.sql`, run by `scripts/db/verify-migrations.sh`
  against a throwaway local database. The full chain is tested: the Production schema,
  then Phases 2, 3 and 4.
- Before the migration is applied:
  - the app keeps working;
  - linking a campaign works, because that column already exists;
  - linking a customer, lead actions and sale attribution show "Available after the
    Phase 4 database update";
  - the capture queue reads "Automatic reply capture: not activated".

## 7. Limitations

- The reply date is only known for captured replies, or when a person enters it.
- Duplicate detection matches identical text for the same client (live: exact text on the server; demo: case, spacing and punctuation ignored). A reworded reply is not detected.
- Customer search uses the existing `nrr_list_contacts` search, which returns up to 10
  results.
- Recovery report figures cover records in this app only. Sales recorded elsewhere, and
  Brevo engagement data, aren't included.
