# Stage 4 · Build 3 progress log: conversations, replies, handover and follow-ups

Branch `claude/nrr-multichannel-foundations` (Preview only), continuing from `13c09c6`. Production branch untouched; nothing applied to shared Supabase; Make unchanged; no live sends, schedules or notifications.

**Resume here:** see the first unchecked item in the plan below. Every milestone is committed separately.

## Plan

### Part A: Build 2 corrections (committed separately)
- [ ] A1 Email send boundary: protections at final send, self-reservation excluded, exact recipient comparison (snapshot + provider list), shared cross-channel cap with concurrency control, touch ledger
- [ ] A2 Native scheduling (disabled): job registry, run history, overlap protection, idempotency, manual runs, DST tests, activation/rollback scripts; expired prospect data inaccessible
- [x] A3 Dev-mode unresponsive controls: root cause found and fixed (`allowedDevOrigins`), to be verified on Build 1 and 2 pages

### Part B: Build 3
- [ ] B1 Unified conversations (list, thread, lead details, notes, reminders, ambiguous review queue)
- [ ] B2 Human-controlled replies (drafts, versions, approval, claims, simulate only; M365 + Textbee design)
- [ ] B3 Atlas conversation assistance + client knowledge
- [ ] B4 Qualification and handover
- [ ] B5 Non-responder follow-up sequences
- [ ] B6 Phone alerts and Needs attention counts
- [ ] B7 Integration handoff docs
- [ ] B8 Demo flows, screenshots, test report, push, Preview

## Findings

- **A3 dev demo:** pages opened at `http://127.0.0.1:3200` never hydrated in `next dev`. The server log showed `Blocked cross-origin request to Next.js dev resource /_next/hmr from "127.0.0.1"`; Next 16 only allows `localhost` by default. At `http://localhost:3200` the same page hydrated. Fix: `allowedDevOrigins: ["127.0.0.1"]` (development only).
