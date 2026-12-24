-- Print queue health: stop old history from keeping the alert red forever.
--
-- Three related gaps:
--   1. get_print_job_metrics counted every job row ever written, so a job that
--      failed days ago kept jobs.failed > 0 (and the health email firing) on
--      every run forever. Only jobs touched inside the p_since window count
--      now; pending/printing stay live gauges.
--   2. A pending job older than the widest claim window (24h, bridge) can
--      never be claimed again, yet it stayed pending forever: it kept the
--      "oldest pending" alert red, never became visible as failed, and could
--      not be retried (retry_print_job only accepts failed rows). The claim
--      path now parks those jobs as failed with an 'expired' event so staff
--      can retry or resolve them.
--   3. The health cron emailed on every run while unhealthy. A one-row state
--      table lets the cron suppress repeat alerts for a cooldown window.

BEGIN;

ALTER TABLE public.print_job_events
  DROP CONSTRAINT IF EXISTS print_job_events_event_check;
ALTER TABLE public.print_job_events
  ADD CONSTRAINT print_job_events_event_check
  CHECK (event IN ('claimed', 'printed', 'ack_failed', 'lease_expired', 'retried', 'expired'));

CREATE TABLE public.print_alert_state (
  id text PRIMARY KEY CHECK (id = 'health'),
  last_sent_at timestamptz NOT NULL,
  last_alerts jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.print_alert_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.print_alert_state FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.print_alert_state TO service_role;

-- Claim path: park leases that expired without an ack, park pending jobs that
-- outlived every claim window, then lease due jobs. Return shape unchanged.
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

  WITH stale AS (
    UPDATE public.print_jobs
    SET status = 'failed',
        locked_until = NULL,
        claim_token = NULL,
        last_error = 'Expired before any printer claimed it. Retry to print again.',
        updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
    WHERE status = 'pending'
      AND created_at < now() - interval '24 hours'
    RETURNING id, order_id, job_type
  )
  INSERT INTO public.print_job_events (job_id, order_id, job_type, event, channel, detail)
  SELECT id, order_id, job_type, 'expired', NULL, 'unclaimed for more than 24 hours; parked for staff review'
  FROM stale;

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

-- One snapshot for the dashboard and the health cron. pending/printing and
-- stuck_leases are live gauges; printed/failed only count rows updated in the
-- window, and events are windowed as before.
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
        'printed', count(*) FILTER (WHERE status = 'printed' AND COALESCE(printed_at, updated_at) >= p_since),
        'failed', count(*) FILTER (WHERE status = 'failed' AND updated_at >= p_since)
      )
      FROM public.print_jobs
    ),
    'events', (
      SELECT jsonb_build_object(
        'claimed', count(*) FILTER (WHERE event = 'claimed'),
        'printed', count(*) FILTER (WHERE event = 'printed'),
        'ack_failed', count(*) FILTER (WHERE event = 'ack_failed'),
        'lease_expired', count(*) FILTER (WHERE event = 'lease_expired'),
        'retried', count(*) FILTER (WHERE event = 'retried'),
        'expired', count(*) FILTER (WHERE event = 'expired')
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
