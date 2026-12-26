-- Migration 009: drop ix_availability_campsite_date. The unique key on
-- (campsite_id, date) already covers it, and it had no scans.
-- Not run automatically. CONCURRENTLY cannot run inside a transaction block.
DROP INDEX CONCURRENTLY IF EXISTS ix_availability_campsite_date;
