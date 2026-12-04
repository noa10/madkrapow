-- Durable print-job queue.
--
-- Replaces the claim-time `printed_<type>` order_events marker as the source of
-- truth for auto-printing. A row is created for every job an order needs, the
-- printer claims it under a 60-second lease, and the job only becomes `printed`
-- after the printer/client acknowledges success. A failed print is retried with
-- exponential backoff instead of being lost because a marker was written too
-- early. The legacy marker is still inserted on a successful ack so rolling
-- back to the old claim path cannot reprint an already-printed job.

BEGIN;

CREATE TABLE public.print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  job_type text NOT NULL CHECK (job_type IN ('kitchen_docket', 'receipt', 'grabfood_ticket')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'printing', 'printed', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  printed_at timestamptz,
  last_error text,
  claimed_by text,
  -- Minted on every claim. Only the client holding the current token may ack
  -- the lease; a reclaim rotates it so a late ack is a harmless no-op.
  claim_token uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, job_type)
);

-- The claim path only ever scans due pending jobs; the partial index keeps that
-- lookup cheap as printed history grows.
CREATE INDEX print_jobs_claim_idx ON public.print_jobs (status, available_at, created_at)
  WHERE status = 'pending';

-- Admin order-detail lookup.
CREATE INDEX print_jobs_order_idx ON public.print_jobs (order_id, created_at);

-- The legacy claim path dedupes by inserting a `printed_<type>` marker and
-- treating a unique violation as a lost race. The base order_events schema
-- never actually had that unique constraint, so add a partial one here. It
-- only covers print markers: status_changed events must stay repeatable.
--
-- Lock the table first: the legacy claim path may insert a marker between the
-- dedupe below and the index build, which would fail the whole migration. The
-- lock blocks writes (reads continue) until this transaction commits.
--
-- Take `orders` before `order_events`: order-write transactions (the status
-- RPCs) lock `orders` first and then insert `order_events`, and the trigger
-- created further down needs a share lock on `orders`. Matching that order
-- keeps this migration from deadlocking with in-flight order updates, and the
-- timeout bounds how long we wait for the locks.
SET lock_timeout = '10s';
LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.order_events IN SHARE ROW EXCLUSIVE MODE;

DELETE FROM public.order_events a
USING public.order_events b
WHERE a.id < b.id
  AND a.order_id = b.order_id
  AND a.event_type = b.event_type
  AND a.event_type IN ('printed_kitchen_docket', 'printed_receipt', 'printed_grabfood_ticket');

CREATE UNIQUE INDEX print_jobs_printed_event_unique
  ON public.order_events (order_id, event_type)
  WHERE event_type IN ('printed_kitchen_docket', 'printed_receipt', 'printed_grabfood_ticket');

-- Print jobs are internal queue state. The API routes and print workers use the
-- service-role key, which bypasses RLS. No anon/authenticated policies exist on
-- purpose: no browser or mobile user should read or mutate the queue directly.
ALTER TABLE public.print_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.print_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.print_jobs TO service_role;

-- Enqueue the jobs an order needs, mirroring jobTypesForOrder() in
-- apps/web/src/lib/printing/dispatch.ts. The trigger below calls this for every
-- order creation path (web checkout, POS counter, table QR, GrabFood, bulk),
-- so no individual route has to remember to enqueue.
CREATE OR REPLACE FUNCTION public.enqueue_print_jobs(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_types text[];
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- The legacy claim path only scanned active orders; a cancelled order must
  -- never reach paper even though the status matrix below treats it as paid.
  -- Park any jobs that were queued before cancellation so a lease expiry cannot
  -- resurrect them later.
  IF v_order.status = 'cancelled' THEN
    UPDATE public.print_jobs
    SET status = 'failed',
        locked_until = NULL,
        claim_token = NULL,
        last_error = 'Order cancelled',
        updated_at = now()
    WHERE order_id = p_order_id
      AND status IN ('pending', 'printing');
    RETURN;
  END IF;

  IF v_order.source = 'grabfood' THEN
    v_types := ARRAY['kitchen_docket', 'receipt'];
  ELSIF v_order.status = 'pending' THEN
    IF v_order.delivery_type = 'dine_in' OR v_order.source = 'counter' THEN
      v_types := ARRAY['kitchen_docket'];
    ELSE
      v_types := ARRAY[]::text[];
    END IF;
  ELSE
    v_types := ARRAY['kitchen_docket', 'receipt'];
  END IF;

  INSERT INTO public.print_jobs (order_id, job_type)
  SELECT p_order_id, t.job_type
  FROM unnest(v_types) AS t(job_type)
  -- Orders printed by the legacy path before this migration must not enqueue
  -- again when their status changes; the marker is the proof they printed.
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.order_events e
    WHERE e.order_id = p_order_id
      AND e.event_type = 'printed_' || t.job_type
  )
  ON CONFLICT (order_id, job_type) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_print_jobs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_print_jobs(uuid) TO service_role;

-- Trigger wrapper is SECURITY DEFINER so order inserts performed by any role
-- (including SECURITY DEFINER order RPCs) can enqueue without direct table
-- privileges.
CREATE OR REPLACE FUNCTION public.enqueue_print_jobs_on_order_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.enqueue_print_jobs(NEW.id);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_print_jobs_on_order_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_orders_enqueue_print_jobs
  AFTER INSERT OR UPDATE OF status, source, delivery_type ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.enqueue_print_jobs_on_order_change();

-- Claim up to p_limit due jobs for one channel. Expired leases are released
-- first, then `FOR UPDATE SKIP LOCKED` lets the bridge and merchant app poll
-- concurrently without handing the same job to both.
CREATE OR REPLACE FUNCTION public.claim_print_jobs(
  p_channel text,
  p_limit integer DEFAULT 10
)
RETURNS SETOF public.print_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Jobs printed by the legacy path while PRINT_JOBS_V2 was off still have
  -- queue rows. Close them out from the legacy marker instead of printing
  -- them again when the flag is turned on.
  UPDATE public.print_jobs pj
  SET status = 'printed',
      printed_at = now(),
      locked_until = NULL,
      claim_token = NULL,
      updated_at = now()
  FROM public.order_events e
  WHERE pj.status = 'pending'
    AND e.order_id = pj.order_id
    AND e.event_type = 'printed_' || pj.job_type;

  UPDATE public.print_jobs
  SET status = 'pending',
      locked_until = NULL,
      claim_token = NULL,
      available_at = now(),
      updated_at = now()
  WHERE status = 'printing' AND locked_until < now();

  RETURN QUERY
  WITH due AS (
    SELECT id
    FROM public.print_jobs
    WHERE status = 'pending'
      AND available_at <= now()
      -- Preserve the legacy claim windows: a flag-off rollout must not dump
      -- day-old orders onto paper when the queue is switched on.
      AND created_at >= CASE
        WHEN p_channel = 'bridge' THEN now() - interval '24 hours'
        ELSE now() - interval '30 minutes'
      END
    ORDER BY created_at, id
    LIMIT GREATEST(COALESCE(p_limit, 10), 0)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.print_jobs pj
  SET status = 'printing',
      attempts = pj.attempts + 1,
      locked_until = now() + interval '60 seconds',
      claimed_by = p_channel,
      claim_token = gen_random_uuid(),
      updated_at = now()
  FROM due
  WHERE pj.id = due.id
  RETURNING pj.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_print_jobs(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_print_jobs(text, integer) TO service_role;

-- Acknowledge a claimed job. Only the client holding the current lease token
-- may acknowledge it. Success marks the job printed and writes the legacy
-- `printed_<type>` marker; failure either reschedules with backoff or, after
-- five attempts, parks the job as failed for manual attention. Acks for rows
-- that are not `printing` (or whose token is stale, e.g. after a reclaim) are
-- no-ops, so duplicate and late acks are harmless.
CREATE OR REPLACE FUNCTION public.ack_print_job(
  p_job_id uuid,
  p_success boolean,
  p_error text DEFAULT NULL,
  p_claim_token uuid DEFAULT NULL
)
RETURNS public.print_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job public.print_jobs%ROWTYPE;
  v_backoff_seconds integer;
BEGIN
  SELECT * INTO v_job FROM public.print_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Already printed/failed/pending: return the current row unchanged.
  IF v_job.status <> 'printing' THEN
    RETURN v_job;
  END IF;

  -- Only the leaseholder may ack. A reclaim minted a new token, so an ack
  -- carrying the previous token (or none) must not change the row: otherwise
  -- it could mark a job printed while the new holder is still printing it.
  IF v_job.claim_token IS NULL OR v_job.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN v_job;
  END IF;

  IF COALESCE(p_success, false) THEN
    UPDATE public.print_jobs
    SET status = 'printed',
        printed_at = now(),
        locked_until = NULL,
        claim_token = NULL,
        last_error = NULL,
        updated_at = now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;

    -- Legacy rollback guard: the old claim path dedupes on this marker.
    INSERT INTO public.order_events (order_id, event_type, new_value)
    VALUES (
      v_job.order_id,
      'printed_' || v_job.job_type,
      jsonb_build_object('via', COALESCE(v_job.claimed_by, 'print_jobs'))
    )
    ON CONFLICT (order_id, event_type)
    WHERE event_type IN ('printed_kitchen_docket', 'printed_receipt', 'printed_grabfood_ticket')
    DO NOTHING;
  ELSIF v_job.attempts >= 5 THEN
    UPDATE public.print_jobs
    SET status = 'failed',
        locked_until = NULL,
        claim_token = NULL,
        last_error = p_error,
        updated_at = now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;
  ELSE
    v_backoff_seconds := LEAST(300, 15 * power(2, v_job.attempts - 1))::integer;
    UPDATE public.print_jobs
    SET status = 'pending',
        available_at = now() + make_interval(secs => v_backoff_seconds),
        locked_until = NULL,
        claim_token = NULL,
        last_error = p_error,
        updated_at = now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;
  END IF;

  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.ack_print_job(uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_print_job(uuid, boolean, text, uuid) TO service_role;

-- Admin API lookup: newest first. The route caps the response at 20.
CREATE OR REPLACE FUNCTION public.get_print_jobs(p_order_id uuid)
RETURNS SETOF public.print_jobs
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT *
  FROM public.print_jobs
  WHERE order_id = p_order_id
  ORDER BY created_at DESC, id DESC;
$$;

REVOKE ALL ON FUNCTION public.get_print_jobs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_print_jobs(uuid) TO service_role;

COMMIT;
