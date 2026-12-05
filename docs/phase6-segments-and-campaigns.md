# Phase 6: customer segments and multiple campaigns per database

**Status: built and tested locally. Not deployed.**
- The migration `20261207120000_nrr_segment_campaigns.sql` has **not** been applied to the live project.
- Until it is applied, the app shows a "Phase 6 database update" notice on the Segments page. Everything that already works keeps working.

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
- Shows the campaign, its target segment, the counts by eligibility, the people you excluded, the overlaps with other draft campaigns, and the Brevo draft status.
- **Reviewed audience export:**
  - Owner or admin only, after a confirmation tick.
  - Downloads a CSV (EMAIL, FIRSTNAME, LASTNAME) of that segment's **verified eligible, non-excluded** members only.
  - People already covered by an overlapping campaign can optionally be left out. Campaigns that already have a Brevo draft are ticked by default.
  - The counts are recorded on the campaign.
  - The CSV is never uploaded and never attached to Brevo. You import it into a new, dedicated Brevo list yourself.
- An unlinked campaign has no audience. **No campaign ever falls back to the whole database.**

**Campaign Studio.**
- Client filter, segment badges, status badges ("Brevo draft", "Audience reviewed"), previous/next navigation, and the linked segment and strategy on the overview.
- The Phase 3 editing, checks and previews are unchanged.

**Not changed:**
- the Make.com scenarios and the NRR 01–04 contracts;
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
- **`nrr_campaigns`:** adds `segment_id` (nullable; it can't change once set), `campaign_strategy` and `audience`. All existing campaigns keep `segment_id = null`.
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
- 10 SQL suites pass, **351 checks** (41 for Phase 6);
- the Phase 6 rollback removes every Phase 6 object and its migration row;
- the migration then re-applies cleanly.

**Rollback:** `supabase/rollbacks/20261207120000_nrr_segment_campaigns.rollback.sql`.
- It refuses to run once membership segments or linked campaigns exist.
- After real use, roll back by restoring the backup.

## 3. Deployment steps (each needs the owner's approval)

1. Review the branch `claude/phase-6-segmentation` (3 commits on top of `main`).
2. **Backup:** take a fresh logical backup, as in `phase5-migration-and-backup-plan.md` §2, and verify it.
3. **Apply** `20261207120000_nrr_segment_campaigns.sql` to the live project. Then check:
   - `select count(*) from nrr_segments where kind = 'filter'` equals the previous segment count;
   - `select count(*) from nrr_campaigns where segment_id is not null` returns 0;
   - the security advisor shows no new warnings.
4. Open a preview deployment from the branch and run the checklist below.
5. Merge to `main`. Production deploys after you review it.
6. Leave `nrr_backup_20261203` until you approve removing it.

## 4. Manual checklist (on a preview, using the fictional Nexai Digital client)

1. **Segments page:**
   - shows the suggested groups from `previous_service`;
   - the counts add up to the database total, apart from customers counted in more than one group;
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
7. **Export:** only after verifying a few fictional contacts in a **test-only** copy:
   - confirm the CSV holds those contacts only and has the 3 columns;
   - import it into a new Brevo list by hand if you want to test.
   Nothing should send.
8. **NRR 03:** prepare a Brevo draft for the segment campaign. Make receives the segment's counts, and the draft is created unsent. Draft 2 is untouched.
9. **Regression:** check that clients, imports, eligibility review, the existing campaigns, replies, leads, revenue and reports all still work. Check every page on an Android phone.
