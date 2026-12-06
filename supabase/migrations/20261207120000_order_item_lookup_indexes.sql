-- Merchant order flows walked `order_items` and `order_item_modifiers` with a
-- sequential scan: both tables only carried a primary-key index, so neither
-- foreign key was indexed.
--
-- Measured on production (9,989 order_items, 200-row page, service role):
--   order list page WITH the `order_items(quantity)` embed: p50 316 ms
--   the same page WITHOUT the embed:                        p50 123 ms
-- PostgREST resolves the embed as a lateral join, so the unindexed foreign key
-- cost one sequential scan of the whole table for every order in the page —
-- 200 x 9,989 tuples for one screen. `get_order_detail` pays the same scan for
-- its `order_items` and `order_item_modifiers` aggregates, and every
-- ON DELETE CASCADE from `orders` walks both tables too.
--
-- `INCLUDE (quantity)` keeps the list embed index-only (it reads only
-- `quantity`); the detail RPC reads whole rows and uses the heap anyway.
CREATE INDEX IF NOT EXISTS idx_order_items_order_id
  ON public.order_items (order_id) INCLUDE (quantity);

CREATE INDEX IF NOT EXISTS idx_order_item_modifiers_order_item_id
  ON public.order_item_modifiers (order_item_id);
