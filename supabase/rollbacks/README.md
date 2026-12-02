# Rollback scripts

Manual rollbacks for the live-mode migrations. They are **not** migrations: the
Supabase CLI never runs this folder. Run one only after deciding to undo a
migration, in the Supabase SQL Editor, in this order:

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
