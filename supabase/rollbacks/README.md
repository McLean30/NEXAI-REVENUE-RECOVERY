# Rollback scripts

Manual rollbacks for the live-mode migrations. They are **not** migrations: the
Supabase CLI never runs this folder. Run one only after deciding to undo a
migration, in the Supabase SQL Editor, in this order:

0000000000. `20261212120000_nrr_reply_push.rollback.sql` (phone alerts for captured replies; run first. Removes the two
   machine functions only; devices, preferences, events and replies are kept.)
000000000. `20261211120000_nrr_campaign_delivery.rollback.sql` (live campaign delivery; run first. Refuses while any
   live draft, approval or send is recorded, so a real send's history is never silently lost.)
00000000. `20261210120000_nrr_reply_routing.rollback.sql` (reply tracking; run first. Captured
   messages and leads are kept; mailbox registrations and campaign reply references are removed.)
0000000. `20261209120000_nrr_simple_eligibility.rollback.sql` (simple eligibility.
   Customers marked eligible through the simple workflow go back to "needs review"; earlier evidence is untouched.)
000000. `20261208120000_nrr_client_deletion.rollback.sql` (client deletion.
   Removes the deletion functions only. Clients already deleted can only come back from a backup.)
00000. `20261207120000_nrr_segment_campaigns.rollback.sql` (Phase 6; Refuses
   once membership segments or segment-linked campaigns exist: restore the backup instead.)
0000. `20261206120000_nrr_security_hardening.rollback.sql` (Phase 5; privileges
   only, no data. Re-opens anonymous EXECUTE on `nrr_session_check` and
   `nrr_capture_inbound_reply`, so use it only if the hardening breaks sign-in.)
000. `20261205120000_nrr_reply_attribution.rollback.sql` (Phase 4; run first. It
   refuses to run once lead actions, captured inbound messages, customer or
   campaign links on replies or sales, or Phase 4 audit entries exist. It
   restores the Phase 2 audit rule and policy, so run it before the Phase 2
   rollback. Tested locally: all migrations, then this rollback, gives the same
   schema as Phase 3.)
00. `20261204120000_nrr_campaign_edit_tracking.rollback.sql` (Phase 3; removes the
   `content_edited_at` column and its trigger only. Campaign content is kept and
   the app falls back to showing "Updated" instead of "Edited". It doesn't
   depend on Phase 2, so it can be applied or rolled back on its own. Tested
   locally: rollback restores the schema exactly.)
0. `20261203120000_nrr_import_eligibility_review.rollback.sql` (Phase 2; refuses
   to run once phone-only contacts, bulk reviews, Phase 2 evidence values or
   Excel/provenance imports exist; the enum value `corporate_subscriber` stays
   because PostgreSQL can't remove enum values). Tested locally: all migrations,
   then this rollback, gives the same schema as before Phase 2 apart from that
   enum value; existing contacts are kept.
1. `20261202140000_nrr_push_notifications.rollback.sql` (push devices,
   preferences and notification history are removed; the audit table keeps its
   wider list of entity types so no audit history is deleted)
2. `20261202130000_nrr_owner_access.rollback.sql` (live sign-in stops working)
3. `20261202120000_nrr_campaign_workflow.rollback.sql` (refuses to run if any
   analyses, campaigns, replies or sales records exist)

Each runs in one transaction, removes only the objects its migration created,
restores the 2B audit rule and policy (workflow rollback), and removes the
migration's history entry. Both were tested locally: applying both migrations
and then both rollbacks restores the schema exactly.

## Multichannel / SMS / inbox / Atlas (branch claude/nrr-multichannel-foundations, NOT applied anywhere)

Roll back in reverse order (each file restores the earlier definitions it replaced): `20261219160000_nrr_sms_controls_and_integrations` → `20261219150000_nrr_atlas` → `20261219140000_nrr_unified_inbox` →
`20261219130000_nrr_sms_foundations` → `20261219120000_nrr_multichannel_contacts`. Verified locally: after all five, the pre-branch SQL suites pass again. Each rollback file lists
the data it removes (SMS rows, SMS leads, mobile-only contacts).
