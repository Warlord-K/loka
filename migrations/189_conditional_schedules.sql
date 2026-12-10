ALTER TABLE agent_sessions DROP CONSTRAINT IF EXISTS agent_sessions_role_check;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_role_check
  CHECK (role IN ('main', 'task', 'aside', 'review', 'designer', 'direct', 'quick', 'action', 'script', 'check'));

ALTER TABLE session_runs DROP CONSTRAINT IF EXISTS session_runs_kind_check;
ALTER TABLE session_runs ADD CONSTRAINT session_runs_kind_check
  CHECK (kind IN ('turn', 'task', 'review', 'aside', 'followup', 'publish', 'direct', 'quick', 'action', 'script', 'check'));

ALTER TABLE schedules ADD COLUMN IF NOT EXISTS check_config JSONB;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS condition JSONB;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS notify_mode TEXT NOT NULL DEFAULT 'on_transition';
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS notify_recovery BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS cooldown_minutes INTEGER;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS last_signal_state TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS last_signal_at TIMESTAMPTZ;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS last_signal_summary TEXT;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS checks_run INTEGER NOT NULL DEFAULT 0;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS wakes_triggered INTEGER NOT NULL DEFAULT 0;

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_kind_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_kind_check
  CHECK (kind IN ('routine', 'heartbeat', 'action', 'script', 'http', 'tool'));

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_script_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_script_check
  CHECK (
    (kind = 'script') = (script IS NOT NULL)
    AND (kind IN ('http', 'tool')) = (check_config IS NOT NULL)
    AND (kind NOT IN ('script', 'http', 'tool') OR (cron_expression IS NOT NULL OR run_at IS NOT NULL))
  );

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_notify_mode_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_notify_mode_check
  CHECK (notify_mode IN ('on_transition', 'every_match'));

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_cooldown_minutes_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_cooldown_minutes_check
  CHECK (cooldown_minutes IS NULL OR (cooldown_minutes >= 1 AND cooldown_minutes <= 10080));

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_last_signal_state_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_last_signal_state_check
  CHECK (last_signal_state IN ('ok', 'triggered', 'error'));

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_checks_run_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_checks_run_check
  CHECK (checks_run >= 0);

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_wakes_triggered_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_wakes_triggered_check
  CHECK (wakes_triggered >= 0);

CREATE OR REPLACE FUNCTION world_watch_is_error(event_type TEXT, payload JSONB) RETURNS BOOLEAN AS $$
BEGIN
  IF right(event_type, 7) = '.failed' OR right(event_type, 6) = '.error'
     OR event_type IN ('task.failed', 'action.failed', 'run.failed', 'script.failed', 'schedule.failed') THEN
    RETURN TRUE;
  END IF;
  IF payload IS NULL OR jsonb_typeof(payload) <> 'object' THEN
    RETURN FALSE;
  END IF;
  IF COALESCE(btrim(payload->>'error'), '') <> '' THEN
    RETURN TRUE;
  END IF;
  IF lower(COALESCE(payload->>'status', '')) IN ('failed', 'failure', 'error', 'timed_out', 'cancelled') THEN
    RETURN TRUE;
  END IF;
  IF lower(COALESCE(payload->>'conclusion', '')) IN ('failure', 'failed', 'error', 'timed_out', 'cancelled', 'startup_failure') THEN
    RETURN TRUE;
  END IF;
  IF lower(COALESCE(payload->>'state', '')) IN ('failed', 'failure', 'error') THEN
    RETURN TRUE;
  END IF;
  RETURN FALSE;
END;
$$ LANGUAGE plpgsql IMMUTABLE;
