-- Shared order-detail read model.
--
-- Replaces the merchant app's six sequential order-detail reads and the web
-- admin's separate order/customer/shipment/events/payment reads with one RPC.
-- SECURITY INVOKER keeps RLS in force: staff and customer policies decide which
-- rows are visible, and an invisible order returns NULL.

BEGIN;

-- Mirrors apps/web/src/lib/pos/receipt.ts `isClaimedByDiner`: a payment row is
-- a diner claim only when `raw` is a JSON object carrying claimed_via='table_qr'.
CREATE OR REPLACE FUNCTION public.is_claimed_by_diner(p_raw jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    p_raw IS NOT NULL
      AND jsonb_typeof(p_raw) = 'object'
      AND p_raw ->> 'claimed_via' = 'table_qr',
    false
  );
$$;

REVOKE ALL ON FUNCTION public.is_claimed_by_diner(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_claimed_by_diner(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_order_detail(p_order_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'order', to_jsonb(o) || jsonb_build_object(
      'order_items', COALESCE(
        (
          SELECT jsonb_agg(
            to_jsonb(oi) || jsonb_build_object(
              'order_item_modifiers', COALESCE(
                (
                  SELECT jsonb_agg(to_jsonb(oim) ORDER BY oim.created_at, oim.id)
                  FROM public.order_item_modifiers AS oim
                  WHERE oim.order_item_id = oi.id
                ),
                '[]'::jsonb
              )
            )
            ORDER BY oi.created_at, oi.id
          )
          FROM public.order_items AS oi
          WHERE oi.order_id = o.id
        ),
        '[]'::jsonb
      ),
      'channel_orders', COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'channel', co.channel,
              'external_order_number', co.external_order_number
            )
            ORDER BY co.created_at, co.id
          )
          FROM public.channel_orders AS co
          WHERE co.order_id = o.id
        ),
        '[]'::jsonb
      )
    ),
    'events', COALESCE(
      (
        SELECT jsonb_agg(to_jsonb(oe) ORDER BY oe.created_at ASC, oe.id ASC)
        FROM public.order_events AS oe
        WHERE oe.order_id = o.id
      ),
      '[]'::jsonb
    ),
    'shipment', (
      SELECT to_jsonb(ls)
      FROM public.lalamove_shipments AS ls
      WHERE ls.order_id = o.id
      ORDER BY ls.created_at DESC, ls.id DESC
      LIMIT 1
    ),
    'customer', CASE
      WHEN o.customer_id IS NULL THEN NULL
      ELSE (
        SELECT jsonb_build_object(
          'id', c.id,
          'telegram_id', c.telegram_id,
          'whatsapp_id', c.whatsapp_id,
          'auth_user_id', c.auth_user_id
        )
        FROM public.customers AS c
        WHERE c.id = o.customer_id
      )
    END,
    'payment_claimed_by_diner', COALESCE(
      (
        SELECT bool_or(public.is_claimed_by_diner(p.raw))
        FROM public.payments AS p
        WHERE p.order_id = o.id
          AND p.status = 'succeeded'
      ),
      false
    )
  )
  FROM public.orders AS o
  WHERE o.id = p_order_id;
$$;

REVOKE ALL ON FUNCTION public.get_order_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_order_detail(uuid) TO authenticated, service_role;

COMMIT;
