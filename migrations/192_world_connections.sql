CREATE TABLE IF NOT EXISTS world_connections (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id                   UUID NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  provider                 TEXT NOT NULL CHECK (provider IN ('google_calendar', 'gmail', 'linear', 'notion')),
  external_account_email   TEXT,
  external_account_label   TEXT NOT NULL DEFAULT '',
  access_token_ciphertext  BYTEA,
  access_token_nonce       BYTEA CHECK (access_token_nonce IS NULL OR octet_length(access_token_nonce) = 12),
  refresh_token_ciphertext BYTEA,
  refresh_token_nonce      BYTEA CHECK (refresh_token_nonce IS NULL OR octet_length(refresh_token_nonce) = 12),
  scopes                   TEXT[] NOT NULL DEFAULT '{}',
  state                    TEXT NOT NULL DEFAULT 'connected' CHECK (state IN ('pending', 'connected', 'needs_reauth', 'revoked')),
  last_error               TEXT,
  expires_at               TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, org_id, provider),
  CHECK ((access_token_ciphertext IS NULL) = (access_token_nonce IS NULL)),
  CHECK ((refresh_token_ciphertext IS NULL) = (refresh_token_nonce IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_world_connections_user_org
  ON world_connections (user_id, org_id);

CREATE INDEX IF NOT EXISTS idx_world_connections_refresh_due
  ON world_connections (expires_at)
  WHERE state = 'connected' AND refresh_token_ciphertext IS NOT NULL;

CREATE TABLE IF NOT EXISTS world_connection_agents (
  connection_id UUID NOT NULL REFERENCES world_connections(id) ON DELETE CASCADE,
  agent_id      UUID NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  level         TEXT NOT NULL DEFAULT 'read' CHECK (level IN ('read', 'draft', 'write')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (connection_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_world_connection_agents_agent
  ON world_connection_agents (agent_id);

CREATE OR REPLACE FUNCTION world_connection_agent_owner() RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM world_connections c
    JOIN agent_profiles a ON a.id = NEW.agent_id
    WHERE c.id = NEW.connection_id
      AND a.owner_user_id = c.user_id
      AND a.org_id = c.org_id
  ) THEN
    RAISE EXCEPTION 'connection grants require an agent of the same owner and organization' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS world_connection_agent_owner ON world_connection_agents;
CREATE TRIGGER world_connection_agent_owner
BEFORE INSERT OR UPDATE ON world_connection_agents
FOR EACH ROW EXECUTE FUNCTION world_connection_agent_owner();

CREATE OR REPLACE FUNCTION world_connection_drop_agent_grants() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM world_connection_agents WHERE agent_id = NEW.id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS world_connection_agent_owner_changed ON agent_profiles;
CREATE TRIGGER world_connection_agent_owner_changed
AFTER UPDATE OF owner_user_id, org_id ON agent_profiles
FOR EACH ROW
WHEN (OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id OR OLD.org_id IS DISTINCT FROM NEW.org_id)
EXECUTE FUNCTION world_connection_drop_agent_grants();

CREATE TABLE IF NOT EXISTS world_oauth_states (
  state_hash               BYTEA PRIMARY KEY,
  user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id                   UUID NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  provider                 TEXT NOT NULL CHECK (provider IN ('google_calendar', 'gmail', 'linear', 'notion')),
  pkce_verifier_ciphertext BYTEA NOT NULL,
  pkce_verifier_nonce      BYTEA NOT NULL CHECK (octet_length(pkce_verifier_nonce) = 12),
  return_to                TEXT NOT NULL DEFAULT '/world',
  agent_id                 UUID REFERENCES agent_profiles(id) ON DELETE SET NULL,
  expires_at               TIMESTAMPTZ NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_world_oauth_states_expires
  ON world_oauth_states (expires_at);
