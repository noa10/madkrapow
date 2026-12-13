-- A cashier can collect cash without a network. Preserve the original sale
-- result, not just its order number: a retry may arrive after a menu change,
-- a report export, or a later status update. The HTTP handler authenticates
-- the actor; this ledger and the write function are service-only.
BEGIN;

CREATE TABLE public.pos_order_transactions (
  idempotency_key uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  request_hash bytea NOT NULL,
  order_number text NOT NULL,
  order_id uuid UNIQUE REFERENCES public.orders(id) ON DELETE SET NULL,
  print_locally boolean NOT NULL,
  sold_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  result jsonb
);
ALTER TABLE public.pos_order_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pos_order_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.pos_order_transactions TO service_role;

-- The reservation exists before create_pos_order inserts its order. Until that
-- function returns, only the unique order number is known. After completion,
-- use the persisted order ID, even if a status repair re-runs the enqueue
-- trigger. An offline print *intent* is not proof of a successful print.
CREATE INDEX pos_local_print_reservation_idx
  ON public.pos_order_transactions (order_number)
  WHERE print_locally AND result IS NULL;

CREATE FUNCTION public.guard_pos_local_print()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pos_order_transactions t
    WHERE t.order_id = NEW.order_id AND t.print_locally
  ) OR EXISTS (
    SELECT 1 FROM public.orders o
    JOIN public.pos_order_transactions t ON t.order_number = o.order_number
    WHERE o.id = NEW.order_id AND o.source = 'counter'
      AND t.print_locally AND t.result IS NULL
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_pos_local_print() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_guard_pos_local_print
  BEFORE INSERT ON public.print_jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_pos_local_print();

CREATE FUNCTION public.create_pos_order_once(
  p_actor_id uuid, p_order jsonb, p_items jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_key uuid := (p_order->>'idempotency_key')::uuid;
  v_total int := (p_order->>'expected_total_cents')::int;
  v_sold_at timestamptz := (p_order->>'sold_at')::timestamptz;
  v_local boolean := (p_order->>'print_locally')::boolean;
  v_hash bytea;
  v_prior public.pos_order_transactions%ROWTYPE;
  v_result jsonb;
  v_order_id uuid;
BEGIN
  IF p_actor_id IS NULL OR v_key IS NULL OR v_total IS NULL OR v_total < 0
     OR v_sold_at IS NULL OR v_local IS NULL
     OR p_order->>'order_number' IS NULL OR p_items IS NULL THEN
    RAISE EXCEPTION 'pos_invalid_transaction';
  END IF;

  -- The server allocates a fresh human-readable reference per attempt.
  -- Hash structured input excluding ONLY that reference; never retain a
  -- second plaintext copy of customer details in this ledger.
  v_hash := sha256(convert_to(jsonb_build_array(
    p_order - 'order_number', p_items
  )::text, 'UTF8'));

  -- A competing insert waits for its winner's transaction. If the winner
  -- rolls back, this one proceeds. No orphaned claim survives a failed RPC.
  INSERT INTO public.pos_order_transactions (
    idempotency_key, actor_id, request_hash, order_number, print_locally, sold_at
  ) VALUES (v_key, p_actor_id, v_hash, p_order->>'order_number', v_local, v_sold_at)
  ON CONFLICT (idempotency_key) DO NOTHING;

  IF NOT FOUND THEN
    SELECT * INTO STRICT v_prior FROM public.pos_order_transactions
     WHERE idempotency_key = v_key;
    IF v_prior.actor_id <> p_actor_id OR v_prior.request_hash <> v_hash THEN
      RAISE EXCEPTION 'pos_idempotency_conflict';
    END IF;
    -- Keep the UUID tombstone if an administrator purged an old ticket.
    IF v_prior.order_id IS NULL OR v_prior.result IS NULL THEN
      RAISE EXCEPTION 'pos_order_removed';
    END IF;
    RETURN v_prior.result;
  END IF;

  -- Check the clock only for a *new* sale; an old, already-confirmed sale is
  -- still safely replayable. Outside the window the device keeps it for review.
  IF NOT isfinite(v_sold_at) OR v_sold_at > now() + interval '5 minutes'
     OR v_sold_at < now() - interval '31 days' THEN
    RAISE EXCEPTION 'pos_invalid_sold_at';
  END IF;

  -- A QR transfer cannot be checked during an outage. Let a timely online
  -- QR sale benefit from the same UUID protection, but never backfill QR
  -- claims through the offline cash path. A committed replay returned above.
  IF p_order->>'payment_method' = 'qr_pay'
     AND (v_local OR v_sold_at < now() - interval '5 minutes') THEN
    RAISE EXCEPTION 'pos_qr_requires_online';
  END IF;

  -- Reuse all authoritative item, modifier, table and integer-price checks.
  -- A mismatch aborts the entire transaction, including notifications,
  -- automatic print jobs, the payment, the sale header and the UUID claim.
  v_result := public.create_pos_order(p_actor_id, p_order, p_items);
  IF (v_result->>'total_cents')::int IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'pos_total_mismatch';
  END IF;
  v_order_id := (v_result->>'order_id')::uuid;
  UPDATE public.payments SET paid_at = v_sold_at
   WHERE order_id = v_order_id AND status = 'succeeded'
     AND amount_cents = v_total AND method = p_order->>'payment_method';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pos_payment_not_recorded';
  END IF;

  v_result := v_result || jsonb_build_object(
    'idempotency_key', v_key, 'sold_at', p_order->>'sold_at'
  );
  UPDATE public.pos_order_transactions
     SET order_id = v_order_id, result = v_result
   WHERE idempotency_key = v_key;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.create_pos_order_once(uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pos_order_once(uuid, jsonb, jsonb)
  TO service_role;
COMMIT;
