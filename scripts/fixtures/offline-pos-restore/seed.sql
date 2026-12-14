SET request.jwt.claims = '{"role":"service_role","sub":"99999999-9999-4999-8999-999999999999","app_metadata":{"role":"admin"}}';
INSERT INTO auth.users(id, raw_app_meta_data) VALUES ('99999999-9999-4999-8999-999999999999','{"role":"admin"}');
INSERT INTO categories (id,name) VALUES ('33333333-3333-4333-8333-333333333333','QA category');
INSERT INTO menu_items (id,category_id,name,price_cents) VALUES ('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','QA dish',1400);
SELECT public.create_pos_order(
  '99999999-9999-4999-8999-999999999999',
  '{"order_number":"QA-OLD","order_type":"take_away","payment_method":"cash","customer_name":"QA"}',
  '[{"menu_item_id":"11111111-1111-4111-8111-111111111111","quantity":1,"modifier_ids":[],"notes":null}]'
);
SELECT job_type,status FROM public.claim_print_jobs('bridge',2);
UPDATE print_jobs SET locked_until=now() - interval '5 minutes' WHERE status='printing';
