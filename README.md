# Nexai Revenue Recovery

Internal operations platform for **Nexai Digital** to run AI-assisted customer
reactivation campaigns for multiple UK small and medium-sized businesses — from
client onboarding through campaigns, interested enquiries, verified sales and
commission.

> **Status: live mode.** Clients, customer databases, NRR 01 analyses, campaign
> drafts, NRR 03 preparation and unsent Brevo drafts, NRR 04 replies and leads,
> and manual sales/commission records are all saved in the shared Nexai Supabase
> project with real sign-in, Row Level Security and audit trails. Nothing sends
> or schedules email, and every AI step is started by a person.
>
> **Before deploying this version**, apply the workflow migration
> (`20261202120000_nrr_campaign_workflow.sql`) and create the owner account; see
> [Going live](#going-live).

---

## Two modes

| | **Live mode** | **Demo mode** |
| --- | --- | --- |
| When | The default: `NRR_DEMO_MODE` is unset or anything other than `true` | Only when `NRR_DEMO_MODE=true` is set explicitly |
| Sign-in | Password only, for the single owner account (Supabase Auth underneath, plus an active `nrr_staff` owner row) | One shared demo password (`NRR_DEMO_ACCESS_PASSWORD`), checked on the server |
| Data | Supabase `nrr_` tables, protected by RLS, available on any device | Fictional seed data in this browser's `localStorage` |
| Figures | Calculated from saved records only; genuine empty states when there are none | Labelled fictional demo figures |
| Safeguards | Server-side validation, RLS, audit log | Only fictional email domains accepted, plus a "these details are fictional" confirmation |

If live mode is selected but either Supabase variable is missing, the app does
**not** fall back to demo data: pages show a "configuration required" notice and
every `/api/` route answers 503.

The mode is decided on the server. Demo mode never reads or writes Supabase data,
even when the Supabase variables are present, so the shared password cannot
reach real records. The fictional demo clients are never uploaded to Supabase.

## Demo access (password-only)

Set `NRR_DEMO_MODE=true` and `NRR_DEMO_ACCESS_PASSWORD=<password>` as server
environment variables (on Vercel, mark the password **Sensitive**). Never commit
the password. Then:

- The sign-in page shows one password field (show/hide toggle). There's no email, username or registration.
- The password is compared on the server in constant time. A correct password sets a signed `nrr_demo_session` cookie (HttpOnly, SameSite=Lax, Secure on HTTPS) that expires after **8 hours**. Changing the password ends every session.
- Every dashboard page and server endpoint requires the cookie (proxy + server-side check). Requests without it are redirected to sign-in, or get `401` for POSTs.
- Five wrong attempts from one IP within 15 minutes lock that IP until the window ends (50 globally). Limits are kept in memory per server instance, so they're a basic safeguard.
- If the password variable is missing, sign-in is disabled and all access is denied.
- **Sign out** is in the sidebar (and the phone menu).
- A **DEMO MODE** banner is always visible.

Limitations: demo client edits are fictional and stored in each browser's
`localStorage`, so they do **not** sync across devices or between people.

### Fictional customer database (demo mode)

In demo mode, Customer Databases shows a fictional, **read-only** database for
**ABC Plumbing & Heating** (Plumbing and Heating · United Kingdom · Demo Client):

- Exactly 100 invented contacts: 30 boiler service, 20 bathroom repair, 15 heating installation and 35 other customers.
- Each has a demo ID, a name, a reserved `.example` email, a segment, the previous service and category, a last-service date, a customer status (active/lapsed/dormant) and a suppression status. No phone numbers.
- Marketing eligibility is **NOT VERIFIED** for everyone. Suppressed contacts show as ineligible, everyone else as unverified.
- The page has client selection, totals, a segment breakdown, search (name, email, ID or service), filters (segment, eligibility, status, recency), pagination and contact details. It works on phones and desktops.
- Data is generated deterministically on the server (`src/lib/demo/customer-database.ts`, server-only). It never touches Supabase or browser storage and is **identical on every device**. Nothing can be edited, so nothing needs to persist.
- `src/lib/demo/nrr01-payload.ts` builds the aggregate NRR 01 payload: business details, services, target customer, campaign goal, optional approved offer, segment counts, recency buckets, and `test_mode: true`. It has no names, emails, IDs or individual dates, and counts under 5 are withheld. A preview on the page shows exactly what is sent.

### NRR 01 – AI Customer & Campaign Analyser (Milestone 3, demo only)

**Analyse Customer Database** (Customer Databases page) runs the Make.com
scenario *NRR 01* on the fictional database:

```
Browser ──POST /api/nrr01/analyse {client_id, approved_offer?}──▶ Next.js server
  1. demo mode + valid demo session cookie + same-origin check
  2. rate limits (5 per session / 10 per IP per 10 min, 30 per hour overall) and one run at a time
  3. builds the aggregate body from the fictional database (8 fields, test_mode: true)
  4. POST to MAKE_NRR01_WEBHOOK_URL (server only, https://*.make.com only, 50 s timeout, no redirects)
  5. parses and validates the AI JSON ◀── Make.com ◀── GPT-5 nano
Browser ◀── validated analysis, or a friendly error (no URLs or internal details)
```

- Body sent: `business_name`, `business_description`, `services[]`, `target_customer`, `campaign_goal`, `customer_segments[]` (aggregate counts, recency and verified-eligible count only), `approved_offer` (optional, max 200 chars) and `test_mode: true`.
- Expected AI JSON: `recommended_segment`, `reasoning`, `campaign_strategy`, `subject_lines[]`, `email_draft`, `follow_up_draft` (optional), `call_to_action`, `warnings[]`. JSON text, double-encoded JSON or ```json fences are accepted. Anything else, or missing fields, shows an error with a retry button.
- Results are labelled **"AI-generated recommendations — human review required"** and state that sending is not authorised (no contact is verified eligible). Nothing is sent, scheduled or approved, eligibility can't change, and results aren't saved.
- Errors handled: missing configuration, Make.com 400/429/5xx, network failure, timeout, invalid JSON, missing fields, our own rate limit, a duplicate run.
- Environment: `MAKE_NRR01_WEBHOOK_URL` (server only). The route allows 60 s (`maxDuration`). No webhook API key yet. **Add webhook authentication before any real customer data.**
- Limits and duplicate locks are in memory per server instance (basic safeguards).

### NRR 02 – AI Campaign Creator and Campaign Studio (Milestone 4, demo only)

After a successful analysis, **Create Campaign Draft** (an explicit click; never
automatic) sends the analysis to NRR 02 and opens the result in **Campaign Studio**.

```
Browser ──POST /api/nrr02/campaign {client_id, analysis, analysis_token}──▶ server
  1. demo mode + session + same origin; rate limits and one run at a time (as NRR 01)
  2. analysis_token: an HMAC the server issued with the NRR 01 result (same session, unchanged, < 2 h)
     so NRR 01 is not run again and the browser can't substitute its own "analysis"
  3. builds the NRR 02 body: the scenario's 8 required fields only (docs/nrr02-contract.md),
     incl. target_segment and the approved brand_tone → MAKE_NRR02_WEBHOOK_URL
  4. validates the AI JSON (required: campaign_name, subject_lines, email_body, call_to_action)
Browser ◀── campaign → saved as a demo draft in this browser → /campaign-studio?draft=…
```

- **Campaign Studio (demo mode):**
  - a draft list
  - Overview (name, client, segment, goal, status, dates)
  - subject lines (choose and edit)
  - main email, follow-up and CTA (editable)
  - warnings as separate items, plus automatic copy checks
  - actions: Edit draft, Save demo draft, Cancel edits, Discard draft, Return to analysis
- Every draft shows **"DEMO DRAFT — NOT APPROVED FOR SENDING"** and **"AI-generated campaign — human review required"**. There is no send, schedule, recipient import, approval or Brevo control.
- **Storage:** drafts and the latest analysis are kept in this browser's `localStorage` (`nexai-rr:demo-campaigns:v1`, `nexai-rr:demo-nrr01-analysis:v1`). They survive a refresh but **are not shared between devices or people**, and never go to Supabase. Up to 20 drafts are kept.
- **Contract:** see [docs/nrr02-contract.md](docs/nrr02-contract.md). The input fields come from the live scenario's 400 response; the output contract is confirmed once a live run succeeds.

- **Brevo first-name personalisation:**
  - NRR 02's AI writes the marker `[[NRR_FIRSTNAME]]`, because Make.com interprets `{{…}}`.
  - The server converts it to Brevo's placeholder `{{ contact.FIRSTNAME|default:"there" }}`.
  - A missing marker, or any unknown placeholder, is rejected with a clear error. See [docs/nrr02-contract.md](docs/nrr02-contract.md).
  - The dashboard keeps it exactly as written when receiving, editing, saving, reopening and preparing with NRR 03.
  - The copy checks allow that exact placeholder but still flag any other `{{…}}` or `[…]` placeholder.
  - A **Personalised preview (fictional)** shows "Hello Sarah," and "Hello there," for display only. No real names are used or sent.

### NRR 03 – Brevo Campaign Preparation (Milestone 5, TEST MODE, demo only)

Campaign Studio has a **Brevo Campaign Preparation** section for each saved demo draft:

- **Summary:** client, campaign name, chosen subject, target segment, CTA, follow-up and warnings.
- **Statuses:**
  - Content: *Draft* / *Ready for review* (content review only, never approval)
  - *Blocked — eligibility unverified* (0 of 100 verified; 94 unverified, 6 suppressed/ineligible)
  - *Awaiting Brevo setup*
  - *Not approved for sending*
- **Prepare Campaign** shows a preview first (**DEMO MODE — NO EMAILS WILL BE SENT**: name, subject, email, segment, fictional count, eligibility, approval). Then an explicit **Run test preparation (NRR 03)** calls `POST /api/nrr03/prepare`. **Back to editing** returns to the draft.
- **Server:** same protections as NRR 01/02 (session, same origin, limits, one run at a time, 50 s timeout). The server sets `human_approved: false`, truthful eligibility, aggregate counts and `test_mode: true`; the browser can't override them. See [docs/nrr03-contract.md](docs/nrr03-contract.md).
- **Outcomes:**
  - an **expected safety block** (shown as such, not as an error)
  - a **SIMULATED DRAFT — NOT CREATED IN BREVO**
  - an **invalid request** (the scenario's message)
  - errors with manual retry
- The result is stored with the draft in this browser and cleared when the content changes.
- **No Brevo:** `BREVO_API_KEY` is never read, Brevo is never called, and nothing can be sent, scheduled, imported or approved. Real Brevo campaign creation is a later milestone, after the sending domain and security checks.
- CSV import, saved segments and eligibility editing still need live mode (individual Supabase sign-in), so they stay disabled in demo mode. Live email sign-in is kept unchanged for
production (set `NRR_DEMO_MODE` to anything other than `true`).

## Quick start

Requirements: Node.js 20.9+ (developed on Node 22) and npm.

```bash
npm install
```

```bash
cp .env.example .env.local
```

Fill in the two Supabase values (Supabase dashboard → Project Settings → API Keys).
For the fictional demo instead, set `NRR_DEMO_MODE=true` and a demo password. Then:

```bash
npm run dev
```

Open http://localhost:3000.

## Going live

Live mode needs these steps, in order. Each is done by a person with database or
Vercel access; the app never does them itself.

1. **Apply the workflow migration** `supabase/migrations/20261202120000_nrr_campaign_workflow.sql`
   (additive: four new `nrr_` tables, triggers and policies, plus new entity types in
   Revenue Recovery's own `nrr_audit_events`). Pages that read campaigns, replies or
   sales show an error until it is applied. Verify it locally first with
   `PGDATABASE_ADMIN_URL=postgresql:///postgres npm run db:verify`.
2. **Create the owner account**: see [Signing in](#signing-in-live-mode) (Supabase
   user with the dashboard password, `grant_staff`, and `NRR_OWNER_EMAIL` in Vercel).
3. **Vercel environment:** remove `NRR_DEMO_MODE` (and `NRR_DEMO_ACCESS_PASSWORD`),
   and keep the two `NEXT_PUBLIC_SUPABASE_*` values and the four `MAKE_NRR0x_WEBHOOK_URL`
   values. Redeploy.
4. Sign in, add a client, and import its customer CSV.

**Still required before routine sending** (none of it is in the app yet): webhook
authentication on the Make.com scenarios, a configured Brevo sending domain,
recorded human approval, and a provider-policy eligibility check. The dashboard
itself has no send or schedule action.

## Live workflow

All of it runs as the signed-in user, so RLS decides which clients are visible.
Viewers are read-only. Nothing is deleted from the app: campaigns, replies and
sales are archived.

| Step | Where | Saved in | What leaves the server |
| --- | --- | --- | --- |
| NRR 01 analysis | Customer Databases → Analyse | `nrr_campaign_analyses` (insert-only) | Aggregate segment counts and the business details only. No names, emails or individual records |
| NRR 02 campaign draft | Customer Databases → Create Campaign Draft | `nrr_campaigns` (`status` can only be `draft` or `archived`) | Business details, segment, strategy, brand tone |
| Edit draft | Campaign Studio | `nrr_campaigns` | Nothing |
| NRR 03 preparation (test mode) | Campaign Studio → Prepare Campaign | `nrr_campaigns.preparation` | The saved campaign, with `human_approved: false`. The browser only sends the campaign id |
| NRR 03 Brevo draft | Campaign Studio → Create Brevo Draft (typed confirmation) | `brevo_campaign_id`, status `draft` | Creates one **unsent** draft with no recipients. A second draft, or a retry after an uncertain outcome, needs explicit acknowledgement |
| NRR 04 reply analysis | Replies & Leads → Analyse Customer Reply | `nrr_replies` (always starts `awaiting_review`; both safety flags must be `true`) | The reply text, campaign name and segment. Contact details are refused |
| Lead status, notes | Replies & Leads | `nrr_replies.status_history` | Nothing. A status change contacts nobody |
| Sales and commission | Revenue & Commissions | `nrr_revenue_entries` (commission is a generated column: rate × sale, rounded half up) | Nothing |

Overview, client list and client pages calculate their figures from these
records. Only verified, invoiced and paid sales count towards revenue and
commission.

## Mobile app (PWA) and push notifications (Milestone 9)

**Install it:**
- **iPhone (iOS 16.4+):** open the dashboard in Safari → Share → Add to Home Screen.
- **Android:** open it in Chrome → Install app.

It opens full screen as **Nexai NRR**, with the official scorpion icon. The installed
app keeps its own sign-in (one password field, as on the web).

**What it caches (privacy):** only public static files: the offline page, icons and
hashed build assets. Pages, API responses, Server Action/RSC data and auth tokens
are never cached or intercepted by the service worker (`public/sw.js`). Pages are
`Cache-Control: private, no-store`, so nothing private is shown after sign-out.
Offline, a static "You're offline" page appears; it contains no data.

**Push notifications** use the standard Web Push protocol, our own server and
Supabase. There is no third-party push platform.
- Settings → **Push Notifications**. Permission is requested only when you press
  **Enable Push Notifications**.
- From there you can:
  - see this device's permission and subscription status;
  - disable notifications on this device;
  - turn devices on or off, or remove them;
  - **Send Test Notification** to a chosen device;
  - switch the five alert types on or off (stored in Supabase).
- The server encrypts each message for the device and signs it with the VAPID
  private key (the `web-push` library). Push endpoints are restricted to the
  Apple, Google, Mozilla and Microsoft push services.
- The test is limited to 5 every 10 minutes, counted in the database.
- Expired subscriptions (404/410) are removed automatically, and the same event
  never alerts twice (a unique `event_key` per owner).
- Alerts show generic text only, e.g. "New interested lead — tap to review."
  Tapping opens the relevant dashboard page, which still requires sign-in.
- **Customer-reply alerts are prepared, not active:** there is no inbox
  integration yet, so replies are pasted in by you and don't trigger alerts. The
  event pipeline (`src/lib/push/events.ts`) is ready for an inbox source. An
  uncertain Brevo draft outcome already raises an "important campaign error" alert.

**VAPID keys (private setup):**

```bash
node scripts/generate-vapid-keys.mjs
```

This prints a new pair to your terminal only. In Vercel, set:
- `NEXT_PUBLIC_VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY` (mark it **Sensitive**)
- `VAPID_SUBJECT` (`mailto:` an address you control)

Never commit the private key. Changing the pair later means each device must press
Enable again. Without the keys, push is disabled and everything else works.

**Database:** `20261202140000_nrr_push_notifications.sql` (not yet applied) adds:
- `nrr_push_subscriptions` (device endpoint and public encryption keys);
- `nrr_notification_preferences`;
- `nrr_notification_events`.

Access is owner-only under RLS (`user_id = auth.uid()` and the active owner). Device
and preference changes are audited without endpoints or keys. Test:
`scripts/db/nrr-push-rls-test.sql` (25 checks). Rollback:
`supabase/rollbacks/20261202140000_nrr_push_notifications.rollback.sql`.

**Icons** are generated from the official logo (`src/app/icon.png`,
`public/brand/nexai-mark-large.png`) by `python3 scripts/generate-pwa-icons.py`.

## Signing in (live mode)

Live mode has **one owner account and a password-only sign-in screen**. The
password belongs to a Supabase Auth account, and Supabase stores it as a salted
hash. It is never in this code, its settings or git. The server supplies that
account's email from `NRR_OWNER_EMAIL`, so it is never typed. Sign-in creates a
normal Supabase session, so Row Level Security, the audit trail and staff roles
work as before.

- **Only the owner gets in.** Every page, Server Action and API route checks that
  the session belongs to `NRR_OWNER_EMAIL` **and** that this account is an active
  `owner` in `nrr_staff`. Any other Supabase account, including other staff, is
  refused. If `NRR_OWNER_EMAIL` is unset, nobody gets in.
- **Session lifetime:** at most **30 days** from sign-in, and ended after **7 days
  without use**. Supabase's Free plan doesn't expire sessions, so the dashboard
  enforces both limits on every page, Server Action and API request against
  server-side records: `auth.sessions.created_at` (written by Supabase Auth) and
  a last-seen time per session (`public.nrr_session_check`). Past a limit, the
  session is revoked in Supabase and you're asked to sign in again. Cookies
  last 30 days, matching the absolute limit, and are `SameSite=Lax` and `Secure`
  in production. They can't be `HttpOnly`, because Supabase's browser client
  reads them. Sign Out is at the bottom of the sidebar. An installed PWA keeps
  its own cookies, so sign in once inside it.
- **Rate limiting (shared by all server instances):** 5 wrong passwords per IP
  address in 15 minutes, and 50 overall, counted in Postgres
  (`public.nrr_login_throttle`). Only the dashboard's server can use the counter,
  because it needs `NRR_LOGIN_THROTTLE_SECRET`. IPs are stored only as HMACs. If
  the limiter is unavailable, sign-in is refused. Supabase Auth's own limits
  apply as well.

**One-time setup (by you, privately):**

1. Supabase → **Authentication → Users → Add user → Create new user**: your email
   and the dashboard password; tick **Auto Confirm User**. To change the password
   later: Authentication → Users → (your user) → reset or update password.
2. Supabase **SQL Editor**:

   ```sql
   select nrr_private.grant_staff('<your email>', 'owner', '<your name>');
   ```

3. Supabase **SQL Editor**, once (after the migrations are applied):

   ```sql
   select nrr_private.new_login_throttle_secret();
   ```

   It returns a 64-character secret, shown only this once; only its hash is stored.
4. Vercel → Settings → Environment Variables (mark both Sensitive), then redeploy:
   - `NRR_OWNER_EMAIL` = the same email as step 1
   - `NRR_LOGIN_THROTTLE_SECRET` = the secret from step 3
5. Recommended: Supabase → Authentication → Sign In / Providers → turn off **Allow
   new users to sign up**. Nobody else can get in anyway, but this removes
   strangers' accounts entirely. It's a project-wide setting: the project has no
   Supabase Auth users today (Nexai HQ keeps its own `hq_sessions`), but confirm
   HQ doesn't need sign-up before changing it.

`grant_staff` / `deactivate_staff` can only be run by a database administrator
(the SQL Editor); they cannot be called through the API. Further staff accounts
can't use the dashboard while it is in single-owner mode.

## Customer databases (Milestone 2B)

Each client has its own, completely separate customer database. The same email
under two clients is two unrelated records; nothing is merged across clients.

**Uploading a CSV** (Customer Databases → *Upload database*; owners, admins and operators):

1. **Client & file:** choose the client, then a `.csv` file (≤ 5 MB, ≤ 10,000 rows, ≤ 100 columns). The file is read in the browser, in a background worker. **The original file is never uploaded or stored.**
2. **Preview:** the first 5 rows exactly as in the file.
3. **Map columns:** obvious mappings are suggested (e.g. *Customer Name / Email / Last Job / Service Date* or *First Name / Surname / Email Address / Last Purchase*). Every column can be mapped, kept as "additional information" or excluded. The email column is required. You see a preview of how rows will be stored.
4. **Validate:** emails are normalised and checked. Dates are read as UK day-month-year, and invalid or future dates are left blank (never guessed). You see duplicates within the file, contacts already stored for the client and contacts already suppressed. For existing contacts, choose **skip** (default) or **fill blanks only**; neither ever overwrites values, eligibility or suppression.
5. **Eligibility:** a summary of what the file says about consent. **No contact can become "Verified eligible" through an import.** "Consent" with a date or source is recorded as *consent evidence recorded*; without evidence it becomes *pending review*; a soft opt-in is *pending review*; unrecognised values are *pending review*; opt-outs ("Unsubscribed", "No") become suppressions. You must acknowledge this before continuing.
6. **Confirm:** a summary, then import. Rows are sent in batches of 500, re-validated on the server and written by a database function running under RLS. You can stop between batches; re-running a file never duplicates contacts.
7. **Results:** counts, with a link to the import summary (row numbers and issue codes only, no customer values).

Sample fictional files are in `samples/`: `customers-clean.csv`, `customers-messy.csv` (every kind of problem), `customers-reimport.csv` and `customers-5000.csv`.

**Marketing eligibility** (states: Unknown, Pending review, Consent evidence recorded, Soft opt-in evidence recorded, Verified eligible, Ineligible, plus Unsubscribed and Suppressed, which come from suppressions and always take priority):

- Evidence fields: permission basis, consent date, source, evidence reference, whether an opt-out was offered, whether it was exercised, whether campaigns concern similar products, notes, reviewer and review date (recorded automatically).
- **Only owners/admins can set "Verified eligible"**, one contact at a time, and the database rejects it unless the evidence is complete. For consent that means a date plus a source or reference. For a soft opt-in it means opt-out offered, not exercised, similar products only, plus a source or reference. There is no bulk "mark all eligible" action.
- An exercised opt-out forces *Ineligible*.
- "Eligible for marketing" means verified, not suppressed, and follow-ups not stopped. A separate provider-policy check (`provider_policy_verified_at`) is reserved for before sending (Milestone 4); soft opt-in is **not** treated as provider-approved consent.

**Suppressions** are stored by client and email, so they survive re-imports and even outlive the contact record. Reasons: unsubscribed, marketing objection, hard bounce, spam complaint, manual, unclear permission, other. They can't be edited or deleted. Lifting one requires an owner/admin and a written reason of at least 10 characters, and is audited. There is no automatic resubscription.

**Segments:** filter by last purchase (recent, inactive 6/12/24 months, potentially due annual service, unknown date), date range, service, category, customer type, effective eligibility, last marketing contact and follow-up status. Every preview shows **contacts in segment** and **eligible for marketing now** as separate numbers. Missing data never matches a date filter. Segments can be saved; their counts are recalculated live.

**Contact frequency:** last marketing email, last campaign reference, last reply, engagement status, and a follow-up stop with reason. Past contacts can only be recorded manually, with a date, when the client reports them; nothing is estimated.

**Customer record page:** information (email and client can't be changed), eligibility evidence review, suppression, follow-ups, import source and a full history of every change.

**NRR 01 payload:** the Segments page shows the aggregated analysis payload prepared on the server: business name, industry, description, services, campaign goal, totals and segment counts by service category and purchase period. **It contains no personal data, groups under 5 customers are merged or dropped, and it is not sent anywhere.** The webhook connects in Milestone 3.

### Create Brevo Draft (Milestone 7, NRR 03, TEST MODE, demo only)

- **Where:** Campaign Studio has a separate **Create Brevo Draft** card for each saved demo draft, next to Brevo Campaign Preparation, which is unchanged.
- **Confirmation:** a screen shows the name, subject, email (with the Brevo placeholder), sender/reply-to `info@nexai-digital.com`, segment, eligibility and approval status, plus the warning **"TEST MODE — Creates an unsent draft in Brevo. No recipients will be attached and no emails will be sent."** Only **Confirm — Create Unsent Brevo Draft** calls `POST /api/nrr03/create-draft`.
- **What's sent:** the server adds `draft_only: true` and `human_draft_approved: true`, with `human_approved: false`, truthful eligibility and `test_mode: true`.
- **Success:** a draft counts as created only if the response confirms a Brevo campaign ID, `campaign_status: "draft"`, `test_mode: true`, and that nothing was sent, scheduled or given recipients. The ID is saved on the local demo draft. Creating another draft then needs a deliberate tick-box, and later edits never create a new one automatically.
- **Uncertain outcomes:** timeouts, server errors and unreadable responses are recorded as *uncertain: a draft may already exist in Brevo*. Retrying needs a tick-box confirming you've checked Brevo.
- **Statuses:** preparation (*Demo draft saved locally*, *Brevo draft created*, *Human review pending*) is shown separately from sending (*Marketing eligibility unverified*, *Not approved for sending*, *Sending not available*).
- **No sending path:** there are no send, schedule, recipient or contact-list controls, and `BREVO_API_KEY` is never read.
- ⚠️ **NRR 03 webhook authentication is deferred** for controlled fictional tests only. It is required before routine or real-client use. See [docs/nrr03-contract.md](docs/nrr03-contract.md).

### NRR 04 – AI Reply Analyser and manual lead management (Milestone 6, demo only)

**Replies & Leads** lets you analyse a fictional customer reply and record what *you* decide:

- **Analyse Customer Reply** opens a form: client (ABC Plumbing & Heating), campaign name, optional target segment, the reply and a "this is fictional" confirmation. Email addresses and phone numbers are refused. Nothing runs until you click **Analyse Reply**.
- **The server** (`POST /api/nrr04/analyse-reply`) adds the trusted business name and `test_mode: true`. It has the same protections as NRR 01–03: session, same origin, limits, one run at a time, 50 s timeout and no automatic retry. It validates the AI response, including that `requires_human` and `stop_followups` are both true. See [docs/nrr04-contract.md](docs/nrr04-contract.md).
- **Results** are labelled **"AI-generated analysis — human decision required"** and show:
  - classification, summary and recommended action
  - **Human review required**
  - **Automated follow-ups stopped**: the required safety state, not proof that any email platform was updated
  - warnings
- **Flags:** unsubscribe requests show that suppression must be recorded before any future contact, and complaints need personal escalation.
- **Manual lead statuses:** *Awaiting review* (always the starting status, whatever the AI says), *Contact required*, *Customer contacted*, *Appointment booked (recorded manually)*, *Not interested* and *Closed*. You can add a private note, and a history is kept. Changing a status sends nothing and updates nothing outside this browser.
- **Storage:** records are kept in this browser's `localStorage` (`nexai-rr:demo-replies:v1`, up to 100). They survive a refresh but aren't shared between devices or people, and never go to Supabase. Deleting a record asks for confirmation.
- Commission tracking from bookings is a later milestone. No commission is calculated from AI classifications.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Develop, build, serve |
| `npm run typecheck` | Generate route types and run the TypeScript compiler |
| `npm run lint` | ESLint |
| `npm test` | Unit and component tests (Vitest + Testing Library) |
| `npm run verify` | typecheck → lint → test → build |
| `npm run db:verify` | Apply the migrations to a throwaway **local** PostgreSQL database and run both RLS test suites (refuses hosted Supabase URLs) |
| `node scripts/live-security-test.mjs` | Direct-API attack test against the real project with test accounts (see the file header) |
| `node scripts/e2e-live.cjs` | Browser end-to-end test of the live app with test accounts (see the file header) |
| `node scripts/live-security-test-contacts.mjs` | Direct-API attack test of customer-database isolation, eligibility and suppression rules |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-demo-login.cjs` | Browser test of the password-only demo login (gate, cookie, expiry, logout, rate limit) |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-nrr01.cjs` | Browser test of NRR 01 against a local mock webhook (start the app with `MAKE_NRR01_WEBHOOK_URL=http://127.0.0.1:4010/hook NRR_TEST_ALLOW_LOCAL_WEBHOOK=1`) |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-nrr02.cjs` | Browser test of NRR 01 → NRR 02 → Campaign Studio against local mocks (start the app with `MAKE_NRR01_WEBHOOK_URL=http://127.0.0.1:4011/nrr01 MAKE_NRR02_WEBHOOK_URL=http://127.0.0.1:4011/nrr02 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1`) |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-nrr03.cjs` | Browser test of Brevo Campaign Preparation (NRR 03, test mode) against a local mock (start the app with `MAKE_NRR03_WEBHOOK_URL=http://127.0.0.1:4012/nrr03 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1`) |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-nrr04.cjs` | Browser test of Replies & Leads (NRR 04) against a local mock (start the app with `MAKE_NRR04_WEBHOOK_URL=http://127.0.0.1:4013/nrr04 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1`) |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-nrr03-draft.cjs` | Browser test of Create Brevo Draft (NRR 03 draft route, test mode) against a local mock (start the app with `MAKE_NRR03_WEBHOOK_URL=http://127.0.0.1:4014/nrr03 NRR_TEST_ALLOW_LOCAL_WEBHOOK=1`) |
| `E2E_DEMO_PASSWORD=… node scripts/e2e-demo-customer-database.cjs` | Browser test of the fictional customer database (counts, search, filters, details, payload, mobile) |
| `node scripts/e2e-contacts.cjs` | Browser end-to-end test of uploads, re-imports, 5,000-row import, eligibility, suppression, segments, isolation and mobile |
| `node scripts/generate-sample-contacts.mjs` | Regenerates the fictional sample CSVs in `samples/` |

The live scripts need fictional test accounts, passed via `NRR_TEST_USERS_FILE`.
They create clients named `NRR TEST …`, which a database admin removes afterwards.
In this cloud sandbox Node needs `NODE_USE_ENV_PROXY=1` to reach Supabase.

---

## Branding

The Nexai scorpion mark is extracted from the official Nexai Digital logo onto a
transparent background (`public/brand/nexai-mark.png`, plus `-large` for the
sign-in page). The app icons are `src/app/icon.png` and `apple-icon.png`. The
NEXAI wordmark uses Montserrat Light with wide letter-spacing to match the
logo. Wherever the logo appears (sidebar, mobile top bar, menu, sign-in), it
sits on a deep logo-blue surface (`brand-glow` / `brand-glow-x` in
`globals.css`) that blends into the navy palette.

## Architecture

```
src/
  proxy.ts                  Refreshes the Supabase session cookie; optimistic redirect to /sign-in
  app/
    sign-in/  access-denied/   Public auth pages
    (app)/                  Dashboard routes; layout = app shell + staff gate
      page.tsx              Overview
      clients/              List, new, [clientId], [clientId]/edit
      customer-databases/ campaign-studio/ replies-leads/ revenue-commissions/ settings/
  components/
    auth/ layout/ ui/ dashboard/ clients/ placeholders/
    data/live-client-data.tsx   Server Components that load live data per page
  lib/
    auth/                   paths (safe redirects), staff DAL (requireStaff), access resolution, error messages
    actions/                Server Actions: sign-in/out, client create/update/archive/restore
    supabase/               Server and browser clients (publishable key only)
    data/                   client-data context (demo or live), demo store, Supabase reads, row mapper
    validation/client.ts    Zod form validation + strict server-side input validation
    types/                  Domain types; nrr_ database row types
supabase/
  migrations/               Applied, additive nrr_ migrations
  plans/                    Milestone 1 full-schema plan — design reference only, DO NOT APPLY
scripts/db/                 Local migration check + RLS test (also run against Supabase in a rolled-back transaction)
```

**Request flow (live mode):**

1. `proxy.ts` refreshes the session and sends visitors without a valid session to `/sign-in?reason=required|expired&next=…`.
2. The `(app)` layout's staff gate calls `requireStaff()`. This verifies the user with the Supabase Auth server (`getUser`) and checks for an active `nrr_staff` row. Users without one go to `/access-denied`.
3. Each page's data loader calls `requireStaff()` again and queries as the signed-in user, so RLS decides which rows come back.
4. Each Server Action re-checks the session and role, re-validates the input with a strict schema, writes as the user (RLS has the final say), then revalidates the pages.
5. A client-side session watcher sends the user to sign-in as soon as the session ends: on expiry, sign-out in another tab, or when returning to the tab.

No service-role or secret key is used anywhere.

## Database (shared Supabase project)

Project: **McLean30's Project** (`owjllllafgxokjwuqjlr`, eu-west-1). It also hosts
Nexai HQ (`hq_*` tables), which this app never touches.

Applied migrations (all additive):

- `20261125143030_nrr_core.sql` (2A): staff, clients, access, audit
- `20261125155735_nrr_customer_databases.sql` (2B): customer databases (below). Its only change to an existing object is to Revenue Recovery's own `nrr_audit_events`: the allowed entity types were extended and its read policy recreated.
- `20261125160450_nrr_match_contacts.sql` (2B): pre-import duplicate/suppression check

Written, verified locally, **not yet applied** (needs approval). Apply in this order:

- `20261202120000_nrr_campaign_workflow.sql`: `nrr_campaign_analyses`, `nrr_campaigns`, `nrr_replies`, `nrr_revenue_entries`. RLS on all four (view: `can_view_client`; insert/update: `can_manage_client`); no delete grants; `client_id` immutable; cross-client links refused by trigger; audit rows for every insert and update. RLS suite: `scripts/db/nrr-workflow-rls-test.sql` (40 checks).
- `20261202130000_nrr_owner_access.sql`: three private tables (`nrr_private.login_throttle_config`, `login_attempts`, `session_activity`) and functions `public.nrr_login_throttle` (shared sign-in limiter; needs the server secret), `public.nrr_session_check` (current session's age and idle time; records activity) and `nrr_private.new_login_throttle_secret` (SQL Editor only). Test: `scripts/db/nrr-owner-access-test.sql` (33 checks, including `grant_staff`).

2A objects:

| Object | Purpose |
| --- | --- |
| `public.nrr_staff` | Revenue Recovery membership and role per Auth user |
| `public.nrr_clients` | Client businesses (with primary contact) |
| `public.nrr_client_access` | Which operators/viewers may access which clients |
| `public.nrr_audit_events` | Append-only audit trail written by triggers |
| `public.nrr_staff_role`, `nrr_access_level`, `nrr_client_status` | Enum types |
| schema `nrr_private` | RLS helpers, triggers, `grant_staff` / `deactivate_staff` (not exposed via the API) |
| `public.nrr_contacts` *(2B)* | A client's customers, with eligibility evidence and contact-frequency fields. `unique (client_id, email)` |
| `public.nrr_contact_imports` *(2B)* | Import history, counts, column mapping and issue codes (no customer values) |
| `public.nrr_contact_suppressions` *(2B)* | Per-client suppressions by email; immutable except an admin lift with reason |
| `public.nrr_segments` *(2B)* | Saved segment filters (archived, never deleted) |
| `public.nrr_contact_events` *(2B)* | Append-only per-customer history |
| RPCs *(2B, security invoker)* | `nrr_import_contacts_batch`, `nrr_list_contacts`, `nrr_segment_preview`, `nrr_contact_stats`, `nrr_contact_analysis`, `nrr_match_contacts` |

Key rules enforced in the database:

- RLS is enabled on every `nrr_` table. `anon` has no privileges, and non-staff authenticated users see nothing.
- Clients can't be deleted through the API. Archiving sets `archived_at` and `status_before_archive` via a trigger.
- `id`, `created_by` and `created_at` can't be changed or spoofed. `created_by` is always the signed-in user.
- Commission must be greater than 0% and no more than 50%. Lengths and formats are checked.
- Every client create/update/archive/restore is audited with staff member, action, client and timestamp. Staff and access changes are audited too. Owners/admins read the whole log; other staff read events only for clients they can see. Nobody can edit or delete audit rows through the API.
- Future client-owned tables (customers, campaigns, leads, sales, commissions) must carry `client_id` → `nrr_clients.id`. The plan in `supabase/plans/` shows the composite-key pattern for keeping records from mixing between clients.

## Verification

| Check | Result |
| --- | --- |
| TypeScript, ESLint, production build (live and demo) | Pass |
| Unit/component tests (Vitest) | 414/414 |
| RLS suite for the workflow migration (local PostgreSQL) | 40/40 |
| Live mode, signed out (browser): pages redirect, NRR APIs 401, no demo content | 18/18 |
| Demo-mode browser suites (login, database, NRR 01–04, Brevo draft) against local mocks | 293/293 |
| RLS suites on local PostgreSQL: 2A + 2B | 34/34 + 51/51 |
| Same RLS suites on real Supabase (rolled-back transactions) | 34/34 + 51/51 |
| Direct-API attack tests on real Supabase: 2A + 2B | 27/27 + 33/33 |
| Browser E2E on real Supabase: 2A + 2B | 43/43 + 61/61, no console errors, no external requests from the browser |
| 5,000-contact import | 5,000 created; about 18–26 s; no main-thread task over 1 s |
| Milestone 1 demo-mode browser flow | Pass |
| Other applications' tables (structure, RLS, policies, triggers, rows, data checksums, grants) vs. pre-2A baseline | Unchanged |

## Security notes and limitations

- **Public sign-up is enabled on the shared Auth project.** It's safe for Revenue Recovery, because an account grants no access without `nrr_staff`, and this was tested. Disabling it (Authentication → Sign In / Providers → "Allow new users to sign up") would reduce noise, but it's a shared setting: confirm Nexai HQ doesn't need it first.
- **No MFA yet.** Planned for Milestone 7; recommended before real client data volumes grow.
- **Staff and access management is SQL-only** (`grant_staff`, `nrr_client_access`). A team-management screen is planned.
- **Password reset** uses the Supabase dashboard. The app has no "forgot password" flow, because that would send emails.
- **Rate limiting** relies on Supabase Auth's built-in limits (live mode). Demo-mode limits are in-memory per server instance.
- **Session cookies** are the standard `@supabase/ssr` cookies (readable by page JavaScript, as Supabase's browser client requires). A strict Content-Security-Policy is recommended in Milestone 7.
- **Customer data lives only in Supabase.** CSV files are parsed in the browser and never uploaded or stored. There is no export or bulk-delete feature, no customer data in logs or analytics, and nothing is sent to AI, Make.com or Brevo.
- **The import's duplicate check** (`nrr_match_contacts`) only answers for emails the caller supplies, and only for clients they can access. Tests confirmed other staff and outsiders learn nothing.
- **Contacts can't be deleted through the app.** Handling a GDPR erasure request is a database-admin task for now and needs a documented procedure, which should also cover the per-contact history. Recommended before real data.
- **Dates are read as UK day-month-year.** A US-format file (MM/DD) with days ≤ 12 would be misread. The preview shows mapped dates so this can be caught, but it isn't detected automatically.
- **Eligibility review is one contact at a time**, by design, so nobody can mark a whole database eligible at once. Bulk review tooling would need careful design.
- Supabase's security advisor reports no issues for `nrr_` objects. Its 6 informational notes concern the existing `hq_*` tables (RLS on, no policies — deny-all by design) and were left unchanged.

## Roadmap

1. Dashboard foundation, Arctic Blue design, client management ✓
2. **2A** Supabase, staff authentication, RLS, audit ✓ · **2B** customer databases, eligibility, suppression, segments ✓
3. AI Campaign Studio and Make.com NRR 01/02
4. Brevo integration, drafts, approvals and sending controls
5. Reply analyser, interested leads, human follow-up tracking
6. Manual revenue tracking, sales attribution, commissions
7. Security review (MFA, CSP, team management), end-to-end testing, production readiness, first-client pilot
