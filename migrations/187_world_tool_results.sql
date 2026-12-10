CREATE TABLE world_tool_results (
  id              UUID PRIMARY KEY,
  agent_id        UUID NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  owner_user_id   UUID REFERENCES users(id) ON DELETE CASCADE,
  execution_scope UUID NOT NULL,
  trusted_device  BOOLEAN NOT NULL,
  body            BYTEA NOT NULL CHECK (octet_length(body) <= 16777216),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ NOT NULL
);

CREATE INDEX world_tool_results_scope_idx
  ON world_tool_results (agent_id, owner_user_id, execution_scope, trusted_device, created_at DESC);

CREATE INDEX world_tool_results_expiry_idx
  ON world_tool_results (expires_at);
