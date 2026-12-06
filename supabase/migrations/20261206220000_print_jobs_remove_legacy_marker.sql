-- Remove the legacy `printed_<type>` marker dependency from the print queue.
--
-- Soak evidence (2026-12-06): every real order of the day printed through the
-- V2 queue — 7 orders, 16/16 jobs `printed`, zero pending or failed, lease
-- expiry and reclaim exercised — so the marker fallbacks are dead weight:
--   * enqueue_print_jobs skipped a job when a marker already existed;
--   * claim_print_jobs closed pending rows from markers written while the
--     flag was off;
--   * ack_print_job wrote a marker so a flag flip back to the legacy claim
--     path could not reprint.
-- The queue is now the only source of truth. PRINT_JOBS_V2 remains in the app
-- as a pause switch: off means the claim endpoints return nothing (auto-print
-- paused, manual printing still works), never a fallback to a marker scan.
--
-- Orders printed by the legacy path before the queue existed have markers but
-- no rows, and the enqueue trigger fires on every status/source/delivery_type
-- update — so the migration first imports each marker as a terminal `printed`
-- job. Without that, a later status repair (admin fix, GrabFood reconcile) on
-- such an order would enqueue fresh jobs and print duplicate paper.
--
-- The partial unique index print_jobs_printed_event_unique on order_events is
-- intentionally kept: nothing writes print markers anymore, but a revert to
-- the pre-removal claim path relies on that index for atomic claims, and
-- dropping it would silently break the dedupe of such a rollback.

BEGIN;

-- Import the legacy print history into the queue (see header). The marker is
-- proof the order printed, so it becomes a terminal `printed` job; ON CONFLICT
-- leaves any queue rows the order already has untouched.
INSERT INTO public.print_jobs (order_id, job_type, status, attempts, printed_at, created_at)
SELECT e.order_id,
       replace(e.event_type, 'printed_', ''),
       'printed',
       0,
       e.created_at,
       e.created_at
FROM public.order_events e
WHERE e.event_type IN ('printed_kitchen_docket', 'printed_receipt')
  AND e.order_id IS NOT NULL
ON CONFLICT (order_id, job_type) DO NOTHING;

-- Enqueue without marker suppression: a stale `printed_<type>` event no longer
-- stops an order's jobs from (re)queueing.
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

  -- A cancelled order must never reach paper even though the status matrix
  -- below treats it as paid. Park any jobs that were queued before
  -- cancellation so a lease expiry cannot resurrect them later.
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
  ON CONFLICT (order_id, job_type) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_print_jobs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_print_jobs(uuid) TO service_role;

-- Claim without the legacy-marker reconciliation: pending rows are only
-- closed by an ack. Expired-lease release and event logging are unchanged.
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
        updated_at = now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;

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

COMMIT;
