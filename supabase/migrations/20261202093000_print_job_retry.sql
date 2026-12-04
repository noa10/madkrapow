-- Manual retry for failed print jobs.
--
-- A job is parked as `failed` once its automatic retry budget is exhausted (or
-- the order is cancelled). Staff can requeue a failed job from the web admin,
-- except when the order is cancelled. Only `failed` rows transition: returning
-- pending/printing/printed rows unchanged makes a double click or a stale UI
-- harmless and never resets an active lease.

BEGIN;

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

  -- Cancellation parks queued jobs as failed precisely so they never reach
  -- paper; a manual retry must not undo that.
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
      -- claim_print_jobs keeps its legacy created_at window (30m staff / 24h
      -- bridge), so refresh it or an older failed job could never be claimed.
      created_at = now(),
      updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.retry_print_job(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_print_job(uuid) TO service_role;

COMMIT;
