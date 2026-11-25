ALTER TABLE world_reports
  ADD COLUMN format TEXT NOT NULL DEFAULT 'markdown',
  ADD COLUMN share_token TEXT,
  ADD COLUMN shared_at TIMESTAMPTZ;

ALTER TABLE world_reports ADD CONSTRAINT world_reports_format_check
  CHECK (format IN ('markdown', 'html') AND (format = 'markdown' OR kind = 'doc'));

ALTER TABLE world_reports ADD CONSTRAINT world_reports_share_doc_check
  CHECK (share_token IS NULL OR kind = 'doc');

CREATE UNIQUE INDEX world_reports_share_token ON world_reports (share_token) WHERE share_token IS NOT NULL;
