SET request.jwt.claims = '{"role":"service_role","sub":"99999999-9999-4999-8999-999999999999","app_metadata":{"role":"admin"}}';
SET ROLE service_role;
WITH replay AS (SELECT t.order_id,t.result,public.create_pos_order_once(
    '99999999-9999-4999-8999-999999999999',
    jsonb_build_object('order_number', 'QA-REPLAY', 'order_type','take_away','payment_method',case when t.print_locally then 'cash' else 'qr_pay' end,
      'customer_name','QA','idempotency_key',t.idempotency_key,'expected_total_cents',(t.result->>'total_cents')::int,'sold_at',t.result->>'sold_at','print_locally',t.print_locally),
    jsonb_build_array(jsonb_build_object('menu_item_id','11111111-1111-4111-8111-111111111111',
      'quantity',case when t.print_locally then 1 else 2 end,'modifier_ids','[]'::jsonb,'notes',NULL))) AS observed
    FROM public.pos_order_transactions t)
SELECT 'exact original responses',count(*) FILTER (WHERE observed=result),count(*) FROM replay;
RESET ROLE;
