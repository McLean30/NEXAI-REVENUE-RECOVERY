# Nexai Revenue Recovery

Internal operations platform for **Nexai Digital** to run AI-assisted customer
reactivation campaigns for multiple UK small and medium-sized businesses — from
client onboarding through campaigns, interested enquiries, verified sales and
commission.

> **Status: Milestone 1 — dashboard foundation, Arctic Blue design and client
> management.** The app runs entirely on **fictional demonstration data**. There
> is no database connection, no real authentication and no external integration.

---

## Quick start

Requirements: Node.js 20.9+ (developed on Node 22) and npm.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:3000. No environment variables or API keys are needed.

Production build preview:

```bash
npm run build
```

```bash
npm start
```

## Scripts

| Command             | What it does                                                        |
| ------------------- | ------------------------------------------------------------------- |
| `npm run dev`       | Development server                                                  |
| `npm run build`     | Production build                                                    |
| `npm start`         | Serve the production build                                          |
| `npm run typecheck` | Generate route types and run the TypeScript compiler                |
| `npm run lint`      | ESLint (Next.js core-web-vitals + TypeScript rules)                 |
| `npm test`          | Unit and component tests (Vitest + Testing Library)                 |
| `npm run verify`    | typecheck → lint → test → build                                     |
| `npm run db:verify` | Apply the Supabase migrations to a throwaway **local** PostgreSQL database and run the RLS smoke test (needs `psql` and a local server; see below) |

---

## Demo mode (Milestone 1)

Demo mode is always on in Milestone 1, and the UI says so on every page.

| Aspect | Behaviour |
| --- | --- |
| Data | Fictional businesses, people and figures in `src/lib/demo/seed.ts`. Emails use reserved `.example` domains; phone numbers use Ofcom's drama ranges. |
| Client changes | Add, edit, archive and restore are **interactive** and **persisted in this browser's `localStorage`** (key `nexai-rr:demo-data:v1`). They survive a refresh, are not shared with other browsers or devices, and are never sent to a server. |
| Reset | "Reset demo data" (sidebar, mobile menu, or Settings) restores the original fictional dataset. |
| Real-data safeguards | Client forms only accept contact emails on reserved fictional domains (`*.example`, `*.test`, `*.invalid`, `example.com/.org/.net`) and require a "these details are fictional" confirmation. Customer data cannot be imported at all. |
| Sign-in | "Nexai Demo User" is a placeholder. **There is no authentication.** Demo mode is not secure and must not hold real data. |
| Integrations | None. The code contains no calls to Make.com, Brevo, OpenAI, Gmail or Outlook, and sends no emails. Browser tests confirmed the app makes no requests to any external host. |
| Figures | Overview totals are derived from the demo records (e.g. 4 current clients, 3 active campaigns, 32 interested enquiries, £12,450 recovered, £517.50 outstanding commission) and are labelled as demo data. |

`localStorage` is not secure storage. Real client and customer data belongs only
in the secured Supabase database planned for Milestone 2.

---

## What's included

- **Overview** — portfolio summary cards, Today's Priorities, Recent Campaigns (all labelled demo).
- **Clients** — searchable, filterable list (status chips, industry, sort; table on wide screens, cards on phones and tablets); add and edit forms with validation and an accessible error summary; a client workspace page (overview, contact, services, commercial terms, campaign history, enquiries, revenue and commission, follow-up activity); archive and restore (no hard delete).
- **Placeholder sections** — Customer Databases (M2), Campaign Studio (M3), Replies & Leads (M5), Revenue & Commissions (M6). Each explains planned features and safeguards; planned actions are visibly disabled.
- **Settings** — data mode explanation, demo reset, planned settings areas and a presence-only check of environment variables (values are never displayed).
- **Responsive shell** — collapsible dark-navy sidebar on desktop; top bar, slide-in menu and bottom tab bar on phones and tablets.

## Project structure

```
src/
  app/                      Routes (App Router)
    page.tsx                Overview
    clients/                List, new, [clientId], [clientId]/edit
    customer-databases/ campaign-studio/ replies-leads/ revenue-commissions/ settings/
  components/
    ui/                     Buttons, cards, badges, form controls, dialog, toasts, skeletons
    layout/                 App shell, navigation, wordmark, demo banner
    dashboard/              Overview widgets
    clients/                Client list, form, detail, editor
    placeholders/           Shared "planned section" layout
  lib/
    types/domain.ts         UI domain types and status vocabularies
    types/database.ts       Row types matching the Supabase schema
    validation/client.ts    Zod schema and demo-mode safeguards
    clients/                Pure filtering and metrics logic
    data/                   ClientRepository interface, demo store, DB row mapper
    demo/seed.ts            Fictional demo data
    integrations/registry.ts  Descriptive list of planned integrations (no network code)
    commission.ts           Deterministic commission arithmetic (integer pence)
    format.ts               en-GB / Europe/London formatting
    config.ts               Data mode and env presence checks
supabase/migrations/        Planned database schema with Row Level Security
scripts/db/                 Local migration and RLS verification
tests/                      Vitest unit and component tests
```

### Data layer

UI components read data through `useClientData()` and write through a
`ClientRepository` (`src/lib/data/client-repository.ts`). Milestone 1 supplies
`demoClientStore`. Milestone 2 should add a Supabase implementation that runs
**on the server** (Server Actions / Route Handlers) with the signed-in user's
session, and swap it in behind the same interface. `client-mapper.ts` already
converts between database rows and UI types, and is covered by tests.

### Next.js 16 notes

- `cacheComponents` is enabled. Dynamic `params` are awaited inside `<Suspense>`, and path-reading navigation is wrapped in `<Suspense>`.
- Next.js keeps up to three recent pages mounted but hidden (React `<Activity>`). The client form resets itself after a successful save so "Add client" always starts empty, while unsaved drafts are kept.
- The version-specific docs are in `node_modules/next/dist/docs/` (see `AGENTS.md`).

---

## Database plan (Supabase)

`supabase/migrations/20261125000000_initial_schema.sql` defines the planned
multi-client schema. It is **prepared, not applied** to any real Supabase project.

**Tables:** `internal_users`, `clients`, `client_staff_access`, `client_contacts`,
`customer_records`, `suppression_entries`, `campaigns`, `campaign_approvals`,
`campaign_events`, `interested_leads`, `follow_up_activities`, `sales_records`,
`commission_records`, `integration_references`, `audit_events`.

**Design principles**

- Every client-owned row has a `client_id`. Child tables use **composite foreign keys** (`(parent_id, client_id)`), so a lead, sale or event can't be attached to another client's records.
- **Row Level Security on every table.** Access comes from `auth.uid()` plus the `client_staff_access` table, never from a `client_id` sent by the browser. Owners and admins see all clients; operators see only assigned clients; viewers are read-only; anyone without an active staff profile sees nothing; `anon` has no table access.
- Clients are archived, not deleted (no delete policy). Approvals, campaign events and the audit log are append-only.
- Trigger-written `audit_events` for business tables. `customer_records` is deliberately excluded so customers' personal data isn't copied into the log.
- Money is integer pence. `commission_records` snapshots the rate and computes commission in the database with the same round-half-up rule as `src/lib/commission.ts`.
- `integration_references` stores external IDs only — never secrets.
- Marketing eligibility (`marketing_basis`, consent evidence) and per-client suppression lists are first-class.

**Local verification.** `npm run db:verify` creates a scratch database, loads a
minimal stand-in for Supabase's `auth` schema and API roles
(`scripts/db/supabase-auth-stub.sql`), applies the migrations and runs
`scripts/db/rls-smoke-test.sql`. The test covers 15 checks, including
cross-client isolation, blocked cross-client inserts, the creator access grant,
`created_by` spoofing, anon denial, audit capture and commission rounding.
Point it at your server with `PGDATABASE_ADMIN_URL` (default
`postgresql://postgres@localhost:5432/postgres`).

**Known design note for Milestone 2:** when an operator creates a client, their
access is granted by a trigger and becomes visible from the next statement. An
`INSERT … RETURNING` therefore returns no row for operators. Create clients
through a server action that inserts and then selects, or through an RPC.

The stub is **not** Supabase. RLS must be tested again against a real Supabase
project, with real auth, before any production use.

---

## Environment variables

None are needed for Milestone 1. `.env.example` lists the variables planned for
later milestones:

| Variable | Milestone | Exposure |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | 2 | Public |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 2 | Public (RLS-protected) |
| `SUPABASE_SERVICE_ROLE_KEY` | 2 | **Server only** |
| `MAKE_NRR01_WEBHOOK_URL`, `MAKE_NRR02_WEBHOOK_URL` | 3 | **Server only** |
| `MAKE_NRR03_WEBHOOK_URL`, `BREVO_API_KEY` | 4 | **Server only** |
| `MAKE_NRR04_WEBHOOK_URL` | 5 | **Server only** |

Never prefix a secret with `NEXT_PUBLIC_`. Never commit `.env.local`.

## Security notes

- Security headers: `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy and a restrictive `Permissions-Policy`. The `X-Powered-By` header is removed. Pages are marked `noindex`.
- No secrets exist in the repository or in browser code.
- Demo mode is **not** a security boundary. Real authentication, authorisation and storage must be configured and tested in Milestone 2 before any real client or customer data is entered.

## Roadmap

1. **Dashboard foundation, Arctic Blue design, client management** ← current
2. Customer databases, eligibility and suppression, real authentication, secure database
3. AI Campaign Studio and Make.com NRR 01/02
4. Brevo integration, drafts, approvals and sending controls
5. Reply analyser, interested leads, human follow-up tracking
6. Manual revenue tracking, sales attribution, commissions
7. Security review, end-to-end testing, production readiness, first-client pilot
