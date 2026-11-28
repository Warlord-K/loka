ALTER TABLE session_runs
    ADD COLUMN IF NOT EXISTS cli_backend TEXT,
    ADD COLUMN IF NOT EXISTS cli_session_id TEXT,
    ADD COLUMN IF NOT EXISTS transcript_span JSONB;

ALTER TABLE session_runs
    DROP CONSTRAINT IF EXISTS session_runs_cli_session_id_valid;
ALTER TABLE session_runs
    ADD CONSTRAINT session_runs_cli_session_id_valid
    CHECK (cli_session_id IS NULL OR cli_session_id ~ '^[A-Za-z0-9_-]{1,128}$');

ALTER TABLE session_runs
    DROP CONSTRAINT IF EXISTS session_runs_transcript_span_object;
ALTER TABLE session_runs
    ADD CONSTRAINT session_runs_transcript_span_object
    CHECK (transcript_span IS NULL OR jsonb_typeof(transcript_span) = 'object');

CREATE INDEX IF NOT EXISTS idx_session_runs_cli_session
    ON session_runs (cli_backend, cli_session_id)
    WHERE cli_session_id IS NOT NULL;
