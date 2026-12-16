ALTER TABLE quest_reasoning_state
    ADD COLUMN IF NOT EXISTS eval_state JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE quest_reasoning_attempts
    ADD COLUMN IF NOT EXISTS eval_metrics JSONB NOT NULL DEFAULT '{}'::jsonb;
