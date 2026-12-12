ALTER TABLE world_rules
  ADD COLUMN IF NOT EXISTS domain TEXT;

ALTER TABLE world_rules DROP CONSTRAINT IF EXISTS world_rules_domain_check;
ALTER TABLE world_rules ADD CONSTRAINT world_rules_domain_check
  CHECK (domain IS NULL OR (length(domain) BETWEEN 1 AND 64 AND domain ~ '^[a-z0-9][a-z0-9_-]*$'));

CREATE INDEX IF NOT EXISTS idx_world_rules_domain
  ON world_rules (domain)
  WHERE domain IS NOT NULL;
