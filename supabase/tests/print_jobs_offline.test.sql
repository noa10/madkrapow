-- pgTAP probes for the printer-offline path.
--
-- A Grab order is claimed, the printer is offline for the first ack, the job
-- backs off, is reclaimed after the lease/backoff, prints once, and a late
-- duplicate ack must not print or mark it again. This is the automated
-- equivalent of the manual printer-offline smoke; the real printer cannot be
-- driven from CI.

BEGIN;
SELECT plan(17);

INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('c3000000-0000-4000-8000-000000000001', 'PJO-GRAB', 'paid', 'grabfood', 'delivery', 0, 0);

SELECT is((SELECT count(*) FROM public.print_jobs
  WHERE order_id = 'c3000000-0000-4000-8000-000000000001'), 2::bigint,
  'a paid Grab order enqueues a docket and a receipt');                                   -- 1

-- First claim, printer offline ---------------------------------------------
CREATE TEMP TABLE offline_claim AS SELECT * FROM public.claim_print_jobs('bridge', 1);
SELECT ok((SELECT job_type FROM offline_claim) IN ('kitchen_docket', 'receipt'),
  'one of the Grab jobs is claimed');                                                     -- 2

SELECT public.ack_print_job((SELECT id FROM offline_claim), false, 'printer offline',
  (SELECT claim_token FROM offline_claim));
SELECT is((SELECT status FROM public.print_jobs WHERE id = (SELECT id FROM offline_claim)),
  'pending', 'an offline ack returns the job to pending');                                -- 3
SELECT is((SELECT attempts FROM public.print_jobs WHERE id = (SELECT id FROM offline_claim)),
  1, 'the failed attempt is counted');                                                    -- 4
SELECT ok((SELECT available_at > now() FROM public.print_jobs WHERE id = (SELECT id FROM offline_claim)),
  'the failed attempt is backed off');                                                    -- 5
SELECT ok((SELECT status = 'pending' AND available_at > now()
  FROM public.print_jobs WHERE id = (SELECT id FROM offline_claim)),
  'the backed-off job is not due before its retry time');                                 -- 6

-- Printer back online: wait out the backoff and reclaim --------------------
UPDATE public.print_jobs SET available_at = now() WHERE id = (SELECT id FROM offline_claim);
CREATE TEMP TABLE offline_reclaim AS SELECT * FROM public.claim_print_jobs('bridge', 1);
SELECT is((SELECT id FROM offline_reclaim), (SELECT id FROM offline_claim),
  'the job is reclaimed after the backoff');                                              -- 7
SELECT is((SELECT attempts FROM offline_reclaim), 2,
  'the reclaim counts a second attempt');                                                 -- 8
SELECT isnt((SELECT claim_token FROM offline_reclaim),
  (SELECT claim_token FROM offline_claim), 'the reclaim rotates the claim token');        -- 9

SELECT public.ack_print_job((SELECT id FROM offline_reclaim), true, NULL,
  (SELECT claim_token FROM offline_reclaim));
SELECT is((SELECT status FROM public.print_jobs WHERE id = (SELECT id FROM offline_reclaim)),
  'printed', 'the successful retry prints the job');                                      -- 10
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'printed' AND job_id = (SELECT id FROM offline_reclaim)), 1::bigint,
  'the retry records exactly one printed event');                                         -- 11
SELECT is((SELECT count(*) FROM public.order_events
  WHERE order_id = 'c3000000-0000-4000-8000-000000000001'
    AND event_type = 'printed_' || (SELECT job_type FROM offline_reclaim)), 0::bigint,
  'the retry writes no legacy marker (queue is the source of truth)');                     -- 12

-- A late ack with the previous lease must not duplicate anything -----------
SELECT public.ack_print_job((SELECT id FROM offline_claim), true, NULL,
  (SELECT claim_token FROM offline_claim));
SELECT is((SELECT status FROM public.print_jobs WHERE id = (SELECT id FROM offline_claim)),
  'printed', 'a late ack with the old token leaves the job printed');                     -- 13
SELECT is((SELECT count(*) FROM public.print_job_events
  WHERE event = 'printed' AND job_id = (SELECT id FROM offline_claim)), 1::bigint,
  'the late ack adds no second printed event');                                           -- 14
SELECT is((SELECT count(*) FROM public.order_events
  WHERE order_id = 'c3000000-0000-4000-8000-000000000001'
    AND event_type = 'printed_' || (SELECT job_type FROM offline_claim)), 0::bigint,
  'the late ack writes no legacy marker');                                                -- 15

-- The printed job is never handed out again; the other job still is --------
CREATE TEMP TABLE final_claim AS SELECT * FROM public.claim_print_jobs('bridge', 10);
SELECT is((SELECT count(*) FROM final_claim
  WHERE id = (SELECT id FROM offline_claim)), 0::bigint,
  'the printed job is never reclaimed');                                                  -- 16
SELECT is((SELECT count(*) FROM final_claim), 1::bigint,
  'the other Grab job is claimable exactly once');                                        -- 17

SELECT * FROM finish();
ROLLBACK;
