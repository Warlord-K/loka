ALTER TABLE session_runs
    ADD COLUMN cache_write_input_tokens BIGINT CHECK (cache_write_input_tokens >= 0 AND cache_write_input_tokens <= input_tokens),
    ADD COLUMN cache_usage_measured BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN stable_head_fingerprint TEXT CHECK (stable_head_fingerprint ~ '^[0-9a-f]{64}$');

ALTER TABLE agent_usage_totals
    ADD COLUMN measured_input_tokens BIGINT CHECK (measured_input_tokens >= 0),
    ADD COLUMN measured_cached_input_tokens BIGINT CHECK (measured_cached_input_tokens >= 0);

CREATE OR REPLACE FUNCTION world_add_agent_usage(agent UUID, cost NUMERIC, tokens BIGINT, input_count BIGINT, cached_count BIGINT) RETURNS void AS $$
BEGIN
  IF agent IS NULL OR (cost = 0 AND tokens = 0 AND input_count = 0 AND cached_count = 0) THEN
    RETURN;
  END IF;
  INSERT INTO agent_usage_totals AS t (agent_id, cost_usd, tokens, measured_input_tokens, measured_cached_input_tokens)
  SELECT agent, cost, tokens, GREATEST($4, 0), GREATEST($5, 0) WHERE EXISTS (SELECT 1 FROM agent_profiles WHERE id = agent)
  ON CONFLICT (agent_id) DO UPDATE SET
    cost_usd = t.cost_usd + EXCLUDED.cost_usd,
    tokens = t.tokens + EXCLUDED.tokens,
    measured_input_tokens = COALESCE(t.measured_input_tokens, 0) + $4,
    measured_cached_input_tokens = COALESCE(t.measured_cached_input_tokens, 0) + $5;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION world_track_agent_usage() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM world_add_agent_usage(NEW.agent_id, NEW.cost_usd::numeric, NEW.input_tokens + NEW.cached_input_tokens + NEW.output_tokens,
      CASE WHEN NEW.cache_usage_measured THEN NEW.input_tokens ELSE 0 END, CASE WHEN NEW.cache_usage_measured THEN NEW.cached_input_tokens ELSE 0 END);
  ELSIF TG_OP = 'DELETE' THEN
    IF current_setting('loka.cleanup', true) = 'on' THEN
      RETURN NULL;
    END IF;
    PERFORM world_add_agent_usage(OLD.agent_id, -OLD.cost_usd::numeric, -(OLD.input_tokens + OLD.cached_input_tokens + OLD.output_tokens),
      CASE WHEN OLD.cache_usage_measured THEN -OLD.input_tokens ELSE 0 END, CASE WHEN OLD.cache_usage_measured THEN -OLD.cached_input_tokens ELSE 0 END);
  ELSIF NEW.agent_id IS DISTINCT FROM OLD.agent_id THEN
    PERFORM world_add_agent_usage(OLD.agent_id, -OLD.cost_usd::numeric, -(OLD.input_tokens + OLD.cached_input_tokens + OLD.output_tokens),
      CASE WHEN OLD.cache_usage_measured THEN -OLD.input_tokens ELSE 0 END, CASE WHEN OLD.cache_usage_measured THEN -OLD.cached_input_tokens ELSE 0 END);
    PERFORM world_add_agent_usage(NEW.agent_id, NEW.cost_usd::numeric, NEW.input_tokens + NEW.cached_input_tokens + NEW.output_tokens,
      CASE WHEN NEW.cache_usage_measured THEN NEW.input_tokens ELSE 0 END, CASE WHEN NEW.cache_usage_measured THEN NEW.cached_input_tokens ELSE 0 END);
  ELSE
    PERFORM world_add_agent_usage(NEW.agent_id, NEW.cost_usd::numeric - OLD.cost_usd::numeric,
      (NEW.input_tokens + NEW.cached_input_tokens + NEW.output_tokens) - (OLD.input_tokens + OLD.cached_input_tokens + OLD.output_tokens),
      CASE WHEN NEW.cache_usage_measured THEN NEW.input_tokens ELSE 0 END - CASE WHEN OLD.cache_usage_measured THEN OLD.input_tokens ELSE 0 END,
      CASE WHEN NEW.cache_usage_measured THEN NEW.cached_input_tokens ELSE 0 END - CASE WHEN OLD.cache_usage_measured THEN OLD.cached_input_tokens ELSE 0 END);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP FUNCTION world_add_agent_usage(UUID, NUMERIC, BIGINT);

DROP TRIGGER world_agent_usage_totals ON session_runs;
CREATE TRIGGER world_agent_usage_totals
  AFTER INSERT OR DELETE OR UPDATE OF agent_id, cost_usd, input_tokens, cached_input_tokens, output_tokens, cache_usage_measured ON session_runs
  FOR EACH ROW EXECUTE FUNCTION world_track_agent_usage();

CREATE OR REPLACE FUNCTION world_fold_unfinished_usage() RETURNS trigger AS $$
DECLARE
  d_in BIGINT;
  d_cached BIGINT;
  d_write BIGINT;
  d_out BIGINT;
BEGIN
  IF NEW.status IN ('queued', 'running', 'completed') THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('queued', 'running') THEN
    d_in := NEW.input_tokens;
    d_cached := NEW.cached_input_tokens;
    d_write := NEW.cache_write_input_tokens;
    d_out := NEW.output_tokens;
  ELSIF OLD.status = NEW.status THEN
    d_in := GREATEST(NEW.input_tokens - OLD.input_tokens, 0);
    d_cached := GREATEST(NEW.cached_input_tokens - OLD.cached_input_tokens, 0);
    d_write := CASE WHEN NEW.cache_write_input_tokens IS NOT NULL AND OLD.cache_write_input_tokens IS NOT NULL
      THEN GREATEST(NEW.cache_write_input_tokens - OLD.cache_write_input_tokens, 0) END;
    d_out := GREATEST(NEW.output_tokens - OLD.output_tokens, 0);
  ELSE
    RETURN NEW;
  END IF;
  IF d_in + d_cached + d_out <= 0 AND COALESCE(d_write, 0) <= 0 THEN
    RETURN NEW;
  END IF;
  UPDATE agent_sessions s
     SET usage_baseline = (CASE WHEN jsonb_typeof(s.usage_baseline) = 'object' THEN s.usage_baseline ELSE '{}'::jsonb END)
       || jsonb_build_object(
            'input_tokens', COALESCE(floor((s.usage_baseline->>'input_tokens')::numeric)::bigint, 0) + d_in,
            'cached_input_tokens', COALESCE(floor((s.usage_baseline->>'cached_input_tokens')::numeric)::bigint, 0) + d_cached,
            'cache_usage_measured', CASE WHEN d_in = 0 AND d_cached = 0
              THEN COALESCE((s.usage_baseline->>'cache_usage_measured')::boolean, false)
              ELSE NEW.cache_usage_measured AND (
                COALESCE((s.usage_baseline->>'cache_usage_measured')::boolean, false)
                OR (COALESCE(floor((s.usage_baseline->>'input_tokens')::numeric)::bigint, 0) = 0
                    AND COALESCE(floor((s.usage_baseline->>'cached_input_tokens')::numeric)::bigint, 0) = 0)) END,
            'output_tokens', COALESCE(floor((s.usage_baseline->>'output_tokens')::numeric)::bigint, 0) + d_out)
       || CASE WHEN d_write IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
            'cache_write_input_tokens', COALESCE(floor((s.usage_baseline->>'cache_write_input_tokens')::numeric)::bigint, 0) + d_write) END
   WHERE s.id = NEW.session_id
     AND s.backend = 'codex'
     AND s.cli_session_id IS NOT NULL
     AND jsonb_typeof(COALESCE(s.usage_baseline->'input_tokens', '0')) = 'number'
     AND jsonb_typeof(COALESCE(s.usage_baseline->'cached_input_tokens', '0')) = 'number'
     AND jsonb_typeof(COALESCE(s.usage_baseline->'cache_usage_measured', 'false')) = 'boolean'
     AND jsonb_typeof(COALESCE(s.usage_baseline->'cache_write_input_tokens', '0')) = 'number'
     AND jsonb_typeof(COALESCE(s.usage_baseline->'output_tokens', '0')) = 'number';
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER world_fold_unfinished_usage ON session_runs;
CREATE TRIGGER world_fold_unfinished_usage
  AFTER UPDATE OF status, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens ON session_runs
  FOR EACH ROW EXECUTE FUNCTION world_fold_unfinished_usage();
