CREATE TABLE IF NOT EXISTS world_kits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id UUID NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'team')),
  source_agent_id UUID REFERENCES agent_profiles(id) ON DELETE SET NULL,
  source_team_id UUID REFERENCES agent_teams(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  manifest JSONB NOT NULL,
  needs JSONB NOT NULL DEFAULT '[]'::jsonb,
  scan_report JSONB NOT NULL DEFAULT '{}'::jsonb,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  install_count INTEGER NOT NULL DEFAULT 0 CHECK (install_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_world_kits_org_owner
  ON world_kits (org_id, owner_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_world_kits_active_token
  ON world_kits (token)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS world_kit_installs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kit_id UUID NOT NULL REFERENCES world_kits(id) ON DELETE CASCADE,
  installer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id UUID NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  created_agent_ids UUID[] NOT NULL DEFAULT '{}',
  created_team_id UUID REFERENCES agent_teams(id) ON DELETE SET NULL,
  installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_world_kit_installs_kit
  ON world_kit_installs (kit_id, installed_at DESC);

CREATE INDEX IF NOT EXISTS idx_world_kit_installs_installer
  ON world_kit_installs (installer_user_id, org_id, installed_at DESC);
