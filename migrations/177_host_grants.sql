CREATE TABLE IF NOT EXISTS world_host_grants (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id        UUID REFERENCES orgs(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('command', 'path')),
  words         TEXT[] NOT NULL DEFAULT '{}',
  path          TEXT CHECK (path IS NULL OR length(path) BETWEEN 2 AND 1024),
  agent_ids     UUID[] NOT NULL DEFAULT '{}',
  team_ids      UUID[] NOT NULL DEFAULT '{}',
  github_repos  TEXT[] NOT NULL DEFAULT '{}',
  task_id       UUID REFERENCES agent_tasks(id) ON DELETE CASCADE,
  uses_left     INT CHECK (uses_left IS NULL OR uses_left >= 0),
  expires_at    TIMESTAMPTZ,
  note          TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by    TEXT NOT NULL DEFAULT 'person',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at  TIMESTAMPTZ,
  CONSTRAINT world_host_grants_shape CHECK (
    (kind = 'command' AND cardinality(words) BETWEEN 1 AND 64 AND path IS NULL)
    OR (kind = 'path' AND path IS NOT NULL AND cardinality(words) = 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_world_host_grants_owner ON world_host_grants (owner_user_id, created_at);

CREATE OR REPLACE FUNCTION world_host_grants_forget_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM world_host_grants
  WHERE (OLD.id = ANY(agent_ids) OR OLD.id = ANY(team_ids))
    AND cardinality(array_remove(agent_ids, OLD.id)) + cardinality(array_remove(team_ids, OLD.id)) = 0;
  UPDATE world_host_grants
  SET agent_ids = array_remove(agent_ids, OLD.id), team_ids = array_remove(team_ids, OLD.id)
  WHERE OLD.id = ANY(agent_ids) OR OLD.id = ANY(team_ids);
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS world_host_grants_forget_agent ON agent_profiles;
CREATE TRIGGER world_host_grants_forget_agent AFTER DELETE ON agent_profiles
  FOR EACH ROW EXECUTE FUNCTION world_host_grants_forget_target();

DROP TRIGGER IF EXISTS world_host_grants_forget_team ON agent_teams;
CREATE TRIGGER world_host_grants_forget_team AFTER DELETE ON agent_teams
  FOR EACH ROW EXECUTE FUNCTION world_host_grants_forget_target();

CREATE OR REPLACE FUNCTION world_host_grants_owner_left() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    DELETE FROM world_host_grants WHERE OLD.id = ANY(agent_ids);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS world_host_grants_owner_left ON agent_profiles;
CREATE TRIGGER world_host_grants_owner_left AFTER UPDATE OF owner_user_id ON agent_profiles
  FOR EACH ROW EXECUTE FUNCTION world_host_grants_owner_left();
