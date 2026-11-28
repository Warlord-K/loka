ALTER TABLE world_rules
  ADD COLUMN IF NOT EXISTS task_kinds TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS run_prefix_ledgers (
  run_id UUID PRIMARY KEY REFERENCES session_runs(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  task_id UUID REFERENCES agent_tasks(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('main', 'quest', 'quick', 'aside', 'review')),
  cli TEXT NOT NULL,
  model TEXT NOT NULL,
  template_bytes INTEGER NOT NULL DEFAULT 0,
  rules_bytes INTEGER NOT NULL DEFAULT 0,
  approvals_bytes INTEGER NOT NULL DEFAULT 0,
  notes_skills_bytes INTEGER NOT NULL DEFAULT 0,
  tool_schemas_bytes INTEGER NOT NULL DEFAULT 0,
  brief_messages_bytes INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  template_tokens INTEGER NOT NULL DEFAULT 0,
  rules_tokens INTEGER NOT NULL DEFAULT 0,
  approvals_tokens INTEGER NOT NULL DEFAULT 0,
  notes_skills_tokens INTEGER NOT NULL DEFAULT 0,
  tool_schemas_tokens INTEGER NOT NULL DEFAULT 0,
  brief_messages_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_run_prefix_ledgers_agent_created
  ON run_prefix_ledgers (agent_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_run_prefix_ledgers_role_cli
  ON run_prefix_ledgers (role, cli, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_run_prefix_ledgers_created
  ON run_prefix_ledgers (created_at);

CREATE TABLE IF NOT EXISTS agent_wake_ledgers (
  run_id UUID PRIMARY KEY REFERENCES session_runs(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  task_id UUID REFERENCES agent_tasks(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('main', 'quest', 'quick', 'aside', 'review')),
  cli TEXT NOT NULL,
  model TEXT NOT NULL,
  cause TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'work_done', 'routine', 'noop', 'failed', 'cancelled')),
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  cached_input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_wake_ledgers_agent_created
  ON agent_wake_ledgers (agent_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_wake_ledgers_cause_outcome
  ON agent_wake_ledgers (cause, outcome, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_wake_ledgers_created
  ON agent_wake_ledgers (created_at);

CREATE INDEX IF NOT EXISTS idx_agent_wake_ledgers_pending
  ON agent_wake_ledgers (run_id) WHERE outcome = 'pending';
