-- Storefront fulfilment kill switch.
--
-- When `delivery_enabled` is false the public checkout stops offering delivery,
-- the delivery quote endpoint refuses new quotations, and the admin fulfilment
-- card reports delivery as unavailable. Self-pickup stays on unless
-- `pickup_enabled` is also false.
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS delivery_enabled BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN public.store_settings.delivery_enabled IS
  'When false, the storefront hides delivery and checkout rejects delivery orders with DELIVERY_DISABLED.';
