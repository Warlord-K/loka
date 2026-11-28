ALTER TABLE world_rules ADD COLUMN IF NOT EXISTS default_key TEXT CHECK (default_key IS NULL OR length(default_key) BETWEEN 1 AND 60);

CREATE UNIQUE INDEX IF NOT EXISTS idx_world_rules_default_key ON world_rules (user_id, default_key) WHERE default_key IS NOT NULL;

ALTER TABLE world_rules DROP CONSTRAINT IF EXISTS world_rules_scope_check;
ALTER TABLE world_rules ADD CONSTRAINT world_rules_scope_check CHECK (scope IN ('all', 'talk', 'work', 'allow', 'care'));
ALTER TABLE world_rules ADD CONSTRAINT world_rules_care_check CHECK (scope <> 'care' OR body IN ('careful', 'balanced', 'fun'));
