-- pgTAP probes for print queue observability
-- (migration 20261206090000_print_job_metrics.sql).
--
-- The claim/ack/retry paths must append exactly one event per real transition,
-- and the metrics RPC must summarise them. All fixtures roll back.

BEGIN;
SELECT plan(19);

INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('b2000000-0000-4000-8000-000000000001', 'PJM-OBS', 'paid', 'web', 'delivery', 0, 0);

-- Reserve the receipt for the separate generic retry assertion.
UPDATE public.print_jobs SET available_at = now() + interval '1 hour'
WHERE order_id = 'b2000000-0000-4000-8000-000000000001' AND job_type = 'receipt';

-- Claim --------------------------------------------------------------------
CREATE TEMP TABLE metrics_claim AS SELECT * FROM public.claim_print_jobs('bridge', 1);
SELECT is((SELECT count(*) FROM metrics_claim), 1::bigint,
  'one job claimed for the metrics fixtures');                                            -- 1
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'claimed' AND job_id = (SELECT id FROM metrics_claim)), 1::bigint,
  'a claim appends one claimed event');                                                   -- 2

-- Failed ack ---------------------------------------------------------------
SELECT public.ack_print_job((SELECT id FROM metrics_claim), false, 'printer offline',
  (SELECT claim_token FROM metrics_claim));
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'ack_failed' AND job_id = (SELECT id FROM metrics_claim)), 1::bigint,
  'a failed ack appends one ack_failed event');                                           -- 3
SELECT is((SELECT detail FROM public.print_job_events
  WHERE event = 'ack_failed' AND job_id = (SELECT id FROM metrics_claim)), 'printer offline',
  'the ack failure detail is recorded');                                                  -- 4

-- Expired lease ------------------------------------------------------------
UPDATE public.print_jobs
SET status = 'printing',
    locked_until = now() - interval '1 minute',
    claim_token = gen_random_uuid()
WHERE id = (SELECT id FROM metrics_claim);

SELECT is((SELECT count(*) FROM public.claim_print_jobs('bridge', 1)), 0::bigint,
  'the expired job is not automatically retried');
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'lease_expired' AND job_id = (SELECT id FROM metrics_claim)), 1::bigint,
  'releasing an expired lease appends one lease_expired event');                          -- 5
SELECT public.resolve_uncertain_print_job((SELECT id FROM metrics_claim), 'reprint',
  (SELECT updated_at FROM public.print_jobs WHERE id = (SELECT id FROM metrics_claim)));
CREATE TEMP TABLE metrics_reclaim AS SELECT * FROM public.claim_print_jobs('bridge', 1);
SELECT is((SELECT id FROM metrics_reclaim), (SELECT id FROM metrics_claim),
  'the expired job can be reclaimed only after staff authorise reprint');                                                        -- 6

-- Successful ack -----------------------------------------------------------
SELECT public.ack_print_job((SELECT id FROM metrics_reclaim), true, NULL,
  (SELECT claim_token FROM metrics_reclaim));
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'printed' AND job_id = (SELECT id FROM metrics_reclaim)), 1::bigint,
  'a successful ack appends one printed event');                                          -- 7

-- Manual retry -------------------------------------------------------------
UPDATE public.print_jobs
SET status = 'failed'
WHERE order_id = 'b2000000-0000-4000-8000-000000000001' AND job_type = 'receipt';
SELECT public.retry_print_job((
  SELECT id FROM public.print_jobs
  WHERE order_id = 'b2000000-0000-4000-8000-000000000001' AND job_type = 'receipt'
));
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'retried'
    AND job_id = (SELECT id FROM public.print_jobs
      WHERE order_id = 'b2000000-0000-4000-8000-000000000001' AND job_type = 'receipt')),
  1::bigint, 'a manual retry appends one retried event');                                 -- 8

-- Metrics snapshot ---------------------------------------------------------
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->'events'->>'claimed'),
  '2', 'metrics count both claims');                                                      -- 9
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->'events'->>'printed'),
  '1', 'metrics count the successful print');                                             -- 10
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->'events'->>'ack_failed'),
  '1', 'metrics count the failed ack');                                                   -- 11
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->'events'->>'lease_expired'),
  '1', 'metrics count the expired lease');                                                -- 12
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->'events'->>'retried'),
  '2', 'metrics count the two manual retries');                                                 -- 13
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->'jobs'->>'failed'),
  '0', 'the retried job is no longer counted as failed');                                 -- 14
SELECT ok((public.get_print_job_metrics(now() - interval '1 hour'))->>'oldest_pending_age_seconds' IS NOT NULL,
  'metrics report the oldest pending age');                                               -- 15
SELECT is((SELECT (public.get_print_job_metrics(now() - interval '1 hour'))->>'stuck_leases'),
  '0', 'metrics report no stuck leases after the reclaim');                               -- 16

-- RLS and privileges -------------------------------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.print_job_events'::regclass),
  'print_job_events has RLS enabled');                                                    -- 17
SELECT ok(NOT has_function_privilege('anon', 'public.get_print_job_metrics(timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.get_print_job_metrics(timestamptz)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.get_print_job_metrics(timestamptz)', 'EXECUTE'),
  'get_print_job_metrics is service-role only');                                          -- 18

SELECT * FROM finish();
ROLLBACK;
