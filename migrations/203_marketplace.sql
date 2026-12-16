ALTER TABLE world_kits
  DROP CONSTRAINT IF EXISTS world_kits_kind_check,
  ADD CONSTRAINT world_kits_kind_check CHECK (kind IN ('agent', 'team', 'skill'));

ALTER TABLE world_kits
  ADD COLUMN IF NOT EXISTS source_skill_id UUID REFERENCES world_skills(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS marketplace_status TEXT NOT NULL DEFAULT 'unlisted'
    CHECK (marketplace_status IN ('unlisted', 'pending_review', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS marketplace_category TEXT
    CHECK (marketplace_category IS NULL OR marketplace_category IN (
      'engineering', 'productivity', 'communication', 'data', 'design', 'research', 'automation'
    )),
  ADD COLUMN IF NOT EXISTS marketplace_tags TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS marketplace_featured BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS author_display_name TEXT,
  ADD COLUMN IF NOT EXISTS marketplace_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS marketplace_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS marketplace_reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS marketplace_review_note TEXT;

CREATE INDEX IF NOT EXISTS idx_world_kits_marketplace_approved
  ON world_kits (marketplace_featured DESC, install_count DESC, marketplace_reviewed_at DESC NULLS LAST)
  WHERE marketplace_status = 'approved' AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_world_kits_marketplace_review
  ON world_kits (marketplace_status, marketplace_submitted_at DESC NULLS LAST, updated_at DESC)
  WHERE marketplace_status <> 'unlisted';

ALTER TABLE world_kit_uploads
  DROP CONSTRAINT IF EXISTS world_kit_uploads_kind_check,
  ADD CONSTRAINT world_kit_uploads_kind_check CHECK (kind IN ('agent', 'team', 'skill'));

CREATE TABLE IF NOT EXISTS world_catalog_stats (
  slug TEXT PRIMARY KEY,
  install_count INTEGER NOT NULL DEFAULT 0 CHECK (install_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
