CREATE INDEX IF NOT EXISTS idx_session_runs_quick_finished ON session_runs (finished_at) WHERE kind = 'quick';

CREATE INDEX IF NOT EXISTS idx_agent_inbox_open_kind ON agent_inbox (agent_id, kind) WHERE status IN ('pending', 'processing');

CREATE OR REPLACE FUNCTION world_uuid(value text) RETURNS uuid
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN value::uuid END
$$;
