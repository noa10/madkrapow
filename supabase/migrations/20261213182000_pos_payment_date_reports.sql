-- One row per reportable sale, with no customer/contact data. A payment ledger
-- wins over the order snapshot. Only settled legacy orders without a ledger can
-- fall back to their creation instant; absence of a gateway ID never means cash.
CREATE OR REPLACE VIEW public.sales_report_paid_orders
WITH (security_invoker = true) AS
SELECT
  o.id,
  o.order_number,
  o.status,
  o.source,
  o.delivery_type,
  o.subtotal_cents,
  o.delivery_fee_cents,
  o.discount_cents,
  COALESCE(p.amount_cents, o.total_cents::bigint) AS report_amount_cents,
  COALESCE(p.paid_at, o.created_at) AS report_paid_at,
  CASE
    WHEN p.method_count > 1 THEN 'mixed'
    WHEN p.paid_count > 0 THEN p.method
    WHEN o.payment_method IS NOT NULL THEN o.payment_method
    WHEN o.stripe_payment_intent_id IS NOT NULL AND o.billplz_bill_id IS NULL THEN 'stripe'
    WHEN o.billplz_bill_id IS NOT NULL AND o.stripe_payment_intent_id IS NULL THEN 'billplz'
    ELSE 'unknown'
  END AS report_payment_method,
  COALESCE(p.date_estimated, TRUE) AS report_date_estimated,
  -- Existing merchant builds consume these fields until they upgrade to the
  -- report-specific projection. Keep their response additive.
  o.created_at,
  o.total_cents,
  o.stripe_payment_intent_id,
  o.billplz_bill_id
FROM public.orders AS o
CROSS JOIN LATERAL (
  SELECT
    COUNT(*) AS ledger_count,
    COUNT(*) FILTER (WHERE p.status = 'succeeded' AND p.currency = 'MYR') AS paid_count,
    COUNT(DISTINCT p.method) FILTER (WHERE p.status = 'succeeded' AND p.currency = 'MYR') AS method_count,
    MIN(p.method) FILTER (WHERE p.status = 'succeeded' AND p.currency = 'MYR') AS method,
    SUM(p.amount_cents) FILTER (WHERE p.status = 'succeeded' AND p.currency = 'MYR') AS amount_cents,
    -- Multiple successful tenders contribute once to the same sale, attributed
    -- when its last successful tender settled. Keep ambiguous method as Mixed.
    MAX(COALESCE(p.paid_at, p.created_at))
      FILTER (WHERE p.status = 'succeeded' AND p.currency = 'MYR') AS paid_at,
    BOOL_OR(p.paid_at IS NULL)
      FILTER (WHERE p.status = 'succeeded' AND p.currency = 'MYR') AS date_estimated
  FROM public.payments AS p
  WHERE p.order_id = o.id
) AS p
WHERE o.status IN ('paid', 'accepted', 'preparing', 'ready', 'picked_up', 'delivered')
  AND (
    p.paid_count > 0
    OR (p.ledger_count = 0 AND o.status IN ('paid', 'picked_up', 'delivered'))
  )
  AND NOT EXISTS (
    -- Fully reversed sales do not belong in this gross settled-sales report.
    -- Separately reported partial refunds do not rewrite the original sale.
    SELECT 1
    FROM public.refunds AS r
    LEFT JOIN public.payments AS rp ON rp.id = r.payment_id
    WHERE r.order_id = o.id AND r.refunded_at IS NOT NULL
      AND (r.payment_id IS NULL OR (rp.status = 'succeeded' AND rp.currency = 'MYR'))
    HAVING SUM(r.amount_cents) >= COALESCE(p.amount_cents, o.total_cents::bigint)
  );

REVOKE ALL ON public.sales_report_paid_orders FROM PUBLIC, anon;
GRANT SELECT ON public.sales_report_paid_orders TO authenticated, service_role;

-- The sales detail report and the remote summary cards share the same clock,
-- settled status, payment total and legacy-date policy.
CREATE OR REPLACE VIEW public.analytics_daily_business_summary
WITH (security_invoker = true) AS
SELECT
  (report_paid_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS order_date,
  COUNT(*) AS order_count,
  SUM(report_amount_cents)::bigint AS revenue_cents,
  AVG(report_amount_cents) AS avg_order_cents,
  SUM(subtotal_cents) AS subtotal_cents,
  SUM(delivery_fee_cents) AS delivery_fees_cents,
  SUM(discount_cents) AS discounts_cents,
  COUNT(CASE WHEN delivery_type = 'delivery' THEN 1 END) AS delivery_count,
  COUNT(CASE WHEN delivery_type = 'self_pickup' THEN 1 END) AS pickup_count,
  COUNT(CASE WHEN delivery_type = 'dine_in' THEN 1 END) AS dine_in_count
FROM public.sales_report_paid_orders
GROUP BY (report_paid_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date;

CREATE OR REPLACE FUNCTION public.analytics_top_items(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH item_totals AS (
    SELECT COALESCE(MAX(mi.name), MIN(oi.menu_item_name)) AS menu_item_name,
      oi.menu_item_id, SUM(oi.quantity) AS total_quantity,
      SUM(oi.line_total_cents) AS total_revenue_cents
    FROM public.order_items AS oi
    JOIN public.sales_report_paid_orders AS o ON o.id = oi.order_id
    LEFT JOIN public.menu_items AS mi ON mi.id = oi.menu_item_id
    WHERE o.report_paid_at >= (p_from::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
      AND o.report_paid_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
    GROUP BY oi.menu_item_id, CASE WHEN oi.menu_item_id IS NULL THEN oi.menu_item_name END
  ), top_items AS (
    SELECT item_totals.*, ROW_NUMBER() OVER (
      ORDER BY total_revenue_cents DESC, menu_item_name, menu_item_id
    ) AS rank
    FROM item_totals
  ), ranked_items AS (
    SELECT menu_item_name, menu_item_id, total_quantity, total_revenue_cents, rank FROM top_items
    WHERE rank <= 10 ORDER BY rank
  )
  SELECT jsonb_build_object(
    'items_sold', COALESCE((SELECT SUM(total_quantity) FROM item_totals), 0),
    'top_items', COALESCE((SELECT jsonb_agg(to_jsonb(ranked_items) - 'rank' ORDER BY rank) FROM ranked_items), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.analytics_top_items(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.analytics_top_items(date, date) TO authenticated, service_role;

-- Order counts per sales channel for the selected range. Aggregated in the
-- database so the browser never pages through raw orders.
CREATE OR REPLACE FUNCTION public.analytics_order_sources(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH totals AS (
    SELECT COALESCE(o.source, 'web') AS source, COUNT(*) AS order_count
    FROM public.sales_report_paid_orders AS o
    WHERE o.report_paid_at >= (p_from::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
      AND o.report_paid_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
    GROUP BY COALESCE(o.source, 'web')
  )
  SELECT COALESCE(
    (SELECT jsonb_agg(to_jsonb(totals) ORDER BY order_count DESC, source) FROM totals),
    '[]'::jsonb
  );
$$;
REVOKE ALL ON FUNCTION public.analytics_order_sources(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.analytics_order_sources(date, date) TO authenticated, service_role;
