-- The older restore scripts predate these objects. pg_restore --no-privileges
-- creates them with the destination's defaults, *not* the source's grants.
-- This final, repeatable ACL-only step is also safe on a fresh migration run.
-- Never replay the original table/trigger DDL to recover permissions.
-- Verify separately with scripts/backups/verify_pos_permissions.sql.
DO $repair$
BEGIN
  -- Reset ALL named API roles, including the intended readers. Merely granting
  -- SELECT does not remove write, truncate or grant-option privileges.
  REVOKE ALL ON TABLE
    public.pos_order_transactions,
    public.sales_report_paid_orders,
    public.analytics_daily_business_summary
  FROM PUBLIC, anon, authenticated, service_role;

  GRANT SELECT ON TABLE public.pos_order_transactions TO service_role;
  GRANT SELECT ON TABLE public.sales_report_paid_orders, public.analytics_daily_business_summary
    TO authenticated, service_role;

  REVOKE ALL ON FUNCTION
    public.guard_pos_local_print(),
    public.create_pos_order(uuid, jsonb, jsonb),
    public.create_pos_order_once(uuid, jsonb, jsonb),
    public.claim_print_jobs(text, integer),
    public.ack_print_job(uuid, boolean, text, uuid),
    public.retry_print_job(uuid),
    public.resolve_uncertain_print_job(uuid, text, timestamptz),
    public.analytics_top_items(date, date),
    public.analytics_order_sources(date, date)
  FROM PUBLIC, anon, authenticated, service_role;

  -- The trigger is already bound by its owner. No API role invokes it directly.
  GRANT EXECUTE ON FUNCTION
    public.create_pos_order(uuid, jsonb, jsonb),
    public.create_pos_order_once(uuid, jsonb, jsonb),
    public.claim_print_jobs(text, integer),
    public.ack_print_job(uuid, boolean, text, uuid),
    public.retry_print_job(uuid),
    public.resolve_uncertain_print_job(uuid, text, timestamptz)
  TO service_role;

  -- The report routes use the authenticated staff session. Keep the views and
  -- functions security-invoker so that underlying row policies still apply.
  GRANT EXECUTE ON FUNCTION
    public.analytics_top_items(date, date),
    public.analytics_order_sources(date, date)
  TO authenticated, service_role;
END;
$repair$;
