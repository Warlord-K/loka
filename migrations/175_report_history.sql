CREATE TABLE IF NOT EXISTS world_report_docs (
  report_id  UUID PRIMARY KEY REFERENCES world_reports(id) ON DELETE CASCADE,
  snapshot   BYTEA NOT NULL,
  pending    INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS world_report_doc_updates (
  id        BIGSERIAL PRIMARY KEY,
  report_id UUID NOT NULL REFERENCES world_reports(id) ON DELETE CASCADE,
  bytes     BYTEA NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_world_report_doc_updates_report ON world_report_doc_updates (report_id, id);

ALTER TABLE world_report_revisions ADD COLUMN IF NOT EXISTS version BYTEA;
ALTER TABLE world_report_revisions ADD COLUMN IF NOT EXISTS size INTEGER;
