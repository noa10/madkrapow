-- Restore least-privilege table grants after the 2026-12-09 OCI restore.
--
-- The cutover restored the database with `pg_restore --no-owner
-- --no-privileges`, so tables kept only the stack's default ACL — the compose
-- image grants ALL on new public tables to anon, authenticated and
-- service_role (pg_default_acl for role postgres, schema public). Every one of
-- the 54 public tables therefore came back with SELECT/INSERT/UPDATE/DELETE/
-- TRUNCATE/REFERENCES/TRIGGER for both anon and authenticated, undoing the
-- REVOKEs that individual migrations had applied to staff-only and
-- service-only tables.
--
-- RLS still gates rows, so no data was exposed, but two things were wrong:
--   * TRUNCATE is a table privilege and is NOT filtered by RLS.
--   * Tables that are only ever touched by the service role or by SECURITY
--     DEFINER RPCs became directly writable by any anon PostgREST client.
--
-- This migration reproduces the grants recorded on the hosted database (the
-- cold standby, dumped 2026-12-09). service_role keeps its full grants and the
-- other 33 public tables already match, so only the 21 narrowed tables are
-- listed here:
--
--   anon + authenticated: SELECT, INSERT, UPDATE, DELETE
--     categories, channel_categories, channel_modifiers, channel_products,
--     menu_item_modifier_groups, menu_items, modifier_groups, modifiers
--   anon + authenticated: SELECT
--     grab_reviews
--   authenticated: SELECT, DELETE
--     fcm_tokens
--   authenticated: SELECT, INSERT, UPDATE
--     grabfood_store_hours_sync
--   nobody (service_role / SECURITY DEFINER only)
--     grabfood_menu_refresh, merchant_notification_config,
--     merchant_notification_deliveries, merchant_notification_outbox,
--     merchant_notification_owners, merchant_notification_repeats,
--     merchant_notification_views, order_display_codes, print_job_events,
--     print_jobs
--
-- Client call sites that rely on the retained grants: apps/web/src/lib/queries/
-- reviews.ts and apps/mobile/lib/features/menu/data/grab_reviews_repository.dart
-- (SELECT on grab_reviews), apps/merchant/lib/features/notifications/data/
-- fcm_repository.dart (DELETE on fcm_tokens; inserts go through the
-- register_merchant_fcm_token RPC). Print jobs and notification preferences are
-- only reached through RPCs (claim_print_jobs, get_print_jobs,
-- set_merchant_notification_preferences_v3).
--
-- Re-running is safe: REVOKE then GRANT to the same role set is idempotent.
-- See docs/self-hosted-supabase.md — future restores must restore ACLs.

-- Catalog tables: read publicly, written by admins through RLS-checked policies.
REVOKE ALL ON TABLE public.categories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.categories TO anon, authenticated;

REVOKE ALL ON TABLE public.channel_categories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.channel_categories TO anon, authenticated;

REVOKE ALL ON TABLE public.channel_modifiers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.channel_modifiers TO anon, authenticated;

REVOKE ALL ON TABLE public.channel_products FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.channel_products TO anon, authenticated;

REVOKE ALL ON TABLE public.menu_item_modifier_groups FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.menu_item_modifier_groups TO anon, authenticated;

REVOKE ALL ON TABLE public.menu_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.menu_items TO anon, authenticated;

REVOKE ALL ON TABLE public.modifier_groups FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.modifier_groups TO anon, authenticated;

REVOKE ALL ON TABLE public.modifiers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.modifiers TO anon, authenticated;

-- Grab review mirror: read-only for every client role.
REVOKE ALL ON TABLE public.grab_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.grab_reviews TO anon, authenticated;

-- Device tokens: a merchant device may only drop its own row. Registration goes
-- through the register_merchant_fcm_token RPC, so INSERT is not granted.
REVOKE ALL ON TABLE public.fcm_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON TABLE public.fcm_tokens TO authenticated;

-- GrabFood store-hours sync state: staff read it and stage a pending edit;
-- only the service role (cron + after-response push) writes the sync columns.
REVOKE ALL ON TABLE public.grabfood_store_hours_sync FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.grabfood_store_hours_sync TO authenticated;

-- Service-role-only tables. Print jobs and notification deliveries are written
-- and claimed by trusted server code; order display codes are never read by a
-- client role directly.
REVOKE ALL ON TABLE public.grabfood_menu_refresh FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.merchant_notification_config FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.merchant_notification_deliveries FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.merchant_notification_outbox FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.merchant_notification_owners FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.merchant_notification_repeats FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.merchant_notification_views FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.order_display_codes FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.print_job_events FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.print_jobs FROM PUBLIC, anon, authenticated;

-- Verification (expect anon 42/41/41/41/33 and authenticated 44/42/42/42/33,
-- i.e. sel/ins/upd/del/trunc counts over the 54 public tables):
--   select count(*) filter (where has_table_privilege('anon', c.oid, 'SELECT')) as anon_sel,
--          count(*) filter (where has_table_privilege('anon', c.oid, 'TRUNCATE')) as anon_trunc,
--          count(*) filter (where has_table_privilege('authenticated', c.oid, 'SELECT')) as auth_sel,
--          count(*) filter (where has_table_privilege('authenticated', c.oid, 'TRUNCATE')) as auth_trunc
--     from pg_class c join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname = 'public' and c.relkind = 'r';
