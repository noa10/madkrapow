-- get_pos_menu read model: shape, filters, ordering, grants and RLS.
-- Run against a local migrated database. Nothing persists: the script rolls back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;
SELECT plan(17);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- The CI database is seeded with the real menu. Isolate this test inside the
-- transaction so the exact-array assertions describe only the fixtures below.
TRUNCATE public.categories, public.menu_items, public.modifier_groups, public.modifiers
  CASCADE;

SELECT ok(NOT has_function_privilege('anon', 'public.get_pos_menu()', 'EXECUTE'),
  'anon cannot execute get_pos_menu');
SELECT ok(has_function_privilege('authenticated', 'public.get_pos_menu()', 'EXECUTE'),
  'authenticated can execute get_pos_menu');
SELECT ok(has_function_privilege('service_role', 'public.get_pos_menu()', 'EXECUTE'),
  'service_role can execute get_pos_menu');

SELECT ok((SELECT NOT prosecdef FROM pg_proc WHERE oid = 'public.get_pos_menu()'::regprocedure),
  'get_pos_menu is SECURITY INVOKER');
SELECT ok((SELECT provolatile = 's' FROM pg_proc WHERE oid = 'public.get_pos_menu()'::regprocedure),
  'get_pos_menu is STABLE');
SELECT ok(
  (SELECT 'search_path=public, pg_temp' = ANY(proconfig) FROM pg_proc WHERE oid = 'public.get_pos_menu()'::regprocedure),
  'get_pos_menu pins search_path to public, pg_temp'
);

SELECT is(jsonb_array_length(public.get_pos_menu()->'categories'), 0, 'empty categories is []');
SELECT is(jsonb_array_length(public.get_pos_menu()->'items'), 0, 'empty items is []');
SELECT is(jsonb_array_length(public.get_pos_menu()->'junctions'), 0, 'empty junctions is []');
SELECT is(jsonb_array_length(public.get_pos_menu()->'groups'), 0, 'empty groups is []');
SELECT is(jsonb_array_length(public.get_pos_menu()->'modifiers'), 0, 'empty modifiers is []');

INSERT INTO public.categories (id, name, sort_order, is_active, archived_at) VALUES
  ('76000000-0000-4000-8000-000000000001', 'Active A', 2, true, NULL),
  ('76000000-0000-4000-8000-000000000002', 'Active B', 1, true, NULL),
  ('76000000-0000-4000-8000-000000000003', 'Inactive', 0, false, NULL),
  ('76000000-0000-4000-8000-000000000004', 'Archived', 3, true, NULL);

INSERT INTO public.menu_items
  (id, category_id, name, description, image_url, price_cents, is_available, sort_order, archived_at)
VALUES
  ('76000000-0000-4000-8000-000000000011', '76000000-0000-4000-8000-000000000001', 'Nasi Goreng', 'Fried rice', 'https://example.test/nasi.jpg', 1250, true, 2, NULL),
  ('76000000-0000-4000-8000-000000000012', '76000000-0000-4000-8000-000000000001', 'Sold out dish', 'No stock', NULL, 900, false, 1, NULL),
  ('76000000-0000-4000-8000-000000000013', '76000000-0000-4000-8000-000000000002', 'Active B dish', NULL, NULL, 700, true, 0, NULL),
  ('76000000-0000-4000-8000-000000000014', '76000000-0000-4000-8000-000000000001', 'Archived dish', NULL, NULL, 500, false, 0, now()),
  ('76000000-0000-4000-8000-000000000015', '76000000-0000-4000-8000-000000000003', 'Inactive category dish', NULL, NULL, 500, true, 0, NULL),
  ('76000000-0000-4000-8000-000000000016', '76000000-0000-4000-8000-000000000004', 'Archived category dish', NULL, NULL, 500, true, 0, NULL);

INSERT INTO public.modifier_groups (id, name, min_selections, max_selections, sort_order, archived_at) VALUES
  ('76000000-0000-4000-8000-000000000021', 'Spice level', 1, 1, 1, NULL),
  ('76000000-0000-4000-8000-000000000022', 'Add-ons', 0, 3, 0, NULL),
  ('76000000-0000-4000-8000-000000000023', 'Archived group', 0, 1, 2, now());

INSERT INTO public.modifiers
  (id, modifier_group_id, name, price_delta_cents, sort_order, is_available, archived_at)
VALUES
  ('76000000-0000-4000-8000-000000000031', '76000000-0000-4000-8000-000000000021', 'Extra spicy', 0, 1, true, NULL),
  ('76000000-0000-4000-8000-000000000032', '76000000-0000-4000-8000-000000000021', 'Extra egg', 150, 0, true, NULL),
  ('76000000-0000-4000-8000-000000000033', '76000000-0000-4000-8000-000000000021', 'Sold out add-on', 100, 2, false, NULL),
  ('76000000-0000-4000-8000-000000000034', '76000000-0000-4000-8000-000000000021', 'Archived add-on', 100, 3, false, now());

INSERT INTO public.menu_item_modifier_groups (menu_item_id, modifier_group_id, is_required) VALUES
  ('76000000-0000-4000-8000-000000000011', '76000000-0000-4000-8000-000000000021', true),
  ('76000000-0000-4000-8000-000000000012', '76000000-0000-4000-8000-000000000022', false),
  ('76000000-0000-4000-8000-000000000013', '76000000-0000-4000-8000-000000000021', true),
  ('76000000-0000-4000-8000-000000000014', '76000000-0000-4000-8000-000000000021', true),
  ('76000000-0000-4000-8000-000000000015', '76000000-0000-4000-8000-000000000021', true),
  ('76000000-0000-4000-8000-000000000016', '76000000-0000-4000-8000-000000000021', true);

-- Archive the parent after its item exists: the insert trigger correctly
-- rejects a new item under an already-archived category, but the read model
-- must still exclude the item that was filed before the category was archived.
UPDATE public.categories
SET is_active = false, archived_at = now()
WHERE id = '76000000-0000-4000-8000-000000000004';

SELECT is(public.get_pos_menu()->'categories', '[
  {"id":"76000000-0000-4000-8000-000000000002","name":"Active B","sort_order":1},
  {"id":"76000000-0000-4000-8000-000000000001","name":"Active A","sort_order":2}
]'::jsonb, 'categories exclude inactive and archived rows and order by sort_order');

SELECT is(public.get_pos_menu()->'items', '[
  {"id":"76000000-0000-4000-8000-000000000013","name":"Active B dish","description":null,"image_url":null,"price_cents":700,"is_available":true,"category_id":"76000000-0000-4000-8000-000000000002","sort_order":0},
  {"id":"76000000-0000-4000-8000-000000000012","name":"Sold out dish","description":"No stock","image_url":null,"price_cents":900,"is_available":false,"category_id":"76000000-0000-4000-8000-000000000001","sort_order":1},
  {"id":"76000000-0000-4000-8000-000000000011","name":"Nasi Goreng","description":"Fried rice","image_url":"https://example.test/nasi.jpg","price_cents":1250,"is_available":true,"category_id":"76000000-0000-4000-8000-000000000001","sort_order":2}
]'::jsonb, 'items exclude archived and inactive-category rows but keep unavailable rows');

SELECT is(public.get_pos_menu()->'junctions', '[
  {"menu_item_id":"76000000-0000-4000-8000-000000000011","modifier_group_id":"76000000-0000-4000-8000-000000000021","is_required":true},
  {"menu_item_id":"76000000-0000-4000-8000-000000000012","modifier_group_id":"76000000-0000-4000-8000-000000000022","is_required":false},
  {"menu_item_id":"76000000-0000-4000-8000-000000000013","modifier_group_id":"76000000-0000-4000-8000-000000000021","is_required":true}
]'::jsonb, 'junctions cover only sellable items');

SELECT is(public.get_pos_menu()->'groups', '[
  {"id":"76000000-0000-4000-8000-000000000022","name":"Add-ons","min_selections":0,"max_selections":3,"sort_order":0},
  {"id":"76000000-0000-4000-8000-000000000021","name":"Spice level","min_selections":1,"max_selections":1,"sort_order":1}
]'::jsonb, 'groups exclude archived rows and order by sort_order');

SELECT is(public.get_pos_menu()->'modifiers', '[
  {"id":"76000000-0000-4000-8000-000000000032","name":"Extra egg","price_delta_cents":150,"modifier_group_id":"76000000-0000-4000-8000-000000000021","sort_order":0},
  {"id":"76000000-0000-4000-8000-000000000031","name":"Extra spicy","price_delta_cents":0,"modifier_group_id":"76000000-0000-4000-8000-000000000021","sort_order":1}
]'::jsonb, 'modifiers exclude unavailable and archived rows and order by sort_order');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT is(jsonb_array_length(public.get_pos_menu()->'categories'), 2,
  'authenticated caller reads the menu through RLS');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
