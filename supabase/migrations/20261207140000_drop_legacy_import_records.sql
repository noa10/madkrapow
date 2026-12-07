-- Drop the one-time HubboPOS legacy import audit table.
--
-- It captured the raw payloads of the 2026-11-06 legacy POS import
-- (16,504 rows / ~17 MB) and has had no readers since the import was
-- reconciled. A full CSV export was taken before dropping:
--
--   backups/legacy_import_records_2026-12-07.csv   (repo is gitignored for backups/)
--
-- The parent table legacy_import_batches is intentionally kept (no FK from
-- this side once the table is gone) so the batch-level history survives.

DROP TABLE IF EXISTS public.legacy_import_records;
