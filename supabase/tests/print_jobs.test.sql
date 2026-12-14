-- pgTAP probes for the durable print queue
-- (migration 20261202090000_print_jobs.sql).
--
-- Covers the dispatch matrix, trigger coverage, claim leasing and claim-token
-- ownership, ack success / failure / idempotency, legacy-marker independence
-- (the queue is the only source of truth after the removal migration), and RLS
-- posture. All fixtures roll back.

BEGIN;
SELECT plan(50);

-- Fixtures -----------------------------------------------------------------
-- The trigger enqueues on INSERT, so each row below exercises one matrix cell.
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents) VALUES
  ('a1000000-0000-4000-8000-000000000001', 'PJ-GRAB-PAID',           'paid',      'grabfood', 'delivery',    0, 0),
  ('a1000000-0000-4000-8000-000000000002', 'PJ-GRAB-PENDING',        'pending',   'grabfood', 'delivery',    0, 0),
  ('a1000000-0000-4000-8000-000000000003', 'PJ-WEB-PENDING-DELIVERY', 'pending',  'web',      'delivery',    0, 0),
  ('a1000000-0000-4000-8000-000000000004', 'PJ-WEB-PENDING-DINEIN',  'pending',   'web',      'dine_in',     0, 0),
  ('a1000000-0000-4000-8000-000000000005', 'PJ-COUNTER-PENDING',     'pending',   'counter',  'self_pickup', 0, 0),
  ('a1000000-0000-4000-8000-000000000006', 'PJ-WEB-PAID',            'paid',      'web',      'delivery',    0, 0),
  ('a1000000-0000-4000-8000-000000000007', 'PJ-CANCELLED',           'cancelled', 'web',      'delivery',    0, 0),
  ('a1000000-0000-4000-8000-000000000008', 'PJ-UPDATE',              'pending',   'web',      'delivery',    0, 0);

-- Dispatch matrix ----------------------------------------------------------
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000001'),
  2::bigint, 'GrabFood order enqueues two jobs');                                        -- 1
SELECT ok(EXISTS (SELECT 1 FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000001' AND job_type = 'kitchen_docket'),
  'GrabFood order enqueues a kitchen docket');                                            -- 2
SELECT ok(EXISTS (SELECT 1 FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000001' AND job_type = 'receipt'),
  'GrabFood order enqueues a receipt');                                                   -- 3
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000002'),
  2::bigint, 'GrabFood source wins over pending status');                                 -- 4
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000003'),
  0::bigint, 'pending web delivery checkout enqueues nothing');                           -- 5
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000004'),
  1::bigint, 'pending dine-in order enqueues only a kitchen docket');                     -- 6
SELECT ok(EXISTS (SELECT 1 FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000004' AND job_type = 'kitchen_docket'),
  'pending dine-in docket is the right type');                                            -- 7
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000005'),
  1::bigint, 'pending counter order enqueues only a kitchen docket');                     -- 8
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000006'),
  2::bigint, 'paid web order enqueues docket and receipt');                               -- 9
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000007'),
  0::bigint, 'cancelled order never enqueues print jobs');                                -- 10

-- Trigger on status update -------------------------------------------------
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000008'),
  0::bigint, 'pending web order starts with no jobs');                                    -- 11
UPDATE public.orders SET status = 'paid' WHERE id = 'a1000000-0000-4000-8000-000000000008';
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000008'),
  2::bigint, 'payment status update enqueues docket and receipt');                        -- 12
UPDATE public.orders SET status = 'preparing' WHERE id = 'a1000000-0000-4000-8000-000000000008';
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000008'),
  2::bigint, 'later status updates do not duplicate jobs');                               -- 13
SELECT enqueue_print_jobs('a1000000-0000-4000-8000-000000000001');
SELECT is((SELECT count(*) FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000001'),
  2::bigint, 'explicit enqueue is idempotent');                                          -- 14

-- Claim leasing ------------------------------------------------------------
CREATE TEMP TABLE first_claim AS SELECT * FROM public.claim_print_jobs('bridge', 10);
SELECT is((SELECT count(*) FROM first_claim), 10::bigint,
  'claim returns every due job up to the limit');                                        -- 15
SELECT is((SELECT count(*) FROM first_claim WHERE status = 'printing' AND attempts = 1
  AND claimed_by = 'bridge' AND locked_until > now() AND claim_token IS NOT NULL), 10::bigint,
  'claimed jobs are leased to the channel with one attempt and a claim token');          -- 16
SELECT is((SELECT count(*) FROM public.claim_print_jobs('staff', 10)), 0::bigint,
  'a second channel cannot claim leased jobs');                                          -- 17

-- Expired lease requires physical review -----------------------------------
CREATE TEMP TABLE expired_job AS
SELECT id FROM first_claim WHERE job_type = 'kitchen_docket' LIMIT 1;
UPDATE public.print_jobs SET locked_until = now() - interval '1 minute'
WHERE id = (SELECT id FROM expired_job);
SELECT is((SELECT count(*) FROM public.claim_print_jobs('staff', 10)), 0::bigint,
  'an expired lease is parked, not automatically reclaimed');                          -- 18
SELECT public.resolve_uncertain_print_job((SELECT id FROM expired_job), 'reprint',
  (SELECT updated_at FROM public.print_jobs WHERE id = (SELECT id FROM expired_job)));
CREATE TEMP TABLE reclaimed AS SELECT * FROM public.claim_print_jobs('staff', 10);
SELECT is((SELECT attempts FROM reclaimed), 1,
  'an explicit reprint begins a new retry budget');                                     -- 19
SELECT isnt((SELECT claim_token FROM reclaimed),
  (SELECT claim_token FROM first_claim WHERE id = (SELECT id FROM reclaimed)),
  'a reviewed reprint receives a new claim token');                                      -- 20

-- Ack ownership ------------------------------------------------------------
SELECT is((SELECT (public.ack_print_job((SELECT id FROM reclaimed LIMIT 1), true, NULL,
    '00000000-0000-4000-8000-000000000001')).status),
  'printing', 'an ack with the wrong claim token is a no-op');                           -- 21

-- Ack success --------------------------------------------------------------
CREATE TEMP TABLE acked AS
  SELECT public.ack_print_job((SELECT id FROM reclaimed LIMIT 1), true, NULL,
    (SELECT claim_token FROM reclaimed LIMIT 1)) AS job;
SELECT is((SELECT (job).status FROM acked), 'printed', 'success ack marks the job printed'); -- 22
SELECT ok((SELECT (job).printed_at IS NOT NULL AND (job).locked_until IS NULL
  AND (job).claim_token IS NULL FROM acked),
  'success ack clears the lease, the claim token and stamps printed_at');                -- 23
SELECT ok(NOT EXISTS (
    SELECT 1 FROM public.order_events e
    WHERE e.order_id = (SELECT (job).order_id FROM acked)
      AND e.event_type = 'printed_' || (SELECT (job).job_type FROM acked)
  ), 'success ack writes no legacy marker (the queue is the source of truth)'); -- 24
SELECT is((SELECT (public.ack_print_job((SELECT id FROM reclaimed LIMIT 1), true, NULL,
    (SELECT claim_token FROM reclaimed LIMIT 1))).status),
  'printed', 're-acking a printed job returns it unchanged');                            -- 25

-- Ack on a non-printing job is a no-op -------------------------------------
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('a1000000-0000-4000-8000-000000000009', 'PJ-ACK-PENDING', 'paid', 'web', 'delivery', 0, 0);
SELECT is((SELECT (public.ack_print_job(
    (SELECT id FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-000000000009' AND job_type = 'receipt'),
    true, NULL, '00000000-0000-4000-8000-000000000002')).status),
  'pending', 'acking a pending job leaves it pending');                                  -- 26

-- Failure backoff ----------------------------------------------------------
CREATE TEMP TABLE failure_claim AS
  SELECT * FROM public.claim_print_jobs('bridge', 1);
SELECT is((SELECT count(*) FROM failure_claim), 1::bigint, 'one job claimed for failure test'); -- 27
CREATE TEMP TABLE failed_once AS
  SELECT public.ack_print_job((SELECT id FROM failure_claim), false, 'printer offline',
    (SELECT claim_token FROM failure_claim)) AS job;
SELECT is((SELECT (job).status FROM failed_once), 'pending', 'failure ack reschedules the job'); -- 28
SELECT ok((SELECT (job).available_at > now() AND (job).locked_until IS NULL
  AND (job).claim_token IS NULL AND (job).last_error = 'printer offline' FROM failed_once),
  'failure ack sets backoff, clears the lease and records the error');                   -- 29

-- Fifth failure parks the job ---------------------------------------------
UPDATE public.print_jobs SET status = 'printing', attempts = 5,
  locked_until = now() + interval '1 minute',
  claim_token = '00000000-0000-4000-8000-000000000003'
WHERE id = (SELECT id FROM failure_claim);
SELECT is((SELECT (public.ack_print_job((SELECT id FROM failure_claim), false, 'still offline',
    '00000000-0000-4000-8000-000000000003')).status),
  'failed', 'the fifth failed attempt parks the job');                                   -- 30

-- get_print_jobs -----------------------------------------------------------
SELECT is((SELECT count(*) FROM public.get_print_jobs('a1000000-0000-4000-8000-000000000001')),
  2::bigint, 'get_print_jobs returns one order''s jobs');                                -- 31
SELECT ok((SELECT bool_and(order_id = 'a1000000-0000-4000-8000-000000000001')
  FROM public.get_print_jobs('a1000000-0000-4000-8000-000000000001')),
  'get_print_jobs never leaks another order''s jobs');                                   -- 32

-- RLS and privileges -------------------------------------------------------
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.print_jobs'::regclass),
  'print_jobs has RLS enabled');                                                         -- 33
SELECT is((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'print_jobs'),
  0::bigint, 'print_jobs has no anon/authenticated policies');                            -- 34
SELECT ok(NOT has_function_privilege('anon', 'public.claim_print_jobs(text,integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.claim_print_jobs(text,integer)', 'EXECUTE'),
  'claim_print_jobs is service-role only');                                              -- 35

-- Cancellation parks already-queued jobs -----------------------------------
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('a1000000-0000-4000-8000-00000000000a', 'PJ-CANCEL-CLEANUP', 'pending', 'web', 'dine_in', 0, 0);
UPDATE public.orders SET status = 'cancelled' WHERE id = 'a1000000-0000-4000-8000-00000000000a';
SELECT is((SELECT count(*) FROM public.print_jobs
  WHERE order_id = 'a1000000-0000-4000-8000-00000000000a' AND status = 'failed'),
  1::bigint, 'cancelling an order parks its queued jobs');                               -- 36

-- Legacy markers no longer suppress enqueue ----------------------------------
-- After the removal migration the queue is the only source of truth: a stale
-- marker from the legacy path must not stop an order's jobs from enqueueing.
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('a1000000-0000-4000-8000-00000000000b', 'PJ-LEGACY-MARKER', 'paid', 'web', 'delivery', 0, 0);
DELETE FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-00000000000b';
INSERT INTO public.order_events (order_id, event_type, new_value)
VALUES ('a1000000-0000-4000-8000-00000000000b', 'printed_kitchen_docket', '{"via":"legacy"}');
UPDATE public.orders SET status = 'preparing' WHERE id = 'a1000000-0000-4000-8000-00000000000b';
SELECT is((SELECT count(*) FROM public.print_jobs
  WHERE order_id = 'a1000000-0000-4000-8000-00000000000b'),
  2::bigint, 'a stale legacy marker no longer suppresses enqueue');                      -- 37

-- Legacy markers no longer close queue rows -----------------------------------
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('a1000000-0000-4000-8000-00000000000c', 'PJ-LEGACY-CLEANUP', 'paid', 'web', 'delivery', 0, 0);
INSERT INTO public.order_events (order_id, event_type, new_value)
VALUES ('a1000000-0000-4000-8000-00000000000c', 'printed_kitchen_docket', '{"via":"legacy"}');
CREATE TEMP TABLE cleanup_claim AS SELECT * FROM public.claim_print_jobs('bridge', 100);
SELECT is((SELECT count(*) FROM cleanup_claim
  WHERE order_id = 'a1000000-0000-4000-8000-00000000000c'),
  2::bigint, 'a legacy marker no longer closes its queued jobs');                        -- 38

-- Manual retry -------------------------------------------------------------
-- The fifth-failure job above is parked as `failed`; retrying it must reset
-- the whole lease/backoff state and make it claimable again.
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('a1000000-0000-4000-8000-00000000000d', 'PJ-RETRY-PENDING', 'paid', 'web', 'delivery', 0, 0);

-- Backdate the failed job past the staff claim window so the final claim probe
-- proves a manual retry refreshes created_at instead of stranding old jobs.
UPDATE public.print_jobs SET created_at = now() - interval '2 hours'
WHERE id = (SELECT id FROM failure_claim);

CREATE TEMP TABLE retried AS
  SELECT public.retry_print_job((SELECT id FROM failure_claim)) AS job;
SELECT is((SELECT (job).status FROM retried), 'pending',
  'retry moves a failed job back to pending');                                           -- 39
SELECT is((SELECT (job).attempts FROM retried), 0,
  'retry resets the attempt counter');                                                   -- 40
SELECT ok((SELECT (job).available_at <= now() AND (job).locked_until IS NULL
  AND (job).claim_token IS NULL AND (job).last_error IS NULL FROM retried),
  'retry clears the lease, backoff and last error');                                     -- 41

SELECT is((SELECT (public.retry_print_job(
    (SELECT id FROM public.print_jobs
     WHERE order_id = 'a1000000-0000-4000-8000-00000000000d' AND job_type = 'receipt'))).status),
  'pending', 'retrying a pending job returns it unchanged');                             -- 42
SELECT is((SELECT (public.retry_print_job(
    (SELECT id FROM public.print_jobs WHERE status = 'printing' LIMIT 1))).status),
  'printing', 'retrying a printing job returns it unchanged');                           -- 43
SELECT is((SELECT (public.retry_print_job((SELECT id FROM reclaimed LIMIT 1))).status),
  'printed', 'retrying a printed job returns it unchanged');                             -- 44
SELECT ok(public.retry_print_job('00000000-0000-4000-8000-000000000000') IS NULL,
  'retrying a missing job returns null');                                                -- 45
SELECT ok(NOT has_function_privilege('anon', 'public.retry_print_job(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.retry_print_job(uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.retry_print_job(uuid)', 'EXECUTE'),
  'retry_print_job is service-role only');                                               -- 46

CREATE TEMP TABLE retry_claim AS SELECT * FROM public.claim_print_jobs('retry-test', 100);
SELECT is((SELECT count(*) FROM retry_claim WHERE id = (SELECT id FROM failure_claim)),
  1::bigint, 'a retried job is claimable again');                                        -- 47
SELECT is((SELECT (public.retry_print_job(
    (SELECT id FROM public.print_jobs
     WHERE order_id = 'a1000000-0000-4000-8000-00000000000a' AND status = 'failed'))).status),
  'failed', 'retrying a cancelled order job leaves it failed');                          -- 48

-- History backfill ----------------------------------------------------------
-- Orders printed before the queue existed have markers but no rows. The
-- migration imports each marker as a terminal `printed` job so a later status
-- write cannot reprint the order; the statement is re-run here because these
-- fixtures are created after the migration.
INSERT INTO public.orders (id, order_number, status, source, delivery_type, subtotal_cents, total_cents)
VALUES ('a1000000-0000-4000-8000-00000000000e', 'PJ-BACKFILL', 'paid', 'web', 'delivery', 0, 0);
DELETE FROM public.print_jobs WHERE order_id = 'a1000000-0000-4000-8000-00000000000e';
INSERT INTO public.order_events (order_id, event_type, new_value)
VALUES ('a1000000-0000-4000-8000-00000000000e', 'printed_kitchen_docket', '{"via":"legacy"}'),
       ('a1000000-0000-4000-8000-00000000000e', 'printed_receipt', '{"via":"legacy"}');
INSERT INTO public.print_jobs (order_id, job_type, status, attempts, printed_at, created_at)
SELECT e.order_id, replace(e.event_type, 'printed_', ''), 'printed', 0, e.created_at, e.created_at
FROM public.order_events e
WHERE e.order_id = 'a1000000-0000-4000-8000-00000000000e'
  AND e.event_type IN ('printed_kitchen_docket', 'printed_receipt')
ON CONFLICT (order_id, job_type) DO NOTHING;
SELECT is((SELECT count(*) FROM public.print_jobs
  WHERE order_id = 'a1000000-0000-4000-8000-00000000000e' AND status = 'printed'),
  2::bigint, 'history backfill imports marker-only orders as terminal printed jobs');     -- 49
UPDATE public.orders SET status = 'preparing' WHERE id = 'a1000000-0000-4000-8000-00000000000e';
SELECT is((SELECT count(*) FROM public.print_jobs
  WHERE order_id = 'a1000000-0000-4000-8000-00000000000e' AND status = 'pending'),
  0::bigint, 'a status write on a backfilled order enqueues no new jobs');                -- 50

SELECT * FROM finish();
ROLLBACK;
