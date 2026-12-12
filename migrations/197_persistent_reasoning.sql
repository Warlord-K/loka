ALTER TABLE agent_tasks
  ADD COLUMN IF NOT EXISTS persistent_mode BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS persistent_deadline_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS persistent_paused_remaining_secs INT,
  ADD COLUMN IF NOT EXISTS verify_command TEXT,
  ADD COLUMN IF NOT EXISTS persistent_config JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_persistent_paused_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_persistent_paused_check
  CHECK (persistent_paused_remaining_secs IS NULL OR persistent_paused_remaining_secs >= 0);

CREATE TABLE IF NOT EXISTS quest_reasoning_state (
  task_id UUID PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
  session_id UUID REFERENCES agent_sessions(id) ON DELETE SET NULL,
  revision INT NOT NULL DEFAULT 0,
  deadline_at TIMESTAMPTZ,
  paused_remaining_secs INT,
  best_attempt_id UUID,
  best_score DOUBLE PRECISION,
  best_git_sha TEXT,
  hypothesis TEXT NOT NULL DEFAULT '',
  pinned_guidance TEXT NOT NULL DEFAULT '',
  open_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  dead_ends JSONB NOT NULL DEFAULT '[]'::jsonb,
  constraints_status JSONB NOT NULL DEFAULT '[]'::jsonb,
  next_plan TEXT NOT NULL DEFAULT '',
  updated_by_cli TEXT,
  updated_by_model TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (paused_remaining_secs IS NULL OR paused_remaining_secs >= 0)
);

CREATE TABLE IF NOT EXISTS quest_reasoning_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
  session_id UUID REFERENCES agent_sessions(id) ON DELETE SET NULL,
  run_id UUID REFERENCES session_runs(id) ON DELETE SET NULL,
  attempt_num INT NOT NULL,
  cli TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  hypothesis TEXT NOT NULL DEFAULT '',
  approach TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT 'inconclusive',
  score DOUBLE PRECISION,
  checks_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  git_sha TEXT,
  key_learning TEXT NOT NULL DEFAULT '',
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  duration_secs INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (attempt_num >= 1),
  CHECK (outcome IN ('improved', 'regressed', 'blocked', 'inconclusive')),
  CHECK (duration_secs >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_quest_reasoning_attempts_task_num
  ON quest_reasoning_attempts (task_id, attempt_num);

CREATE INDEX IF NOT EXISTS idx_quest_reasoning_attempts_task_created
  ON quest_reasoning_attempts (task_id, created_at DESC);

ALTER TABLE session_runs DROP CONSTRAINT IF EXISTS session_runs_nudge_check;
ALTER TABLE session_runs ADD CONSTRAINT session_runs_nudge_check
  CHECK (nudge IS NULL OR nudge IN ('report', 'verdict', 'persistent_attempt'));
