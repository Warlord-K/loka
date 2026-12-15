ALTER TABLE agent_profiles
    ADD COLUMN IF NOT EXISTS reasoning_effort TEXT
    CHECK (reasoning_effort IS NULL OR reasoning_effort IN ('minimal', 'low', 'medium', 'high', 'xhigh', 'max'));
