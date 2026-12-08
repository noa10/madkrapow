-- Remove the one-time legacy import RPC.
--
-- import_legacy_order() (migration 051) wrote into legacy_import_records as an
-- audit trail; that table was dropped in 20261207140000, so the function can
-- no longer run. The HubboPOS/legacy importers (scripts/import-hubbo-pos,
-- scripts/import-legacy-pos) are historical — the import completed 2026-11-06.

DROP FUNCTION IF EXISTS public.import_legacy_order(jsonb);
