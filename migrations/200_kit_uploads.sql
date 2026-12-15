CREATE TABLE IF NOT EXISTS world_kit_uploads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT NOT NULL UNIQUE,
  key_hash BYTEA NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'team')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  author TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  manifest JSONB NOT NULL,
  needs JSONB NOT NULL DEFAULT '[]'::jsonb,
  revoked_at TIMESTAMPTZ,
  install_count INTEGER NOT NULL DEFAULT 0 CHECK (install_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_world_kit_uploads_active_token
  ON world_kit_uploads (token)
  WHERE revoked_at IS NULL;

ALTER TABLE world_kits
  ADD COLUMN IF NOT EXISTS registry_url TEXT,
  ADD COLUMN IF NOT EXISTS registry_key TEXT;
