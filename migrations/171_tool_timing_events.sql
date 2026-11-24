ALTER TABLE session_run_events DROP CONSTRAINT session_run_events_kind_check;
ALTER TABLE session_run_events ADD CONSTRAINT session_run_events_kind_check
  CHECK (kind IN ('tool', 'result', 'text', 'error', 'tool_timing'));
