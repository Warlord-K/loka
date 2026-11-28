ALTER TABLE world_rules
  ADD COLUMN IF NOT EXISTS agent_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS team_ids UUID[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION world_rules_forget_target() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE world_rules
  SET agent_ids = array_remove(agent_ids, OLD.id),
      team_ids = array_remove(team_ids, OLD.id),
      enabled = enabled AND cardinality(array_remove(agent_ids, OLD.id)) + cardinality(array_remove(team_ids, OLD.id)) > 0,
      updated_at = NOW()
  WHERE OLD.id = ANY(agent_ids) OR OLD.id = ANY(team_ids);
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS world_rules_forget_agent ON agent_profiles;
CREATE TRIGGER world_rules_forget_agent AFTER DELETE ON agent_profiles
  FOR EACH ROW EXECUTE FUNCTION world_rules_forget_target();

DROP TRIGGER IF EXISTS world_rules_forget_team ON agent_teams;
CREATE TRIGGER world_rules_forget_team AFTER DELETE ON agent_teams
  FOR EACH ROW EXECUTE FUNCTION world_rules_forget_target();
