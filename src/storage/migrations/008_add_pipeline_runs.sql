-- Migration 008: pipeline_runs, written at the start and end of each sync run.
-- The pipeline also creates this table on startup if it is missing.
CREATE TABLE IF NOT EXISTS pipeline_runs (
  id          SERIAL PRIMARY KEY,
  kind        VARCHAR NOT NULL,
  region      VARCHAR,
  status      VARCHAR NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  counts      JSONB
);
CREATE INDEX IF NOT EXISTS ix_pipeline_runs_status_finished
  ON pipeline_runs (status, finished_at);
