SET request.jwt.claims = '{"role":"service_role","sub":"99999999-9999-4999-8999-999999999999","app_metadata":{"role":"admin"}}';
SELECT count(*) FROM claim_print_jobs('bridge',10);
SET ROLE service_role;
SELECT public.create_pos_order_once(
  '99999999-9999-4999-8999-999999999999',
  jsonb_build_object(
    'order_number','QA-LOCAL',
    'order_type','take_away','payment_method','cash','customer_name','QA',
    'idempotency_key','77777777-7777-4777-8777-777777777777','expected_total_cents',1400,
    'sold_at', to_char((((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date-1)+time '23:59:50') AT TIME ZONE 'Asia/Kuala_Lumpur' AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'print_locally', true
  ),
  '[{"menu_item_id":"11111111-1111-4111-8111-111111111111","quantity":1,"modifier_ids":[],"notes":null}]'
);
SELECT public.create_pos_order_once(
  '99999999-9999-4999-8999-999999999999',
  jsonb_build_object(
    'order_number','QA-QR',
    'order_type','take_away','payment_method','qr_pay','customer_name','QA',
    'idempotency_key','88888888-8888-4888-8888-888888888888','expected_total_cents',2800,
    'sold_at',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'print_locally', false
  ),
  '[{"menu_item_id":"11111111-1111-4111-8111-111111111111","quantity":2,"modifier_ids":[],"notes":null}]'
);
RESET ROLE;
SELECT job_type,status FROM public.claim_print_jobs('bridge',1);
SELECT f.job_type, f.status FROM print_jobs pj CROSS JOIN LATERAL ack_print_job(pj.id,true,null,pj.claim_token) f WHERE pj.status='printing';
