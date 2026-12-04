-- get_order_detail read model: shape, ordering, diner-claim predicate, and RLS.
BEGIN;
SELECT plan(17);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

INSERT INTO categories (id, name) VALUES
  ('74000000-0000-4000-8000-000000000001', 'order detail probe');
INSERT INTO menu_items (id, category_id, name, price_cents) VALUES
  ('74000000-0000-4000-8000-000000000002', '74000000-0000-4000-8000-000000000001', 'RPC Probe', 1000);
INSERT INTO modifier_groups (id, name) VALUES
  ('74000000-0000-4000-8000-000000000004', 'RPC modifiers');
INSERT INTO modifiers (id, modifier_group_id, name, price_delta_cents) VALUES
  ('74000000-0000-4000-8000-000000000003', '74000000-0000-4000-8000-000000000004', 'Extra Egg', 150);

INSERT INTO customers (id, auth_user_id, name) VALUES
  ('74100000-0000-4000-8000-000000000001', '74200000-0000-4000-8000-000000000001', 'RPC Customer A'),
  ('74100000-0000-4000-8000-000000000002', '74200000-0000-4000-8000-000000000002', 'RPC Customer B');

INSERT INTO orders (id, order_number, customer_id, status, source, delivery_type, subtotal_cents, total_cents, created_at) VALUES
  ('74300000-0000-4000-8000-000000000001', 'ODRPC-1', '74100000-0000-4000-8000-000000000001', 'paid', 'web', 'self_pickup', 3000, 3000, '2026-12-02 00:00:00+00'),
  ('74300000-0000-4000-8000-000000000002', 'ODRPC-2', '74100000-0000-4000-8000-000000000002', 'paid', 'web', 'self_pickup', 1000, 1000, '2026-12-02 00:00:00+00'),
  ('74300000-0000-4000-8000-000000000003', 'ODRPC-3', NULL, 'paid', 'counter', 'dine_in', 500, 500, '2026-12-02 00:00:00+00');

INSERT INTO order_items (id, order_id, menu_item_id, menu_item_name, menu_item_price_cents, quantity, line_total_cents, created_at) VALUES
  ('74400000-0000-4000-8000-000000000001', '74300000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000002', 'RPC Item 1', 1000, 1, 1000, '2026-12-02 00:01:00+00'),
  ('74400000-0000-4000-8000-000000000002', '74300000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000002', 'RPC Item 2', 2000, 2, 2000, '2026-12-02 00:02:00+00');
INSERT INTO order_item_modifiers (id, order_item_id, modifier_id, modifier_name, modifier_price_delta_cents, created_at) VALUES
  ('74500000-0000-4000-8000-000000000001', '74400000-0000-4000-8000-000000000001', '74000000-0000-4000-8000-000000000003', 'Extra Egg', 150, '2026-12-02 00:01:30+00');

INSERT INTO order_events (id, order_id, event_type, old_value, new_value, created_at) VALUES
  ('74700000-0000-4000-8000-000000000002', '74300000-0000-4000-8000-000000000001', 'status_changed', '{"status":"paid"}', '{"status":"preparing"}', '2026-12-02 00:03:00+00'),
  ('74700000-0000-4000-8000-000000000001', '74300000-0000-4000-8000-000000000001', 'status_changed', '{"status":"pending"}', '{"status":"paid"}', '2026-12-02 00:02:00+00');

INSERT INTO lalamove_shipments (id, order_id, quotation_id, service_type, dispatch_status, quoted_fee_cents, sender_json, recipient_json, created_at) VALUES
  ('74600000-0000-4000-8000-000000000001', '74300000-0000-4000-8000-000000000001', 'quote-old', 'MOTORCYCLE', 'quoted', 500, '{}', '{}', '2026-12-02 00:01:00+00'),
  ('74600000-0000-4000-8000-000000000002', '74300000-0000-4000-8000-000000000001', 'quote-new', 'MOTORCYCLE', 'driver_assigned', 600, '{}', '{}', '2026-12-02 00:02:00+00');

INSERT INTO payments (order_id, method, amount_cents, status, raw) VALUES
  ('74300000-0000-4000-8000-000000000001', 'qr_pay', 3000, 'succeeded', '{"claimed_via":"table_qr"}'),
  ('74300000-0000-4000-8000-000000000001', 'qr_pay', 3000, 'pending', '{"claimed_via":"table_qr"}'),
  ('74300000-0000-4000-8000-000000000001', 'qr_pay', 3000, 'succeeded', '{"claimed_via":"merchant"}');

SELECT ok(NOT has_function_privilege('anon', 'public.get_order_detail(uuid)', 'EXECUTE'), 'anon cannot execute get_order_detail');
SELECT ok(has_function_privilege('authenticated', 'public.get_order_detail(uuid)', 'EXECUTE'), 'authenticated can execute get_order_detail');
SELECT ok(public.is_claimed_by_diner('{"claimed_via":"table_qr"}'::jsonb), 'diner claim marker is table_qr');
SELECT ok(NOT public.is_claimed_by_diner('{"claimed_via":"merchant"}'::jsonb), 'other claim markers are not diner claims');
SELECT ok(NOT public.is_claimed_by_diner(NULL), 'null payment raw is not a diner claim');

SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000099'), NULL::jsonb, 'missing order returns null');
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'order'->>'id', '74300000-0000-4000-8000-000000000001', 'returns the order row');
SELECT is(jsonb_array_length(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'order'->'order_items'), 2, 'returns every item');
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'order'->'order_items'->0->'order_item_modifiers'->0->>'modifier_name', 'Extra Egg', 'nests modifiers under their item');
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'events'->0->>'id', '74700000-0000-4000-8000-000000000001', 'orders events oldest first');
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'shipment'->>'id', '74600000-0000-4000-8000-000000000002', 'returns the latest shipment');
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'customer'->>'id', '74100000-0000-4000-8000-000000000001', 'returns the customer identity');
SELECT is((public.get_order_detail('74300000-0000-4000-8000-000000000001')->>'payment_claimed_by_diner')::boolean, true, 'flags a succeeded table_qr payment as a diner claim');
SELECT is(jsonb_array_length(public.get_order_detail('74300000-0000-4000-8000-000000000003')->'order'->'order_items'), 0, 'empty order items is an empty array');
SELECT is((public.get_order_detail('74300000-0000-4000-8000-000000000003')->>'payment_claimed_by_diner')::boolean, false, 'no payments is not a diner claim');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"74200000-0000-4000-8000-000000000001"}', true);
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000001')->'order'->>'id', '74300000-0000-4000-8000-000000000001', 'customer sees their own order through RLS');
SELECT is(public.get_order_detail('74300000-0000-4000-8000-000000000002'), NULL::jsonb, 'customer cannot see another customer order');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
