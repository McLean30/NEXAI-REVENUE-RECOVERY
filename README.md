# Nexai Revenue Recovery

Internal operations platform for **Nexai Digital** to run AI-assisted customer
reactivation campaigns for multiple UK small and medium-sized businesses — from
client onboarding through campaigns, interested enquiries, verified sales and
commission.

> **Status: Milestone 2A — Supabase integration and secure staff authentication.**
> Client management runs on the shared Nexai Supabase project with real sign-in,
> Row Level Security and an audit log. Campaigns, replies, revenue and AI/email
> integrations are not built yet, and nothing sends email.

---

## Two modes

| | **Live mode** | **Demo mode** |
| --- | --- | --- |
| When | `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set | Either variable is missing |
| Sign-in | Required: Supabase email + password, **and** an active `nrr_staff` membership | None |
| Client data | Supabase `nrr_clients`, protected by RLS, on any device | Fictional seed data in this browser's `localStorage` |
| Campaign/revenue figures | Empty states until those milestones exist | Labelled fictional demo figures |
| Safeguards | Server-side validation, RLS, audit log | Only fictional email domains accepted, plus a "these details are fictional" confirmation |

The mode is fixed at build time. A demo build has no Supabase URL or key at all
(verified: neither appears in the demo bundle), so it cannot read or write
production data. The fictional demo clients are never uploaded to Supabase.

## Quick start

Requirements: Node.js 20.9+ (developed on Node 22) and npm.

```bash
npm install
```

```bash
cp .env.example .env.local
```

Fill in the two Supabase values (Supabase dashboard → Project Settings → API Keys),
or leave them empty for demo mode. Then:

```bash
npm run dev
```

Open http://localhost:3000.

## Signing in (live mode)

Only explicitly authorised Nexai staff can use Revenue Recovery. A Supabase Auth
account on its own grants nothing — the project's Auth is shared with other
Nexai apps, and public sign-up is currently enabled on it.

**To give someone access (including the first owner):**

1. Create their account: Supabase dashboard → **Authentication → Users → Add user →
   Create new user**. Enter their email and a strong password, and tick
   **Auto Confirm User**.
2. Grant Revenue Recovery membership in the **SQL Editor**:

   ```sql
   select nrr_private.grant_staff('person@example.com', 'owner', 'Full Name');
   ```

   Roles: `owner` / `admin` (all clients and the audit log), `operator` (clients
   assigned to them or created by them), `viewer` (read-only, assigned clients).
3. They sign in at `/sign-in`.

To give an operator or viewer access to a specific client:

```sql
insert into public.nrr_client_access (client_id, user_id, access_level)
select '<client uuid>', user_id, 'manage' from public.nrr_staff where email = 'person@example.com';
```

To revoke access: `select nrr_private.deactivate_staff('person@example.com');`.
This takes effect on their next request.

`grant_staff` / `deactivate_staff` can only be run by a database administrator
(the SQL Editor); they cannot be called through the API.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Develop, build, serve |
| `npm run typecheck` | Generate route types and run the TypeScript compiler |
| `npm run lint` | ESLint |
| `npm test` | Unit and component tests (Vitest + Testing Library) |
| `npm run verify` | typecheck → lint → test → build |
| `npm run db:verify` | Apply the migrations to a throwaway **local** PostgreSQL database and run the RLS test (refuses hosted Supabase URLs) |
| `node scripts/live-security-test.mjs` | Direct-API attack test against the real project with test accounts (see the file header) |
| `node scripts/e2e-live.cjs` | Browser end-to-end test of the live app with test accounts (see the file header) |

The live scripts need fictional test accounts, passed via `NRR_TEST_USERS_FILE`.
They create clients named `NRR TEST …`, which a database admin removes afterwards.
In this cloud sandbox Node needs `NODE_USE_ENV_PROXY=1` to reach Supabase.

---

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

Migration `supabase/migrations/20261125143030_nrr_core.sql` (applied) is additive
only:

| Object | Purpose |
| --- | --- |
| `public.nrr_staff` | Revenue Recovery membership and role per Auth user |
| `public.nrr_clients` | Client businesses (with primary contact) |
| `public.nrr_client_access` | Which operators/viewers may access which clients |
| `public.nrr_audit_events` | Append-only audit trail written by triggers |
| `public.nrr_staff_role`, `nrr_access_level`, `nrr_client_status` | Enum types |
| schema `nrr_private` | RLS helpers, triggers, `grant_staff` / `deactivate_staff` (not exposed via the API) |

Key rules enforced in the database:

- RLS is enabled on every `nrr_` table. `anon` has no privileges, and non-staff authenticated users see nothing.
- Clients can't be deleted through the API. Archiving sets `archived_at` and `status_before_archive` via a trigger.
- `id`, `created_by` and `created_at` can't be changed or spoofed. `created_by` is always the signed-in user.
- Commission must be greater than 0% and no more than 50%. Lengths and formats are checked.
- Every client create/update/archive/restore is audited with staff member, action, client and timestamp. Staff and access changes are audited too. Owners/admins read the whole log; other staff read events only for clients they can see. Nobody can edit or delete audit rows through the API.
- Future client-owned tables (customers, campaigns, leads, sales, commissions) must carry `client_id` → `nrr_clients.id`. The plan in `supabase/plans/` shows the composite-key pattern for keeping records from mixing between clients.

## Verification (Milestone 2A)

| Check | Result |
| --- | --- |
| TypeScript, ESLint, production build (live and demo) | Pass |
| Unit/component tests | 97/97 |
| RLS test, local PostgreSQL | 34/34 |
| Same RLS test on real Supabase (rolled-back transaction) | 34/34 |
| Direct-API attack test on real Supabase (`live-security-test.mjs`) | 27/27 |
| Browser E2E on real Supabase (`e2e-live.cjs`) | 43/43, no console errors |
| Milestone 1 demo-mode browser flow | Pass |
| Other tables unchanged (structure, RLS, policies, triggers, row counts, data checksums vs. pre-change baseline) | Unchanged |

## Security notes and limitations

- **Public sign-up is enabled on the shared Auth project.** It's safe for Revenue Recovery, because an account grants no access without `nrr_staff`, and this was tested. Disabling it (Authentication → Sign In / Providers → "Allow new users to sign up") would reduce noise, but it's a shared setting: confirm Nexai HQ doesn't need it first.
- **No MFA yet.** Planned for Milestone 7; recommended before real client data volumes grow.
- **Staff and access management is SQL-only** (`grant_staff`, `nrr_client_access`). A team-management screen is planned.
- **Password reset** uses the Supabase dashboard. The app has no "forgot password" flow, because that would send emails.
- **Rate limiting** relies on Supabase Auth's built-in limits.
- **Session cookies** are the standard `@supabase/ssr` cookies (readable by page JavaScript, as Supabase's browser client requires). A strict Content-Security-Policy is recommended in Milestone 7.
- Supabase's security advisor reports no issues for `nrr_` objects. Its 6 informational notes concern the existing `hq_*` tables (RLS on, no policies — deny-all by design) and were left unchanged.

## Roadmap

1. Dashboard foundation, Arctic Blue design, client management ✓
2. **2A** Supabase, staff authentication, RLS, audit ✓ · **2B** customer databases, eligibility, suppression
3. AI Campaign Studio and Make.com NRR 01/02
4. Brevo integration, drafts, approvals and sending controls
5. Reply analyser, interested leads, human follow-up tracking
6. Manual revenue tracking, sales attribution, commissions
7. Security review (MFA, CSP, team management), end-to-end testing, production readiness, first-client pilot
