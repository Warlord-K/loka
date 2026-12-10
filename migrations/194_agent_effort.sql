ALTER TABLE agent_profiles
    ADD COLUMN IF NOT EXISTS effort TEXT
    CHECK (effort IS NULL OR effort IN ('minimal', 'low', 'medium', 'high', 'xhigh', 'max'));
