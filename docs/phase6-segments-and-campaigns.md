# Phase 6: customer segments and multiple campaigns per database

**Status (5 Dec 2026): database update applied to the live project; app on Vercel Preview only. Not merged or deployed to Production.**

**Live database:**
- Migration `20261207120000_nrr_segment_campaigns` was applied after an in-database snapshot. The snapshot is `nrr_backup_20261205`, holding `nrr_campaigns` and `nrr_segments`, with access revoked from the API roles. Remove it once you're satisfied.
- **Checks afterwards:**
  - existing campaigns unchanged, and Brevo draft records 2 and 3 untouched;
  - 0 campaigns linked to a segment;
  - Row Level Security and 4 policies on the new table, with no anon access;
  - all 6 new functions are invoker-only and limited to signed-in users;
  - no new security warnings.
- **Rehearsal:** a full run as the signed-in owner, inside a transaction that was rolled back, so nothing was kept. Results:
  - **Segments and members:** creating segments, applying membership (Website 70 and Software 50), summaries, member search and filters all worked.
  - **Exclusions:** an exclusion survived recalculation.
  - **Linked campaign audience:** a linked campaign's audience showed 69 members (one excluded) with 0 eligible, because every contact is still unverified, so its export returned 0 rows.
  - **Older campaigns:** the existing campaign shows as unlinked and exports nothing.
  - **Guards:** changing a campaign's segment link and sharing a Brevo list were both refused.

## 1. What it does

**Segments (Customer Databases → Segments).**
- NRR groups customers from the values actually stored in their records. It uses the field with the best coverage: previous service, then category, then customer type.
- Each value with at least 3 customers becomes a suggested group. Rarer values are combined into "Less common …".
- Customers with more than one value get their own group, and so do customers with nothing recorded. The page states these limitations instead of guessing.
- Nothing is hardcoded for any industry. AI never decides who is in a group.
- The owner saves a suggestion as a segment, then:
  - renames it, or changes its values or purchase window;
  - recalculates it;
  - searches and filters its members;
  - excludes members (with a reason) and includes them again.
- Exclusions survive recalculation.
- **"How the numbers add up"** explains overlaps:
  - the number of unique customers;
  - how many customers are in exactly one group, and how many are in more than one;
  - why the group sizes add up to more than the database total;
  - which group combinations those customers fall into.
- **Fictional Nexai Digital data (200 unique customers):**
  - groups: Professional Website 74, Custom Business Software 50, AI Agents & Automation 43, Other Digital Services 35, more than one service 6, service missing 4;
  - the groups add up to 212 because the 6 multi-service customers are each counted 3 times (two services plus "more than one service"): 4 are Website + AI, and 2 are Software + Website;
  - 194 customers are in exactly one group;
  - every count matches an independent recount of the raw records.
- Each segment shows its total and its eligible, unverified, ineligible and suppressed counts, plus the latest purchase and a recommended opportunity.
- **Eligibility is calculated separately from segment membership.** Being in a segment never makes anyone eligible, and suppression always wins.
- The older filter segments still work and are listed as "Filter segments".

**Campaigns per segment (Customer Databases → "Create campaigns for segments").**
- The NRR 01 recommendation is matched to a real saved segment. The page shows that segment's real counts next to the AI's reason, strategy and missing information.
- The owner picks up to 3 segments, edits each strategy, and previews one NRR 02 draft per segment.
- Each draft is saved only when the owner approves it. Nothing is created automatically.
- The NRR 02 request keeps the same 8 fields. Only the values of `target_segment` (the segment name) and `campaign_strategy` (owner text with no PII) change.
- The Make.com scenario does not need changing.
- A saved campaign is permanently linked to its segment. The database refuses any change to that link.
- NRR 03 receives the linked segment's own total and eligible counts. `marketing_eligibility_verified` is still always false.
- Older, unlinked campaigns behave exactly as before.

**Audience (Campaign Studio → each campaign).**
- Shows the campaign, its target segment, the counts by eligibility, the people you excluded, the overlaps with other draft campaigns, the campaign's Brevo list and the Brevo draft status.
- **Recipients are always:**
  - this segment's **verified eligible, non-excluded** members only;
  - one per email address;
  - without people from the overlapping campaigns you tick. Campaigns that already have a Brevo list or draft are ticked by default, so nobody is emailed twice.
- **Sync audience to Brevo (NRR 05; the main path):**
  - owner or admin only, after a confirmation tick;
  - sends the recipients to a Make.com scenario that fills the campaign's **own** Brevo list. There is one folder per client and one list per campaign; the list name ends with the campaign id.
  - The first sync creates the list. Later syncs replace its contacts, so people who are no longer eligible drop out.
  - The list id and counts (no personal data) are recorded on the campaign. A database rule stops two campaigns from sharing a list.
  - It never sends, schedules or changes a Brevo campaign. You choose the list as the draft's recipients in Brevo and send it yourself.
  - Contract for the Make scenario: `docs/nrr05-audience-sync-contract.md`. The scenario isn't built yet; until `MAKE_NRR05_WEBHOOK_URL` is set, the panel says so and shows the CSV.
- **CSV export (optional fallback):** the same recipients as a CSV (EMAIL, FIRSTNAME, LASTNAME) for a manual Brevo import. It is never uploaded.
- An unlinked campaign has no audience. **No campaign ever falls back to the whole database.**

**Campaign Studio.**
- Client filter, segment badges, status badges ("Brevo draft", "Brevo list ready", "Audience reviewed"), previous/next navigation, and the linked segment and strategy on the overview.
- The Phase 3 editing, checks and previews are unchanged.

**Not changed:**
- the Make.com scenarios and the NRR 01–04 contracts (NRR 01 and 02 still never receive names or email addresses);
- the Brevo draft records (including draft 2);
- reply capture (still off);
- the Marketing HQ `hq_*` tables;
- sending: nothing sends or schedules email.

**Demo mode:** the segments workspace and audience panel need the live database, so demo mode shows the existing pages.

## 2. Database change (only what the feature needs)

`20261207120000_nrr_segment_campaigns.sql`, applied on top of `20261206120000` (live):

- **`nrr_segments`:** adds `kind` (`filter` default / `membership`), `rule`, `opportunity` and `recalculated_at`. Existing segments become `filter` and are unchanged.
- **New table `nrr_segment_members`:**
  - explicit members with matched values and exclusions;
  - row level security per client: view to read, manage to change;
  - excluded rows can't be deleted;
  - exclusions and re-inclusions are audited by contact id only.
- **`nrr_campaigns`:**
  - adds `segment_id` (nullable; it can't change once set), `campaign_strategy` and `audience` (the last CSV export and Brevo sync, ids and counts only). All existing campaigns keep `segment_id = null`;
  - a unique index stops two campaigns from recording the same Brevo list.
- **New functions** (all SECURITY INVOKER, so RLS applies; not executable by `anon`):
  - `nrr_segmentation_facts`
  - `nrr_segment_apply_membership`
  - `nrr_segment_summaries`
  - `nrr_segment_member_list`
  - `nrr_campaign_audience`
  - `nrr_campaign_audience_export`
- **No existing rows are modified.** It is free-tier friendly: no extensions, no jobs.

**Verified locally** (PostgreSQL with the Supabase stub):
- all migrations apply in order;
- 10 SQL suites pass, **354 checks** (44 for Phase 6);
- the Phase 6 rollback removes every Phase 6 object and its migration row;
- the migration then re-applies cleanly.

**Rollback:** `supabase/rollbacks/20261207120000_nrr_segment_campaigns.rollback.sql`.
- It refuses to run once membership segments or linked campaigns exist.
- After real use, roll back by restoring the backup.

## 3. Deployment steps (each needs the owner's approval)

1. Review the branch `claude/phase-6-segmentation` on its Vercel Preview.
2. **Backup:** take a fresh logical backup, as in `phase5-migration-and-backup-plan.md` §2, and verify it.
3. **Apply** `20261207120000_nrr_segment_campaigns.sql` to the live project. Then check:
   - `select count(*) from nrr_segments where kind = 'filter'` equals the previous segment count;
   - `select count(*) from nrr_campaigns where segment_id is not null` returns 0;
   - the security advisor shows no new warnings.
4. Open a preview deployment from the branch and run the checklist below.
5. **NRR 05:** ChatGPT builds the Make scenario from `docs/nrr05-audience-sync-contract.md`. Then add `MAKE_NRR05_WEBHOOK_URL` in Vercel (Preview first), with your approval, and test it with the fictional client.
6. Merge to `main`. Production deploys after you review it.
7. Leave `nrr_backup_20261203` until you approve removing it.

## 4. Manual checklist (on a preview, using the fictional Nexai Digital client)

1. **Segments page:**
   - shows the suggested groups from `previous_service`;
   - "How the numbers add up" shows 200 unique customers, 194 in one group and 6 in more than one, with group sizes adding up to 212;
   - the limitations (empty category and type fields, unknown eligibility) are listed.
2. **Save a segment:**
   - save "Professional Website";
   - open it and search for a member;
   - filter by Unverified;
   - exclude one member with a reason, recalculate, and check the exclusion stays.
3. **Edit the segment:** rename it, untick a value and save. The member count changes to match.
4. **Customer Databases:**
   - the NRR 01 card shows the matched segment and its real counts;
   - preview campaigns for 2 segments. The copy is different and each `target_segment` is the segment name;
   - save one and discard one. Only one campaign appears.
5. **Campaign Studio:**
   - the new campaign shows its segment badge;
   - the older campaigns show "No segment linked", and their audience panel offers no export;
   - previous/next and the client filter work.
6. **Audience panel:**
   - counts match the segment page;
   - eligible excludes suppressed and unverified customers;
   - while every fictional contact is unverified, the export is unavailable ("No member of this segment is verified eligible").
7. **Brevo sync:** once NRR 05 exists, and only after verifying a few fictional contacts in a **test-only** copy:
   - sync one campaign. Brevo shows a folder "NRR | Nexai Digital" with one list for that campaign, holding only those contacts;
   - sync again: the same list is reused, not duplicated;
   - sync a second campaign whose segment overlaps. The shared people are left out by default, and it gets its own list;
   - no campaign changes, and nothing is sent or scheduled.
   The CSV fallback should hold the same contacts, with the 3 columns.
8. **NRR 03:** prepare a Brevo draft for the segment campaign. Make receives the segment's counts, and the draft is created unsent. Draft 2 is untouched.
9. **Regression:** check that clients, imports, eligibility review, the existing campaigns, replies, leads, revenue and reports all still work. Check every page on an Android phone.
