ALTER TABLE agent_profiles
  DROP CONSTRAINT IF EXISTS agent_profiles_slug_key;

DROP INDEX IF EXISTS agent_profiles_handle_key_idx;
DROP INDEX IF EXISTS agent_slug_aliases_handle_key_idx;

CREATE UNIQUE INDEX IF NOT EXISTS agent_handle_taken
  ON agent_profiles (org_id, world_handle_key(slug));

ALTER TABLE agent_slug_aliases
  ADD COLUMN IF NOT EXISTS org_id UUID REFERENCES orgs(id) ON DELETE CASCADE;

UPDATE agent_slug_aliases a
   SET org_id = p.org_id
  FROM agent_profiles p
 WHERE p.id = a.agent_id
   AND a.org_id IS NULL;

DELETE FROM agent_slug_aliases
 WHERE org_id IS NULL;

ALTER TABLE agent_slug_aliases
  ALTER COLUMN org_id SET NOT NULL;

ALTER TABLE agent_slug_aliases
  DROP CONSTRAINT IF EXISTS agent_slug_aliases_pkey;

ALTER TABLE agent_slug_aliases
  ADD PRIMARY KEY (org_id, slug);

CREATE INDEX IF NOT EXISTS agent_slug_aliases_org_handle_key_idx
  ON agent_slug_aliases (org_id, world_handle_key(slug));

CREATE OR REPLACE FUNCTION world_agent_handle_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  resolved_org UUID;
BEGIN
  resolved_org := COALESCE(
    NEW.org_id,
    world_active_org(NEW.owner_user_id),
    world_only_org(),
    world_default_org()
  );
  NEW.org_id := resolved_org;
  PERFORM pg_advisory_xact_lock(hashtext('world_agent_handles'), hashtext(resolved_org::text));
  IF EXISTS (
       SELECT 1 FROM agent_profiles
        WHERE org_id = resolved_org
          AND id <> NEW.id
          AND slug <> NEW.slug
          AND world_handle_key(slug) = world_handle_key(NEW.slug))
     OR EXISTS (
       SELECT 1 FROM agent_slug_aliases
        WHERE org_id = resolved_org
          AND agent_id <> NEW.id
          AND world_handle_key(slug) = world_handle_key(NEW.slug)) THEN
    RAISE EXCEPTION '@% is taken', NEW.slug
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'agent_handle_taken';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS world_agent_handle_insert ON agent_profiles;
CREATE TRIGGER world_agent_handle_insert BEFORE INSERT ON agent_profiles
  FOR EACH ROW EXECUTE FUNCTION world_agent_handle_guard();

DROP TRIGGER IF EXISTS world_agent_handle_update ON agent_profiles;
CREATE TRIGGER world_agent_handle_update BEFORE UPDATE OF slug ON agent_profiles
  FOR EACH ROW WHEN (OLD.slug IS DISTINCT FROM NEW.slug) EXECUTE FUNCTION world_agent_handle_guard();

CREATE OR REPLACE FUNCTION world_agent_alias_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  resolved_org UUID;
BEGIN
  SELECT org_id INTO resolved_org FROM agent_profiles WHERE id = NEW.agent_id;
  IF resolved_org IS NULL THEN
    RETURN NULL;
  END IF;
  NEW.org_id := resolved_org;
  PERFORM pg_advisory_xact_lock(hashtext('world_agent_handles'), hashtext(resolved_org::text));
  IF EXISTS (
       SELECT 1 FROM agent_profiles
        WHERE org_id = resolved_org
          AND id <> NEW.agent_id
          AND world_handle_key(slug) = world_handle_key(NEW.slug))
     OR EXISTS (
       SELECT 1 FROM agent_slug_aliases
        WHERE org_id = resolved_org
          AND agent_id <> NEW.agent_id
          AND world_handle_key(slug) = world_handle_key(NEW.slug)) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS world_agent_alias_guard ON agent_slug_aliases;
CREATE TRIGGER world_agent_alias_guard BEFORE INSERT OR UPDATE ON agent_slug_aliases
  FOR EACH ROW EXECUTE FUNCTION world_agent_alias_guard();

ALTER TABLE world_skills
  DROP CONSTRAINT IF EXISTS world_skills_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS world_skills_org_name_key
  ON world_skills (org_id, name);
