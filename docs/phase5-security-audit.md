# Phase 5: security audit, integration review and production readiness

Audit date: 3 December 2026. Branch `claude/phase-5-security-audit` (based on Phase 4, commit `828ef02`).

**Scope.** Application code, database schema, functions and privileges, the Make.com and Brevo integration contracts on the app side, Vercel set-up (read-only, via GitHub commit statuses), retention, and regression.

**How it was verified.**
- Local PostgreSQL with every migration applied.
- Mocked HTTP only.
- Read-only queries and advisors against the live Supabase project.

**What was not done.**
- No live migration was applied.
- No webhook was called.
- No Brevo campaign was touched.
- No Vercel setting was changed.

**Replies system: ON HOLD.** Automatic reply capture, mailbox connections, inbound parsing and automatic analysis or responses remain inactive. Manual NRR 04 (paste a reply, analyse it) is unchanged.

---

## 1. Overall assessment

The application is **well-defended for a single-owner internal tool**:
- every Server Action and API route requires an authenticated owner session;
- all data access runs as the signed-in user under Row Level Security;
- no service-role key exists in the app;
- the database enforces client isolation, suppression precedence and audit immutability independently of the UI.

No **critical** or **high** application vulnerability was found.

**Two medium issues need owner action outside the code before real-client use:**
- **Make.com webhooks are unauthenticated.** Anyone holding a webhook URL can trigger NRR 01–04, including NRR 03, which creates Brevo drafts.
- **The live Supabase database is shared with the Nexai HQ app** (`hq_*` tables). This affects blast radius, backups and the migration risk.

**Not Production-ready yet.** The system should not be called Production-ready for real clients until:
1. Make.com webhook authentication is enabled;
2. the Phase 2–5 migrations have been applied after a verified backup;
3. the manual Android checklist has passed on the live deployment.

## 2. Findings by severity

| # | Severity | Area | Finding | Impact | Fix / status |
|---|---|---|---|---|---|
| F1 | **Medium** | Make.com | Webhook calls carry no authentication. Make.com accepts any POST to the URL. | Leaked URL → anyone can run AI scenarios (cost) or create Brevo **drafts** via NRR 03. Drafts have no recipients and are not sent, but they could clutter Brevo or confuse the owner. | **App fix implemented:** optional `MAKE_WEBHOOK_API_KEY` sent as `x-make-apikey`. A malformed key fails closed. **Owner action:** enable API-key auth on each Make webhook (§4). |
| F2 | **Medium** (operational) | Supabase | Live project `owjllllafgxokjwuqjlr` also hosts the Nexai HQ app (`hq_*` tables, RLS on, no policies). | A bad migration or restore affects both apps. Backups and restores must cover or exclude HQ deliberately. | Documented in the migration and backup plan. Long-term: a dedicated NRR project (Free allows two active projects). **Needs approval.** |
| F3 | Low | Supabase | `nrr_session_check()` is executable by `anon` (flagged by the Supabase advisor). Caused by Supabase default privileges; `revoke … from public` did not cover `anon`. | None today: it returns nothing without `auth.uid()`. Unneeded attack surface. | **Migration `20261206120000_nrr_security_hardening.sql`** revokes it from anon. Tested locally; **not applied**. |
| F4 | Low (hardening) | Supabase | Phase 4 grants `nrr_capture_inbound_reply` to `anon` and `authenticated`. | Capture is secret-gated and disabled in the database, but the function is reachable while the replies feature is on hold. | The same migration revokes it from all API roles. Re-granting is now an explicit activation step. |
| F5 | Low | Supabase Auth | Leaked-password protection (HaveIBeenPwned) is off (advisor WARN). | A weak, breached owner password would not be rejected. Mitigated by the sign-in throttle and the single owner account. | Dashboard setting. It appears to require a **paid plan**, so it is **not enabled** (Free only). Use a long, unique password instead. |
| F6 | Low | HTTP | No HSTS header and no framing CSP (X-Frame-Options was already DENY). | Downgrade and clickjacking defence in depth. | **Implemented:** `Strict-Transport-Security` (2 years) and CSP `frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`. Script and style sources are deliberately not restricted, so Next.js keeps working. A full nonce-based CSP is future work. |
| F7 | Low | Local tests | The local Supabase stub did not mirror Supabase's default EXECUTE grants, so tests could not detect anon exposure. | False confidence in privilege tests. | **Fixed:** the stub now mirrors `pg_default_acl`. The new `nrr-phase5-test.sql` enforces a privilege allowlist. |
| F8 | Info | Config | `BREVO_API_KEY` appears in the Settings status list but is never read by the app. | If set on Vercel, it is an unused secret on the server. | Recommend removing it from Vercel. **Needs approval;** the code is unchanged. |
| F9 | Info | Supabase | SECURITY DEFINER guards answer "belongs to a different client" for any foreign UUID. | Reveals that an ID exists in another client; IDs are random v4 UUIDs. | Accepted (negligible). |
| F10 | Info | Retention | The inbound purge runs only when a message is captured (no scheduler). | With capture off there is nothing to purge. If capture is activated and then goes quiet, old excerpts stay until the next capture. | Documented. If capture is ever activated, add a pg_cron job (available on Free) or a manual purge step. |

**No issues found in:**
- IDOR and cross-client access: tested in SQL as another client's operator, covering read, update, insert, link, move and RPC.
- Mass assignment: database guards freeze `client_id` and email; the database sets audit and verification dates.
- Privilege escalation: an operator can't grant itself client access; viewers can't write.
- File upload: parsing happens in the browser, with size, row and column limits, zip-bomb budgets, DOCTYPE rejection and formula-cell blanking; the server re-validates with zod.
- Push SSRF: endpoint allowlist, https only, no credentials or ports.
- Error disclosure: generic messages; database `P0001` business messages only.
- Log PII: logs carry codes and timings only (tested).
- Open redirects: `safeNextPath`.
- Demo/live separation: demo actions require `IS_DEMO_MODE` and the demo cookie.

## 3. Area-by-area results

**Authentication and sessions.**
- Password-only sign-in for one `NRR_OWNER_EMAIL`, with an active `nrr_staff` owner row required.
- `getUser()` is verified with Supabase Auth.
- Session limits are enforced in the database: 30 days absolute, 7 days idle.
- Cookies: HttpOnly, SameSite=Lax, Secure in production.
- Sign-in throttling is shared across instances via `nrr_login_throttle` and a server secret.

**Authorisation.**
- 45 Server Actions: 40 call `authorise()` (or `getStaffAccess`); the 5 exceptions are the live and demo sign-in/sign-out actions (expected) and the demo customer search (`IS_DEMO_MODE` + demo cookie).
- API routes: `authoriseLiveRequest` (same-origin + session + staff role) or the demo handlers.
- `/api/*` returns 401 in the proxy without a session.
- The inbound route answers 404 unless `NRR_INBOUND_REPLIES_ENABLED` is exactly `true`.

**RLS and isolation.**
- Every `nrr_*` table has RLS on.
- `anon` holds no table privileges and no policies.
- `nrr_private` is unreachable for `anon`.
- Every SECURITY DEFINER function pins `search_path`.

All of this was checked live (read-only) and enforced by the automated test.

**Suppression.** Even the owner cannot mark a suppressed customer `verified_eligible`; the database raises an error. Active suppressions cannot be deleted. Bulk review excludes suppressed customers.

**Audit.** `nrr_audit_events` cannot be updated or deleted by API roles.

## 4. Make.com (NRR 01–04): findings and steps to secure

**Application side (verified with mocked responses):**
- URLs come only from server environment variables. Only `https://*.make.com` is accepted; there are no redirects, a 50 s timeout and a response size limit.
- Responses are parsed defensively. NRR 01/02 accept the existing JSON shapes; the ChatGPT prompt changes are **not** assumed to be active.
- Duplicates and replays:
  - NRR 03 refuses a second draft unless deliberately confirmed;
  - an uncertain outcome is recorded and blocks blind retries;
  - per-session, per-IP and hourly limits apply, with one draft at a time and no automatic retries.
- Logging records codes, status and timing only: never URLs, payloads or keys.
- NRR 03 always sends `test_mode: true`, `human_approved: false`, `draft_only: true`, `human_draft_approved: true`, together with truthful eligibility counts from the database.
- The draft response is rejected unless it reports `campaign_status: "draft"` with `sent`, `scheduled` and `recipients_attached` all false. Anything else raises an "uncertain" or "critical" alert.
- **The app has no code path that sends or schedules email.**

**What the app cannot guarantee.** What the Make scenario does with the request is outside the app's control. "Sending stays impossible" depends on the NRR 03 scenario never calling Brevo's send or schedule endpoints, and never attaching lists.

**Steps for the owner. Do not change scenarios until approved.**
1. In Make.com, open each NRR webhook (01, 02, 03, 04). Under **Webhook → Advanced settings → API key authentication**, add one long random key. A Make "Keys" entry of type API key works, shared across the four webhooks.
2. In Vercel (Production and Preview), set `MAKE_WEBHOOK_API_KEY` to the same value. It must be 16–256 printable characters with no spaces. Redeploy (needs approval). The Settings page shows "configured" for it.
3. Test with a fictional client: NRR 01 analyse. Then temporarily set a wrong key in Preview and confirm the app shows "rejected" while Make logs show a 401.
4. Optionally, restrict webhook IPs to Vercel's egress. Vercel doesn't publish fixed egress IPs on Hobby, so the API key is the practical control.
5. In the NRR 03 scenario, add a filter after the webhook: continue only if `draft_only = true` **and** `test_mode = true`. Make sure no module calls Brevo "send campaign now" or "schedule", and that no list or segment is attached.
6. Treat the webhook URLs as secrets. If one ever appears in logs or screenshots, regenerate it in Make and update Vercel.

## 5. Brevo safety

**Verified in code and contracts:**
- Drafts are created only through NRR 03 after an explicit, confirmed owner action.
- The app sends no recipients or lists.
- `BREVO_API_KEY` is never read; no Brevo API host appears anywhere in `src`.
- Personalisation:
  - the app stores `[[NRR_FIRSTNAME]]` and converts it to Brevo's `{{ contact.FIRSTNAME|default:"there" }}`;
  - drafts still containing the temporary marker, or any contact details, are refused before sending.
- Sender and Reply-To `info@nexai-digital.com` is configured in Make and displayed for information only.
- Test vs live: `test_mode: true` is always sent, and the UI labels drafts as test drafts.

**Needs live verification** (read-only, in the Brevo UI, by the owner):
- draft ID 2 still shows status *Draft* with no recipients;
- the unsubscribe footer or link is present in the Brevo template. The app does not insert one, and Brevo blocks sending without it.

Brevo draft ID 2 was **not** touched.

## 6. Vercel: two projects

Read-only evidence from GitHub commit statuses on the same repository:
- **Both `nexai-revenue-recovery` and `nexairr` build every push** to every branch, `main` included.
- `main` (61d421e) has 8 deployments in `nexai-revenue-recovery`, mostly redeploys, and 2 in `nexairr`.

**Which project serves the Production domain can't be determined from GitHub.** The owner must check *Vercel → Project → Settings → Domains* for each.

**Risks:**
- duplicate builds;
- two sets of environment variables that can drift (for example, one still in demo mode, or holding old webhook URLs);
- two public URLs to protect;
- Preview deployments of feature branches run with whatever Preview environment each project has.

If Preview uses the live Supabase project and live Make URLs, a Preview build of an unreviewed branch can write live data. Owner sign-in is still required.

**Recommendations (need approval; nothing changed):**
1. Choose one project as the long-term home. `nexai-revenue-recovery` matches the repository name and has the most deployment activity.
2. In the other project, disconnect Git (Settings → Git) instead of deleting it, until its domain is confirmed unused.
3. Turn on **Deployment Protection** (Vercel Authentication) for Preview. It is free on Hobby for preview URLs.
4. Give Preview **demo mode** (`NRR_DEMO_MODE=true`) or a separate Supabase project. Never give it the live Make or Brevo webhooks.
5. Compare variable *names* in both projects against `getServerConfigStatus()`. Remove unused ones (`BREVO_API_KEY`, old demo variables in Production).

## 7. Retention and privacy

| Data | Where | Kept | Automatic deletion? |
|---|---|---|---|
| Import staging rows | `nrr_contact_import_rows` | Until the import finishes or is cancelled | **Yes**, deleted on completion (trigger) |
| Customers, eligibility evidence, suppressions | `nrr_contacts`, `nrr_contact_suppressions` | Indefinitely | No. Suppressions must be kept to honour opt-outs. |
| Customer and eligibility history | `nrr_contact_events`, `nrr_eligibility_batches` | Indefinitely | No |
| AI analyses and campaigns | `nrr_analyses`, `nrr_campaigns` | Indefinitely (AI output only; no raw request payloads stored) | No |
| Manual replies and notes, lead actions | `nrr_replies`, `nrr_lead_activities` | Indefinitely (archivable) | No |
| Revenue and commission | `nrr_revenue_entries` | Indefinitely (financial records) | No |
| Audit log | `nrr_audit_events` | Indefinitely (append-only) | No |
| Push devices | `nrr_push_subscriptions` | Until removed or failing | Disabled after repeated failures; not deleted |
| Login attempts | `nrr_private.login_attempts` | About 1 day | **Yes**, on each sign-in |
| Session activity | `nrr_private.session_activity` | 31 days | **Yes**, on session checks |
| Captured inbound replies (inactive) | `nrr_inbound_messages` | `retention_days` (default 30) | **Only when another capture runs.** There is no schedule, so "deleted after 30 days" is accurate only while capture keeps running. The docs already say so. |

**Not activated.** No new schedules were added and no records were deleted.

**Recommendation:** the owner should decide a retention period for archived replies, notes and old imports' evidence, then add a reviewed, manually run purge later.

## 8. Changes in this phase

- `src/lib/integrations/make-webhook.ts`: the optional `x-make-apikey` header, failing closed when malformed.
- `src/lib/config.ts`: presence-only status for `MAKE_WEBHOOK_API_KEY`.
- `next.config.ts`: HSTS and a framing/forms CSP.
- `supabase/migrations/20261206120000_nrr_security_hardening.sql` and its rollback: privileges only.
- `scripts/db/supabase-auth-stub.sql`: mirrors Supabase's default function grants.
- `scripts/db/nrr-phase5-test.sql` (25 checks), wired into `verify-migrations.sh`.
- `scripts/db/nrr-phase4-test.sql`: simulates the documented capture activation grant inside its rolled-back fixture.
- `tests/phase5-security.test.ts` (7 tests).

## 9. If automatic reply capture is ever activated (not now)

This needs a separate, explicit approval. After the Phase 5 migration, activation requires **all** of:
1. `grant execute on function public.nrr_capture_inbound_reply(text, jsonb) to anon;`
2. `nrr_private.inbound_reply_config` updated with `enabled = true` and `secret_sha256` set;
3. `NRR_INBOUND_REPLIES_ENABLED=true`, `NRR_INBOUND_SIGNING_SECRET` and `NRR_INBOUND_DB_SECRET` set in Vercel;
4. a scheduled purge.

If any one is missing, capture stays closed.
