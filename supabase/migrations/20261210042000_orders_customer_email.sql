-- Snapshot the checkout email on the order.
--
-- Customer emails used to be looked up from a `customers.email` column that
-- never existed, so every shipping notification silently resolved to NULL and
-- no customer ever received one. The auth user's email is the only source we
-- have at checkout, and it can change later; storing it on the order keeps
-- receipts and delivery updates deliverable to the address the customer used.
--
-- Rows created before this migration fall back to `customers.auth_user_id`
-- -> `auth.users.email` at send time, so the backfill is a convenience (it
-- lets the send path use a single indexed column) rather than a hard
-- requirement.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_email TEXT;

COMMENT ON COLUMN public.orders.customer_email IS
  'Email snapshot captured at checkout; used for order confirmations and delivery updates.';

UPDATE public.orders AS orders
SET customer_email = LOWER(users.email)
FROM public.customers AS customers
JOIN auth.users AS users ON users.id = customers.auth_user_id
WHERE orders.customer_id = customers.id
  AND orders.customer_email IS NULL
  AND users.email IS NOT NULL;
