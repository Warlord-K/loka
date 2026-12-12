ALTER TABLE schedules ADD COLUMN IF NOT EXISTS target_session_id UUID REFERENCES agent_sessions(id) ON DELETE CASCADE;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS wait_reason TEXT;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS wait_interval_secs INTEGER;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS one_shot BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS wait_state TEXT;

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_script_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_script_check
  CHECK (
    (kind = 'script') = (script IS NOT NULL)
    AND (kind IN ('http', 'tool')) = (check_config IS NOT NULL)
    AND (kind NOT IN ('script', 'http', 'tool') OR cron_expression IS NOT NULL OR run_at IS NOT NULL OR wait_interval_secs IS NOT NULL)
  );

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_quest_wait_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_quest_wait_check
  CHECK (
    (target_session_id IS NULL AND wait_state IS NULL AND wait_reason IS NULL AND wait_interval_secs IS NULL)
    OR (
      target_session_id IS NOT NULL
      AND task_id IS NOT NULL
      AND one_shot = TRUE
      AND wait_state IN ('waiting', 'matched', 'timed_out', 'cancelled')
      AND wait_reason IS NOT NULL AND btrim(wait_reason) <> ''
      AND wait_interval_secs IS NOT NULL AND wait_interval_secs >= 30 AND wait_interval_secs <= 3600
      AND expires_at IS NOT NULL
      AND kind IN ('script', 'http')
      AND condition IS NOT NULL
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_active_quest_wait
  ON schedules (target_session_id)
  WHERE target_session_id IS NOT NULL AND wait_state = 'waiting';

CREATE INDEX IF NOT EXISTS idx_schedules_task_active_wait
  ON schedules (task_id)
  WHERE target_session_id IS NOT NULL AND wait_state = 'waiting';

CREATE INDEX IF NOT EXISTS idx_schedules_quest_wait_expires
  ON schedules (expires_at)
  WHERE target_session_id IS NOT NULL AND wait_state = 'waiting' AND enabled = TRUE;
