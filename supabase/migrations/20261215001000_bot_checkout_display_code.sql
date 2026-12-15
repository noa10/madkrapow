-- The Telegram pickup reservation is SECURITY DEFINER with an empty search
-- path. The inherited order INSERT trigger also runs for that reservation.
-- Anchor its pre-existing helper lookups without widening the RPC's path or
-- changing the trigger, code format, or function grants.
BEGIN;
ALTER FUNCTION public.orders_assign_display_code()
  SET search_path TO pg_catalog, public, pg_temp;
COMMIT;
