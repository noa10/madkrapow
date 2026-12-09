-- Restore least-privilege EXECUTE grants on public functions.
--
-- The 2026-12-09 OCI cutover restored the database with `pg_restore
-- --no-owner` but without restoring function ACLs, so every function fell back
-- to the Postgres default (EXECUTE granted to PUBLIC). That exposed all 78
-- public functions — 51 of them SECURITY DEFINER, which bypass RLS — to the
-- anon and authenticated PostgREST roles. RPCs such as create_pos_order,
-- delete_restaurant_table, settle_dine_in_table, submit_bulk_order and
-- claim_print_jobs became anon-callable.
--
-- This migration reproduces the ACLs the database had before the restore:
-- only the 12 trigger/helper functions that are meant to be shared keep their
-- PUBLIC grant (update_updated_at_column, kl_today, is_admin_or_manager,
-- validate_admin_write, menu_items_slugify, menu_items_set_slug,
-- legacy_fnv1a_display_code, orders_assign_display_code, grab_review_stats,
-- guard_grabfood_outlet_identity, update_fcm_tokens_updated_at,
-- update_hubbopos_sync_queue_updated_at).
--
-- Every other function is executable only by service_role, or by service_role
-- plus the authenticated user RPCs (get_order_detail, get_pos_menu,
-- analytics_*, POS/table/dine-in and merchant-device helpers) as noted below.
--
-- Re-running is safe: REVOKE then GRANT to the same role set is idempotent.
-- See docs/self-hosted-supabase.md — future restores must restore ACLs.

REVOKE ALL ON FUNCTION public.ack_print_job(p_job_id uuid, p_success boolean, p_error text, p_claim_token uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_print_job(p_job_id uuid, p_success boolean, p_error text, p_claim_token uuid) TO service_role;
REVOKE ALL ON FUNCTION public.acknowledge_merchant_order_view(p_device_id text, p_order_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acknowledge_merchant_order_view(p_device_id text, p_order_id text) TO authenticated;
REVOKE ALL ON FUNCTION public.advance_counter_pickup_kitchen(p_order_id uuid, p_expected text, p_next text, p_actor_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_counter_pickup_kitchen(p_order_id uuid, p_expected text, p_next text, p_actor_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.analytics_order_sources(p_from date, p_to date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_order_sources(p_from date, p_to date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_order_sources(p_from date, p_to date) TO service_role;
REVOKE ALL ON FUNCTION public.analytics_top_items(p_from date, p_to date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_top_items(p_from date, p_to date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_top_items(p_from date, p_to date) TO service_role;
REVOKE ALL ON FUNCTION public.apply_channel_order(payload jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_channel_order(payload jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.archive_menu_entity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.archive_menu_entity() TO service_role;
REVOKE ALL ON FUNCTION public.claim_grab_menu_update(p_id uuid, p_token uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_grab_menu_update(p_id uuid, p_token uuid) TO service_role;
REVOKE ALL ON FUNCTION public.claim_grabfood_menu_refresh(p_token uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_grabfood_menu_refresh(p_token uuid) TO service_role;
REVOKE ALL ON FUNCTION public.claim_grabfood_store_hours_push(p_token uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_grabfood_store_hours_push(p_token uuid) TO service_role;
REVOKE ALL ON FUNCTION public.claim_merchant_notification() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_merchant_notification() TO service_role;
REVOKE ALL ON FUNCTION public.claim_merchant_notification_repeat() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_merchant_notification_repeat() TO service_role;
REVOKE ALL ON FUNCTION public.claim_order_promos(p_order_id uuid, p_promos jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_order_promos(p_order_id uuid, p_promos jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.claim_print_jobs(p_channel text, p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_print_jobs(p_channel text, p_limit integer) TO service_role;
REVOKE ALL ON FUNCTION public.claim_table_order_payment(p_order_id uuid, p_table_id uuid, p_idempotency_key text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_table_order_payment(p_order_id uuid, p_table_id uuid, p_idempotency_key text) TO service_role;
REVOKE ALL ON FUNCTION public.cleanup_grabfood_menu_refresh() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_grabfood_menu_refresh() TO service_role;
REVOKE ALL ON FUNCTION public.cleanup_order_display_codes(retention_days integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_order_display_codes(retention_days integer) TO service_role;
REVOKE ALL ON FUNCTION public.close_dine_in_table(p_table_id uuid, p_actor_id uuid, p_expected_order_ids uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_dine_in_table(p_table_id uuid, p_actor_id uuid, p_expected_order_ids uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.complete_merchant_notification(p_delivery_id uuid, p_lease_id uuid, p_outcome text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_merchant_notification(p_delivery_id uuid, p_lease_id uuid, p_outcome text) TO service_role;
REVOKE ALL ON FUNCTION public.complete_merchant_notification_repeat(p_token_id uuid, p_lease_id uuid, p_outcome text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_merchant_notification_repeat(p_token_id uuid, p_lease_id uuid, p_outcome text) TO service_role;
REVOKE ALL ON FUNCTION public.confirm_grabfood_order_ready(p_order_id uuid, p_actor_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_grabfood_order_ready(p_order_id uuid, p_actor_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.create_pos_order(p_actor_id uuid, p_order jsonb, p_items jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pos_order(p_actor_id uuid, p_order jsonb, p_items jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.create_table_qr_order(p_order jsonb, p_lines jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_table_qr_order(p_order jsonb, p_lines jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.deactivate_restaurant_table(p_table_id uuid, p_actor_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_restaurant_table(p_table_id uuid, p_actor_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.delete_restaurant_table(p_table_id uuid, p_actor_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_restaurant_table(p_table_id uuid, p_actor_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.enforce_dine_in_table_active() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_dine_in_table_active() TO service_role;
REVOKE ALL ON FUNCTION public.enforce_table_order_rate_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_table_order_rate_limit() TO service_role;
REVOKE ALL ON FUNCTION public.enqueue_grabfood_menu_refresh() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_grabfood_menu_refresh() TO service_role;
REVOKE ALL ON FUNCTION public.enqueue_merchant_order_event() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_merchant_order_event() TO service_role;
REVOKE ALL ON FUNCTION public.enqueue_merchant_paid_order() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_merchant_paid_order() TO service_role;
REVOKE ALL ON FUNCTION public.enqueue_print_jobs(p_order_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_print_jobs(p_order_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.enqueue_print_jobs_on_order_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_print_jobs_on_order_change() TO service_role;
REVOKE ALL ON FUNCTION public.finish_grabfood_menu_refresh(p_token uuid, p_revision bigint, p_error text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_grabfood_menu_refresh(p_token uuid, p_revision bigint, p_error text) TO service_role;
REVOKE ALL ON FUNCTION public.finish_grabfood_store_hours_push(p_token uuid, p_desired_at timestamp with time zone, p_success boolean, p_pushed jsonb, p_error text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_grabfood_store_hours_push(p_token uuid, p_desired_at timestamp with time zone, p_success boolean, p_pushed jsonb, p_error text) TO service_role;
-- get_enum_types / get_schema_info exist only in the hosted project (and
-- therefore in production), not in a fresh database. Guard both so the
-- migration replays cleanly on a local Supabase instance.
DO $$
BEGIN
  IF to_regprocedure('public.get_enum_types()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.get_enum_types() FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.get_enum_types() TO service_role';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.get_order_detail(p_order_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_detail(p_order_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_order_detail(p_order_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.get_pos_menu() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_pos_menu() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_pos_menu() TO service_role;
REVOKE ALL ON FUNCTION public.get_print_job_metrics(p_since timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_print_job_metrics(p_since timestamp with time zone) TO service_role;
REVOKE ALL ON FUNCTION public.get_print_jobs(p_order_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_print_jobs(p_order_id uuid) TO service_role;
DO $$
BEGIN
  IF to_regprocedure('public.get_schema_info()') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.get_schema_info() FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.get_schema_info() TO service_role';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.grab_review_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grab_review_stats() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.grab_review_stats() TO anon;
GRANT EXECUTE ON FUNCTION public.grab_review_stats() TO authenticated;
GRANT EXECUTE ON FUNCTION public.grab_review_stats() TO service_role;
REVOKE ALL ON FUNCTION public.guard_grabfood_outlet_identity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_grabfood_outlet_identity() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.guard_grabfood_outlet_identity() TO anon;
GRANT EXECUTE ON FUNCTION public.guard_grabfood_outlet_identity() TO authenticated;
GRANT EXECUTE ON FUNCTION public.guard_grabfood_outlet_identity() TO service_role;
REVOKE ALL ON FUNCTION public.import_channel_order(payload jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_channel_order(payload jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.increment_promo_code_usage(p_promo_id uuid, p_increment integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_promo_code_usage(p_promo_id uuid, p_increment integer) TO service_role;
REVOKE ALL ON FUNCTION public.is_admin_or_manager() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_manager() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin_or_manager() TO anon;
GRANT EXECUTE ON FUNCTION public.is_admin_or_manager() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_manager() TO service_role;
REVOKE ALL ON FUNCTION public.is_claimed_by_diner(p_raw jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_claimed_by_diner(p_raw jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_claimed_by_diner(p_raw jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.kl_today() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kl_today() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.kl_today() TO anon;
GRANT EXECUTE ON FUNCTION public.kl_today() TO authenticated;
GRANT EXECUTE ON FUNCTION public.kl_today() TO service_role;
REVOKE ALL ON FUNCTION public.legacy_fnv1a_display_code(order_id text, code_date date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.legacy_fnv1a_display_code(order_id text, code_date date) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.legacy_fnv1a_display_code(order_id text, code_date date) TO anon;
GRANT EXECUTE ON FUNCTION public.legacy_fnv1a_display_code(order_id text, code_date date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.legacy_fnv1a_display_code(order_id text, code_date date) TO service_role;
REVOKE ALL ON FUNCTION public.lock_menu_parent(p_table text, p_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_menu_parent(p_table text, p_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lock_menu_parent(p_table text, p_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.lock_menu_parent_pair(p_table text, p_a uuid, p_b uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_menu_parent_pair(p_table text, p_a uuid, p_b uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lock_menu_parent_pair(p_table text, p_a uuid, p_b uuid) TO service_role;
REVOKE ALL ON FUNCTION public.menu_items_set_slug() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.menu_items_set_slug() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.menu_items_set_slug() TO anon;
GRANT EXECUTE ON FUNCTION public.menu_items_set_slug() TO authenticated;
GRANT EXECUTE ON FUNCTION public.menu_items_set_slug() TO service_role;
REVOKE ALL ON FUNCTION public.menu_items_slugify(input text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.menu_items_slugify(input text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.menu_items_slugify(input text) TO anon;
GRANT EXECUTE ON FUNCTION public.menu_items_slugify(input text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.menu_items_slugify(input text) TO service_role;
REVOKE ALL ON FUNCTION public.menu_parent_key(p_table text, p_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.menu_parent_key(p_table text, p_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.menu_parent_key(p_table text, p_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.merchant_fcm_reset_repeat_on_owner_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.merchant_notification_caller_authorized() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_notification_caller_authorized() TO authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_notification_caller_authorized() TO service_role;
REVOKE ALL ON FUNCTION public.merchant_notification_user_authorized(p_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_notification_user_authorized(p_user_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.orders_assign_display_code() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.orders_assign_display_code() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.orders_assign_display_code() TO anon;
GRANT EXECUTE ON FUNCTION public.orders_assign_display_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.orders_assign_display_code() TO service_role;
REVOKE ALL ON FUNCTION public.register_merchant_fcm_token(p_device_id text, p_token text, p_platform text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_merchant_fcm_token(p_device_id text, p_token text, p_platform text) TO authenticated;
REVOKE ALL ON FUNCTION public.relax_required_group_assignments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.relax_required_group_assignments() TO service_role;
REVOKE ALL ON FUNCTION public.reopen_dine_in_table(p_table_id uuid, p_actor_id uuid, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_dine_in_table(p_table_id uuid, p_actor_id uuid, p_reason text) TO service_role;
REVOKE ALL ON FUNCTION public.replace_item_modifier_groups(p_menu_item_id uuid, p_bindings jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_item_modifier_groups(p_menu_item_id uuid, p_bindings jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.replace_item_modifier_groups(p_menu_item_id uuid, p_bindings jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.require_active_menu_parent() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.require_active_menu_parent() TO service_role;
REVOKE ALL ON FUNCTION public.require_available_modifier_for_required_group() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.require_available_modifier_for_required_group() TO service_role;
REVOKE ALL ON FUNCTION public.require_available_option_for_required_group() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.require_available_option_for_required_group() TO service_role;
REVOKE ALL ON FUNCTION public.reserve_order_display_code(target_date date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_order_display_code(target_date date) TO service_role;
REVOKE ALL ON FUNCTION public.retry_print_job(p_job_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_print_job(p_job_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.set_default_address(p_customer_id uuid, p_address_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_default_address(p_customer_id uuid, p_address_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_default_address(p_customer_id uuid, p_address_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.set_default_contact(p_customer_id uuid, p_contact_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_default_contact(p_customer_id uuid, p_contact_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_default_contact(p_customer_id uuid, p_contact_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.set_merchant_notification_preferences(p_device_id text, p_order_alerts boolean, p_sound boolean, p_vibration boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_merchant_notification_preferences(p_device_id text, p_order_alerts boolean, p_sound boolean, p_vibration boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.set_merchant_notification_preferences_v2(p_device_id text, p_order_alerts boolean, p_sound boolean, p_vibration boolean, p_repeat_until_viewed boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_merchant_notification_preferences_v2(p_device_id text, p_order_alerts boolean, p_sound boolean, p_vibration boolean, p_repeat_until_viewed boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.set_merchant_notification_preferences_v3(p_device_id text, p_order_alerts boolean, p_sound boolean, p_vibration boolean, p_repeat_until_viewed boolean, p_alert_sound text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_merchant_notification_preferences_v3(p_device_id text, p_order_alerts boolean, p_sound boolean, p_vibration boolean, p_repeat_until_viewed boolean, p_alert_sound text) TO authenticated;
REVOKE ALL ON FUNCTION public.settle_dine_in_order(p_order_id uuid, p_method text, p_actor_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_dine_in_order(p_order_id uuid, p_method text, p_actor_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.settle_dine_in_table(p_table_id uuid, p_method text, p_actor_id uuid, p_expected_order_ids uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_dine_in_table(p_table_id uuid, p_method text, p_actor_id uuid, p_expected_order_ids uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.submit_bulk_order(p_auth_user_id uuid, p_customer_id uuid, p_order jsonb, p_items jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_bulk_order(p_auth_user_id uuid, p_customer_id uuid, p_order jsonb, p_items jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.update_fcm_tokens_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_fcm_tokens_updated_at() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_fcm_tokens_updated_at() TO anon;
GRANT EXECUTE ON FUNCTION public.update_fcm_tokens_updated_at() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_fcm_tokens_updated_at() TO service_role;
REVOKE ALL ON FUNCTION public.update_hubbopos_sync_queue_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_hubbopos_sync_queue_updated_at() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_hubbopos_sync_queue_updated_at() TO anon;
GRANT EXECUTE ON FUNCTION public.update_hubbopos_sync_queue_updated_at() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_hubbopos_sync_queue_updated_at() TO service_role;
REVOKE ALL ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO anon;
GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_updated_at_column() TO service_role;
REVOKE ALL ON FUNCTION public.validate_admin_write() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_admin_write() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_admin_write() TO anon;
GRANT EXECUTE ON FUNCTION public.validate_admin_write() TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_admin_write() TO service_role;
