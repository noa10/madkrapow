-- Print queue observability.
--
-- The queue already records the current state of every job. That is enough to
-- answer "what is stuck right now", but not "how often did the printer fail
-- today" or "are leases expiring". This migration adds an append-only event
-- log written by the claim, ack and retry paths, plus one service-role RPC that
-- the admin dashboard and the health cron read.

BEGIN;

CREATE TABLE public.print_job_events (
  id bigserial PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES public.print_jobs(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  job_type text NOT NULL,
  event text NOT NULL CHECK (event IN ('claimed', 'printed', 'ack_failed', 'lease_expired', 'retried')),
  channel text,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX print_job_events_created_idx ON public.print_job_events (created_at DESC);
CREATE INDEX print_job_events_event_idx ON public.print_job_events (event, created_at DESC);
CREATE INDEX print_job_events_job_idx ON public.print_job_events (job_id, created_at DESC);

ALTER TABLE public.print_job_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.print_job_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.print_job_events TO service_role;

-- Claim path: log the legacy-marker reconciliation, expired leases and every
-- successful claim. The return shape is unchanged so existing clients keep
-- working.
CREATE OR REPLACE FUNCTION public.claim_print_jobs(
  p_channel text,
  p_limit integer DEFAULT 10
)
RETURNS SETOF public.print_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job public.print_jobs%ROWTYPE;
BEGIN
  WITH synced AS (
    UPDATE public.print_jobs pj
    SET status = 'printed',
        printed_at = now(),
        locked_until = NULL,
        claim_token = NULL,
        updated_at = now()
    FROM public.order_events e
    WHERE pj.status = 'pending'
      AND e.order_id = pj.order_id
      AND e.event_type = 'printed_' || pj.job_type
    RETURNING pj.id, pj.order_id, pj.job_type
  )
  INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
  SELECT id, order_id, job_type, 'printed', 'legacy_marker', 'closed from legacy marker'
  FROM synced;

  WITH expired AS (
    UPDATE public.print_jobs
    SET status = 'pending',
        locked_until = NULL,
        claim_token = NULL,
        available_at = now(),
        updated_at = now()
    WHERE status = 'printing' AND locked_until < now()
    RETURNING id, order_id, job_type, claimed_by
  )
  INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
  SELECT id, order_id, job_type, 'lease_expired', claimed_by, 'lease expired before ack'
  FROM expired;

  FOR v_job IN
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
    RETURNING pj.*
  LOOP
    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'claimed', p_channel);

    RETURN NEXT v_job;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_print_jobs(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_print_jobs(text, integer) TO service_role;

-- Ack path: log the success or failure for every real transition. No-op acks
-- (wrong token, already printed) are not events.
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

  IF v_job.status <> 'printing' THEN
    RETURN v_job;
  END IF;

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

    INSERT INTO public.order_events (order_id, event_type, new_value)
    VALUES (
      v_job.order_id,
      'printed_' || v_job.job_type,
      jsonb_build_object('via', COALESCE(v_job.claimed_by, 'print_jobs'))
    )
    ON CONFLICT (order_id, event_type)
    WHERE event_type IN ('printed_kitchen_docket', 'printed_receipt', 'printed_grabfood_ticket')
    DO NOTHING;

    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'printed', v_job.claimed_by);
  ELSIF v_job.attempts >= 5 THEN
    UPDATE public.print_jobs
    SET status = 'failed',
        locked_until = NULL,
        claim_token = NULL,
        last_error = p_error,
        updated_at = now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;

    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'ack_failed', v_job.claimed_by, p_error);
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

    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'ack_failed', v_job.claimed_by, p_error);
  END IF;

  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.ack_print_job(uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_print_job(uuid, boolean, text, uuid) TO service_role;

-- Retry path: a staff retry is worth seeing on the dashboard, especially when
-- it repeats for the same order.
CREATE OR REPLACE FUNCTION public.retry_print_job(p_job_id uuid)
RETURNS public.print_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job public.print_jobs%ROWTYPE;
BEGIN
  SELECT *
  INTO v_job
  FROM public.print_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_job.status <> 'failed' THEN
    RETURN v_job;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.orders
    WHERE id = v_job.order_id AND status = 'cancelled'
  ) THEN
    RETURN v_job;
  END IF;

  UPDATE public.print_jobs
  SET status = 'pending',
      attempts = 0,
      available_at = now(),
      locked_until = NULL,
      claim_token = NULL,
      last_error = NULL,
      created_at = now(),
      updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel)
  VALUES (v_job.id, v_job.order_id, v_job.job_type, 'retried', 'staff');

  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.retry_print_job(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_print_job(uuid) TO service_role;

-- One snapshot for the dashboard and the health cron.
CREATE OR REPLACE FUNCTION public.get_print_job_metrics(
  p_since timestamptz DEFAULT now() - interval '24 hours'
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'since', p_since,
    'generated_at', now(),
    'jobs', (
      SELECT jsonb_build_object(
        'pending', count(*) FILTER (WHERE status = 'pending'),
        'printing', count(*) FILTER (WHERE status = 'printing'),
        'printed', count(*) FILTER (WHERE status = 'printed'),
        'failed', count(*) FILTER (WHERE status = 'failed')
      )
      FROM public.print_jobs
    ),
    'events', (
      SELECT jsonb_build_object(
        'claimed', count(*) FILTER (WHERE event = 'claimed'),
        'printed', count(*) FILTER (WHERE event = 'printed'),
        'ack_failed', count(*) FILTER (WHERE event = 'ack_failed'),
        'lease_expired', count(*) FILTER (WHERE event = 'lease_expired'),
        'retried', count(*) FILTER (WHERE event = 'retried')
      )
      FROM public.print_job_events
      WHERE created_at >= p_since
    ),
    'oldest_pending_age_seconds', COALESCE((
      SELECT EXTRACT(EPOCH FROM (now() - min(created_at)))::bigint
      FROM public.print_jobs
      WHERE status = 'pending'
    ), 0),
    'stuck_leases', (
      SELECT count(*)
      FROM public.print_jobs
      WHERE status = 'printing' AND locked_until < now()
    )
  );
$$;

REVOKE ALL ON FUNCTION public.get_print_job_metrics(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_print_job_metrics(timestamptz) TO service_role;

COMMIT;
