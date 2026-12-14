-- Minimal synthetic counter fixture. Do not load this into a restaurant database.
-- Actual POS and print queue migrations are loaded by the verification harnesses.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;

CREATE TABLE public.restaurant_tables (
  id uuid PRIMARY KEY,
  label text NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.menu_items (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  price_cents integer NOT NULL,
  is_available boolean NOT NULL DEFAULT true
);
CREATE TABLE public.modifier_groups (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  min_selections integer NOT NULL DEFAULT 0,
  max_selections integer NOT NULL DEFAULT 1
);
CREATE TABLE public.modifiers (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  price_delta_cents integer NOT NULL DEFAULT 0,
  modifier_group_id uuid NOT NULL REFERENCES public.modifier_groups(id),
  is_available boolean NOT NULL DEFAULT true
);
CREATE TABLE public.menu_item_modifier_groups (
  menu_item_id uuid NOT NULL REFERENCES public.menu_items(id),
  modifier_group_id uuid NOT NULL REFERENCES public.modifier_groups(id),
  is_required boolean NOT NULL DEFAULT false,
  PRIMARY KEY (menu_item_id, modifier_group_id)
);
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  customer_id uuid,
  customer_name text,
  status text NOT NULL,
  kitchen_status text,
  source text NOT NULL,
  delivery_type text NOT NULL,
  table_id uuid,
  table_label text,
  pax integer,
  payment_method text,
  stripe_payment_intent_id text,
  billplz_bill_id text,
  fulfillment_type text NOT NULL,
  order_kind text NOT NULL,
  dispatch_status text NOT NULL,
  subtotal_cents integer NOT NULL,
  discount_cents integer NOT NULL,
  delivery_fee_cents integer NOT NULL,
  total_cents integer NOT NULL,
  notes text,
  include_cutlery boolean NOT NULL DEFAULT true,
  display_code text NOT NULL DEFAULT 'MK-001',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id uuid,
  menu_item_name text NOT NULL,
  menu_item_price_cents integer NOT NULL,
  quantity integer NOT NULL,
  line_total_cents integer NOT NULL,
  notes text
);
CREATE TABLE public.order_item_modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id uuid NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
  modifier_id uuid,
  modifier_name text NOT NULL,
  modifier_price_delta_cents integer NOT NULL
);
CREATE TABLE public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  method text NOT NULL,
  amount_cents integer NOT NULL,
  status text NOT NULL,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  currency text NOT NULL DEFAULT 'MYR'
);
CREATE TABLE public.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_id uuid REFERENCES public.payments(id) ON DELETE CASCADE,
  amount_cents integer NOT NULL,
  refunded_at timestamptz
);
CREATE TABLE public.order_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.menu_items (id, name, price_cents)
VALUES ('11111111-1111-4111-8111-111111111111', 'Synthetic Rice Bowl', 1250);
