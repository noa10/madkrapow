-- A print claim proves ownership, not whether paper came out. When the
-- lease expires or the sender reports an ambiguous write, park the job in
-- failed with a specific marker. Nothing automatically sends it again.
BEGIN;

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
  WITH expired AS (
    UPDATE public.print_jobs
    SET status = 'failed',
        locked_until = NULL,
        claim_token = NULL,
        last_error = 'PRINT_OUTCOME_UNCERTAIN: Lease expired after a claim. Check the printer before retrying.',
        updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
    WHERE status = 'printing' AND locked_until <= now()
    RETURNING id, order_id, job_type, claimed_by
  )
  INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
  SELECT id, order_id, job_type, 'lease_expired', claimed_by, 'lease expired before ack; parked for staff review'
  FROM expired;

  FOR v_job IN
    WITH due AS (
      SELECT id
      FROM public.print_jobs
      WHERE status = 'pending'
        AND available_at <= now()
        -- Bound how far back a claim reaches: the long-lived bridge may catch
        -- up on up to a day of queued work, while a hand-opened app only
        -- looks back 30 minutes so it cannot dump a backlog onto paper.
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
        updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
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

-- Ack without the legacy marker write: printing is recorded solely by the
-- queue row and its printed event.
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
        updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
    WHERE id = p_job_id
    RETURNING * INTO v_job;

    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'printed', v_job.claimed_by);
  ELSIF v_job.attempts >= 5 OR starts_with(COALESCE(p_error, ''), 'PRINT_OUTCOME_UNCERTAIN:') THEN
    UPDATE public.print_jobs
    SET status = 'failed',
        locked_until = NULL,
        claim_token = NULL,
        last_error = p_error,
        updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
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
        updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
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

  IF v_job.status <> 'failed'
    OR starts_with(COALESCE(v_job.last_error, ''), 'PRINT_OUTCOME_UNCERTAIN:') THEN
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
      updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel)
  VALUES (v_job.id, v_job.order_id, v_job.job_type, 'retried', 'staff');

  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.retry_print_job(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_print_job(uuid) TO service_role;

-- Only a staff review can resolve an uncertain job. Matching the observed
-- updated_at prevents a delayed review action from operating on a newer attempt.
CREATE OR REPLACE FUNCTION public.resolve_uncertain_print_job(
  p_job_id uuid,
  p_resolution text,
  p_expected_updated_at timestamptz
)
RETURNS public.print_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job public.print_jobs%ROWTYPE;
BEGIN
  IF p_resolution IS NULL OR p_resolution NOT IN ('reprint', 'verified_printed') THEN
    RAISE EXCEPTION 'Invalid uncertain print resolution' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_job FROM public.print_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_job.status <> 'failed'
    OR NOT starts_with(COALESCE(v_job.last_error, ''), 'PRINT_OUTCOME_UNCERTAIN:')
    OR v_job.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN v_job;
  END IF;

  IF p_resolution = 'verified_printed' THEN
    UPDATE public.print_jobs
    SET status = 'printed', printed_at = now(), last_error = NULL,
        locked_until = NULL, claim_token = NULL, updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
    WHERE id = p_job_id RETURNING * INTO v_job;

    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'printed', 'staff', 'Staff physically verified the original print.');
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.orders WHERE id = v_job.order_id AND status = 'cancelled'
  ) THEN
    UPDATE public.print_jobs
    SET status = 'pending', attempts = 0, available_at = now(), created_at = now(),
        locked_until = NULL, claim_token = NULL, last_error = NULL, updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
    WHERE id = p_job_id RETURNING * INTO v_job;

    INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
    VALUES (v_job.id, v_job.order_id, v_job.job_type, 'retried', 'staff', 'Staff authorised a reprint after checking the printer.');
  END IF;
  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_uncertain_print_job(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_uncertain_print_job(uuid, text, timestamptz) TO service_role;

COMMIT;
