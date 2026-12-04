-- POS menu read model.
--
-- Replaces the merchant POS menu's five reads across two query waves with one
-- RPC. SECURITY INVOKER keeps RLS in force for the calling staff session.

BEGIN;

CREATE OR REPLACE FUNCTION public.get_pos_menu()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH active_categories AS (
    SELECT c.id, c.name, c.sort_order
    FROM public.categories AS c
    WHERE c.is_active = true
      AND c.archived_at IS NULL
  ),
  sellable_items AS (
    SELECT
      mi.id,
      mi.name,
      mi.description,
      mi.image_url,
      mi.price_cents,
      mi.is_available,
      mi.category_id,
      mi.sort_order
    FROM public.menu_items AS mi
    JOIN active_categories AS c ON c.id = mi.category_id
    WHERE mi.archived_at IS NULL
  )
  SELECT jsonb_build_object(
    'categories', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', c.id,
            'name', c.name,
            'sort_order', c.sort_order
          )
          ORDER BY c.sort_order, c.id
        )
        FROM active_categories AS c
      ),
      '[]'::jsonb
    ),
    'items', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', mi.id,
            'name', mi.name,
            'description', mi.description,
            'image_url', mi.image_url,
            'price_cents', mi.price_cents,
            'is_available', mi.is_available,
            'category_id', mi.category_id,
            'sort_order', mi.sort_order
          )
          ORDER BY mi.sort_order, mi.id
        )
        FROM sellable_items AS mi
      ),
      '[]'::jsonb
    ),
    'junctions', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'menu_item_id', j.menu_item_id,
            'modifier_group_id', j.modifier_group_id,
            'is_required', j.is_required
          )
          ORDER BY j.menu_item_id, j.modifier_group_id
        )
        FROM public.menu_item_modifier_groups AS j
        JOIN sellable_items AS mi ON mi.id = j.menu_item_id
      ),
      '[]'::jsonb
    ),
    'groups', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', g.id,
            'name', g.name,
            'min_selections', g.min_selections,
            'max_selections', g.max_selections,
            'sort_order', g.sort_order
          )
          ORDER BY g.sort_order, g.id
        )
        FROM public.modifier_groups AS g
        WHERE g.archived_at IS NULL
      ),
      '[]'::jsonb
    ),
    'modifiers', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', m.id,
            'name', m.name,
            'price_delta_cents', m.price_delta_cents,
            'modifier_group_id', m.modifier_group_id,
            'sort_order', m.sort_order
          )
          ORDER BY m.sort_order, m.id
        )
        FROM public.modifiers AS m
        WHERE m.is_available = true
          AND m.archived_at IS NULL
      ),
      '[]'::jsonb
    )
  );
$$;

REVOKE ALL ON FUNCTION public.get_pos_menu() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_menu() TO authenticated, service_role;

COMMIT;
