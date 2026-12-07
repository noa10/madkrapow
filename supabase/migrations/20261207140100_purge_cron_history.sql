-- Keep pg_cron run history bounded.
--
-- The 10-second merchant-notification cron (merchant-order-notifications)
-- writes ~8,600 rows/day into cron.job_run_details. With no retention this
-- table grew to 262k rows / 46 MB — the single largest relation in the
-- database, larger than all business data combined.
--
-- Purge anything older than 3 days every night at 03:15 UTC (11:15 MYT).
-- Idempotent: unschedule first if a job with this name already exists.

SELECT cron.unschedule('purge-cron-history')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-cron-history');

SELECT cron.schedule(
  'purge-cron-history',
  '15 3 * * *',
  $job$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '3 days'$job$
);
