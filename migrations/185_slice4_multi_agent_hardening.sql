ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS continue_from_task_id UUID REFERENCES agent_tasks(id) ON DELETE SET NULL;
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_continue_from_not_self_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_continue_from_not_self_check
  CHECK (continue_from_task_id IS NULL OR continue_from_task_id <> id);
CREATE INDEX IF NOT EXISTS agent_tasks_continue_from_idx
  ON agent_tasks(continue_from_task_id)
  WHERE continue_from_task_id IS NOT NULL;

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS capability_grant JSONB;
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_capability_grant_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_capability_grant_check
  CHECK (capability_grant IS NULL OR jsonb_typeof(capability_grant) = 'object');

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS handoff_max_turns INTEGER;
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_handoff_max_turns_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_handoff_max_turns_check
  CHECK (handoff_max_turns IS NULL OR handoff_max_turns > 0);

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS handoff_spend_usd DOUBLE PRECISION;
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_handoff_spend_usd_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_handoff_spend_usd_check
  CHECK (handoff_spend_usd IS NULL OR handoff_spend_usd > 0);

ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS last_handoff_at TIMESTAMPTZ;
ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS handoff_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_sessions DROP CONSTRAINT IF EXISTS agent_sessions_handoff_count_check;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_handoff_count_check
  CHECK (handoff_count >= 0);
