# Stage 4 · Build 3 progress log: conversations, replies, handover and follow-ups

Branch `claude/nrr-multichannel-foundations` (Preview only), continuing from `13c09c6`. Production branch untouched; nothing applied to shared Supabase; Make unchanged; no live sends, schedules or notifications.

**Resume here:** see the first unchecked item in the plan below. Every milestone is committed separately.

## Plan

### Part A: Build 2 corrections (committed separately)
- [x] A1 Email send boundary: protections at final send, self-reservation excluded, exact recipient comparison (snapshot + provider list), shared cross-channel cap with concurrency control, touch ledger
- [x] A2 Native scheduling (disabled): job registry, run history, overlap protection, idempotency, manual runs, DST tests, activation/rollback scripts; expired prospect data inaccessible
- [x] A3 Dev-mode unresponsive controls: root cause found and fixed (`allowedDevOrigins`), verified on Build 1 (quotations board navigation) and Build 2 (segment starter + live estimate) pages

### Part B: Build 3
- [x] B1 Unified conversations (list, thread, lead details, notes, reminders, ambiguous review queue)
- [x] B2 Human-controlled replies (drafts, versions, approval, claims, simulate only; M365 + Textbee design)
- [x] B3 Atlas conversation assistance + client knowledge
- [x] B4 Qualification and handover
- [x] B5 Non-responder follow-up sequences
- [x] B6 Phone alerts and Needs attention counts
- [x] B7 Integration handoff docs
- [x] B8 Demo flows, screenshots, test report, push, Preview

## Findings

- **A3 dev demo:** pages opened at `http://127.0.0.1:3200` never hydrated in `next dev`. The server log showed `Blocked cross-origin request to Next.js dev resource /_next/hmr from "127.0.0.1"`; Next 16 only allows `localhost` by default. At `http://localhost:3200` the same page hydrated. Fix: `allowedDevOrigins: ["127.0.0.1"]` (development only).

- **A1 send boundary:** migration `20261222120000_nrr_send_boundary` + rollback; the replaced function bodies are saved in `nrr_private.replaced_functions` so the rollback restores them exactly. Suite `nrr-send-boundary-test.sql` 20/20; concurrency rehearsal adds an email-vs-SMS race at cap 1 (one reserved, one refused); rollback rehearsal restores Build 2 (CI 124/124, delivery 16/16, SMS controls 30/30). App: provider list comparison + `audience_changed` handling, unit tests 32/32 in `campaign-delivery.test.ts`. Residual races are listed in `docs/customer-intelligence.md`.
- **A2 scheduling:** migration `20261222130000_nrr_scheduled_jobs` + rollback. Suite `nrr-scheduled-jobs-test.sql` 38/38 (DST: clocks-forward and clocks-back days, summer/winter 08:00, London-date keys, repeated October hour). Overlap race passes. Fixed a gap: prospect scenarios stayed readable after their audit expired until cleanup ran; the policy now checks expiry and a trigger refuses writes. Owner/admin panel on Catalogue with run history and "Run now". Activation/deactivation SQL in `scripts/db/scheduling/` (not run).
- **B DB layer (committed before UI):** migrations `20261222140000_nrr_conversations` (46 checks), `20261222150000_nrr_assist_handover` (26), `20261222160000_nrr_followups_alerts` (30), each with a rehearsed rollback. Concurrency: duplicate "Simulate reply" clicks give one reply. Next: TypeScript libraries (assist, dates, qualification extraction), data layer, actions and pages.
- **B UI + demo:** conversations, thread workspace, review queue, knowledge, follow-ups, alert settings, Needs attention. Fictional seed `scripts/local-demo/seed-conversations.sql`. Browser flows 39/39 on a production build (desktop + mobile); see `docs/stage4-build3-test-report.md`.
- **B8:** pushed to `claude/nrr-multichannel-foundations` for Preview. Stop here: nothing applied to the shared database or Production.

## Final live integration build (after Build 3)
- [x] L1 Database layer: `20261223120000_nrr_live_integration` + rollback; suite `nrr-live-integration-test.sql` (55 checks).
- [x] L2 Server-only adapters: NRR 13, NRR 07 single, NRR 09C, Brevo transactional, Atlas conversation_assist, NRR 04 detail, push/handover dispatch, follow-up worker, internal endpoints; 19 unit tests and 3 local integration tests.
- [x] L3 UI: Send reply, Recheck phone, reconciliation, Atlas AI and handover delivery buttons, alert quiet hours, Integration Control Centre.
- [x] L4 Docs: `docs/live-integration.md` (definitive), `docs/live-integration-test-report.md`; full verification; push for Preview.

## Make–dashboard alignment (after the live integration build)
- [x] Migration `20261224120000_nrr_personalisation_alignment` + rollback; suite `nrr-personalisation-test.sql` (43 checks).
- [x] One renderer for every channel (`src/lib/personalisation/render.ts`); NRR 13 aligned to its existing fields; NRR 14, NRR 11B and NRR 12 adapters; NRR 07 per-message fields; NRR 10 personalisation; NRR 06 Microsoft id headers; completed-service import fields.
- [x] Personalisation preview, basis selector, Personalise button, scenario registry (8 states) in the control centre.
- [x] `docs/make-dashboard-alignment.md` (including the copy-paste Make changes) and `docs/make-dashboard-alignment-test-report.md`.
