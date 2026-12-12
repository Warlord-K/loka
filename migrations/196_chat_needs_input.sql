ALTER TABLE agent_messages
    ADD COLUMN IF NOT EXISTS needs_input BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS input_label TEXT,
    ADD COLUMN IF NOT EXISTS input_tag TEXT,
    ADD COLUMN IF NOT EXISTS input_resolved_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS input_resolution TEXT;

ALTER TABLE agent_messages DROP CONSTRAINT IF EXISTS agent_messages_input_resolution_check;
ALTER TABLE agent_messages ADD CONSTRAINT agent_messages_input_resolution_check
    CHECK (input_resolution IS NULL OR input_resolution IN ('answered', 'quoted_reply', 'replied', 'dismissed', 'agent_resolved'));

ALTER TABLE session_runs
    ADD COLUMN IF NOT EXISTS pending_input_label TEXT,
    ADD COLUMN IF NOT EXISTS pending_input_tag TEXT;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS input_tags_seeded BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS world_input_tags (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    org_id UUID REFERENCES orgs(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    label TEXT NOT NULL,
    tone TEXT NOT NULL DEFAULT 'amber' CHECK (tone IN ('ink', 'amber', 'blue', 'green', 'rose')),
    position INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (owner_user_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_world_input_tags_owner
    ON world_input_tags (owner_user_id, position, created_at);

CREATE INDEX IF NOT EXISTS idx_agent_messages_open_input
    ON agent_messages (agent_id, created_at)
    WHERE needs_input AND input_resolved_at IS NULL;

CREATE OR REPLACE FUNCTION world_derive_input_label(body TEXT, meta JSONB) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    m JSONB := COALESCE(meta, '{}'::jsonb);
    draft_count INT;
    site TEXT;
    line TEXT;
BEGIN
    IF jsonb_typeof(m->'drafts') = 'array' THEN
        draft_count := jsonb_array_length(m->'drafts');
        IF draft_count = 1 THEN
            RETURN 'Approve draft';
        ELSIF draft_count > 1 THEN
            RETURN 'Approve ' || draft_count::text || ' drafts';
        END IF;
    END IF;
    IF m ? 'browser_help' THEN
        site := NULLIF(btrim(COALESCE(m->'browser_help'->>'site', '')), '');
        IF site IS NOT NULL THEN
            RETURN left('Browser help: ' || site, 64);
        END IF;
        RETURN 'Browser help needed';
    END IF;
    IF m ? 'host_access' THEN
        RETURN 'Approve host command';
    END IF;
    IF m ? 'app_control' THEN
        RETURN 'Approve app control';
    END IF;
    line := NULLIF(btrim(split_part(regexp_replace(COALESCE(body, ''), E'[\\r\\n]+', E'\n', 'g'), E'\n', 1)), '');
    IF line IS NOT NULL THEN
        line := regexp_replace(line, E'^#+\\s*', '');
        line := regexp_replace(line, E'[\\u2014\\u2013]', '-', 'g');
        line := regexp_replace(line, E'\\s+', ' ', 'g');
        IF length(line) > 56 THEN
            RETURN btrim(left(line, 53)) || '...';
        END IF;
        RETURN line;
    END IF;
    RETURN 'Needs your input';
END;
$$;

CREATE OR REPLACE FUNCTION world_derive_input_tag(meta JSONB, msg_kind TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    m JSONB := COALESCE(meta, '{}'::jsonb);
BEGIN
    IF jsonb_typeof(m->'drafts') = 'array' AND jsonb_array_length(m->'drafts') > 0 THEN
        RETURN 'draft';
    END IF;
    IF (m ? 'browser_help') OR (m ? 'host_access') OR (m ? 'app_control') THEN
        RETURN 'action';
    END IF;
    IF COALESCE(m->>'kind', '') = 'ask' OR COALESCE(msg_kind, '') = 'needs_you' THEN
        RETURN 'decision';
    END IF;
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION world_message_auto_input() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    m JSONB := COALESCE(NEW.meta, '{}'::jsonb);
    auto_flag BOOLEAN := FALSE;
BEGIN
    IF NEW.author_kind = 'agent' AND NEW.reply_to IS NULL AND NOT (m ? 'room_only') THEN
        IF COALESCE(m->>'kind', '') = 'ask'
           OR NEW.kind = 'needs_you'
           OR (jsonb_typeof(m->'drafts') = 'array' AND jsonb_array_length(m->'drafts') > 0) THEN
            auto_flag := TRUE;
        END IF;
    END IF;
    IF auto_flag AND NOT NEW.needs_input THEN
        NEW.needs_input := TRUE;
    END IF;
    IF NEW.needs_input THEN
        IF NEW.input_label IS NULL OR btrim(NEW.input_label) = '' THEN
            NEW.input_label := world_derive_input_label(NEW.body, NEW.meta);
        END IF;
        IF NEW.input_tag IS NULL OR btrim(NEW.input_tag) = '' THEN
            NEW.input_tag := world_derive_input_tag(NEW.meta, NEW.kind);
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS world_message_auto_input_on_insert ON agent_messages;
CREATE TRIGGER world_message_auto_input_on_insert
    BEFORE INSERT ON agent_messages
    FOR EACH ROW EXECUTE FUNCTION world_message_auto_input();

CREATE OR REPLACE FUNCTION world_bell_answered() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    target_id UUID;
BEGIN
    IF NEW.meta ? 'answers' THEN
        UPDATE world_notifications SET cleared_at = NOW()
        WHERE agent_id = NEW.agent_id AND cleared_at IS NULL AND kind = 'ask'
          AND ref = NEW.meta->>'answers';
        target_id := world_safe_uuid(NEW.meta->>'answers');
        IF target_id IS NOT NULL THEN
            UPDATE agent_messages
               SET input_resolved_at = COALESCE(input_resolved_at, NOW()),
                   input_resolution = COALESCE(input_resolution, 'answered')
             WHERE id = target_id
               AND agent_id = NEW.agent_id
               AND needs_input
               AND input_resolved_at IS NULL;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

UPDATE agent_messages
   SET needs_input = TRUE,
       input_label = COALESCE(NULLIF(btrim(input_label), ''), world_derive_input_label(body, meta)),
       input_tag = COALESCE(NULLIF(btrim(input_tag), ''), world_derive_input_tag(meta, kind))
 WHERE author_kind = 'agent'
   AND reply_to IS NULL
   AND NOT (COALESCE(meta, '{}'::jsonb) ? 'room_only')
   AND NOT needs_input
   AND (
       COALESCE(meta->>'kind', '') = 'ask'
       OR kind = 'needs_you'
       OR (jsonb_typeof(meta->'drafts') = 'array' AND jsonb_array_length(meta->'drafts') > 0)
   );

UPDATE agent_messages m
   SET input_resolved_at = a.answered_at,
       input_resolution = 'answered'
  FROM (
      SELECT agent_id,
             world_safe_uuid(meta->>'answers') AS card_id,
             MIN(created_at) AS answered_at
        FROM agent_messages
       WHERE author_kind = 'user'
         AND meta ? 'answers'
       GROUP BY agent_id, world_safe_uuid(meta->>'answers')
  ) a
 WHERE m.id = a.card_id
   AND m.agent_id = a.agent_id
   AND m.needs_input
   AND m.input_resolved_at IS NULL;
