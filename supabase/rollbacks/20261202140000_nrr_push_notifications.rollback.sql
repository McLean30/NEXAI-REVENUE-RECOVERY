-- ROLLBACK for 20261202140000_nrr_push_notifications.sql (review before use).
-- Run FIRST if rolling back several migrations (it is the newest). Removes the
-- push tables (devices, preferences, notification events) and their functions.
-- The audit table's allowed entity types are deliberately LEFT widened: removing
-- 'push_subscription' / 'notification_preferences' would require deleting audit
-- history. The wider rule is harmless. Browsers keep their subscriptions until
-- disabled on the device; they simply receive nothing.
begin;
drop table public.nrr_notification_events;
drop table public.nrr_notification_preferences;
drop table public.nrr_push_subscriptions;
drop function nrr_private.push_history();
drop function nrr_private.guard_push_row();
delete from supabase_migrations.schema_migrations where version = '20261202140000';
commit;
