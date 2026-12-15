CREATE TABLE IF NOT EXISTS conversation_reads (
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope_kind    TEXT NOT NULL CHECK (scope_kind IN ('agent', 'channel')),
    scope_id      UUID NOT NULL,
    last_read_seq BIGINT NOT NULL DEFAULT 0,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, scope_kind, scope_id)
);

INSERT INTO conversation_reads (user_id, scope_kind, scope_id, last_read_seq, updated_at)
SELECT cr.user_id,
       'channel',
       cr.channel_id,
       COALESCE(
           (SELECT MAX(e.seq)
              FROM world_events e
             WHERE e.type = 'channel.message'
               AND e.payload->>'channel_id' = cr.channel_id::text
               AND CASE WHEN e.payload->>'message_id' ~ '^[0-9]{1,18}$'
                        THEN (e.payload->>'message_id')::bigint <= cr.last_read_id
                        ELSE FALSE END),
           CASE WHEN cr.last_read_id > 0 THEN COALESCE((SELECT MAX(seq) FROM world_events), 0) ELSE 0 END
       ),
       NOW()
  FROM channel_reads cr
ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE
  SET last_read_seq = GREATEST(conversation_reads.last_read_seq, EXCLUDED.last_read_seq),
      updated_at = NOW();

INSERT INTO conversation_reads (user_id, scope_kind, scope_id, last_read_seq, updated_at)
SELECT pairs.user_id,
       'agent',
       pairs.agent_id,
       COALESCE(
           (SELECT MAX(n.event_seq)
              FROM world_notifications n
             WHERE n.user_id = pairs.user_id
               AND n.agent_id = pairs.agent_id
               AND n.cleared_at IS NOT NULL),
           (SELECT GREATEST(MIN(n.event_seq) - 1, 0)
              FROM world_notifications n
             WHERE n.user_id = pairs.user_id
               AND n.agent_id = pairs.agent_id
               AND n.cleared_at IS NULL),
           COALESCE((SELECT MAX(seq) FROM world_events), 0)
       ),
       NOW()
  FROM (
      SELECT a.owner_user_id AS user_id, a.id AS agent_id
        FROM agent_profiles a
        JOIN users u ON u.id = a.owner_user_id
       WHERE a.owner_user_id IS NOT NULL
      UNION
      SELECT n.user_id, n.agent_id
        FROM world_notifications n
       WHERE n.agent_id IS NOT NULL
  ) pairs
ON CONFLICT (user_id, scope_kind, scope_id) DO UPDATE
  SET last_read_seq = GREATEST(conversation_reads.last_read_seq, EXCLUDED.last_read_seq),
      updated_at = NOW();

ALTER TABLE world_notifications
    ADD COLUMN IF NOT EXISTS message_id UUID;

UPDATE world_notifications n
   SET message_id = COALESCE(
           CASE WHEN n.kind = 'ask' THEN world_safe_uuid(n.ref) ELSE NULL END,
           (SELECT world_safe_uuid(e.payload->>'message_id')
              FROM world_events e
             WHERE e.seq = n.event_seq)
       )
 WHERE n.message_id IS NULL
   AND n.kind IN ('ask', 'message');

UPDATE world_notifications n
   SET cleared_at = NOW()
  FROM (
      SELECT id,
             ROW_NUMBER() OVER (
                 PARTITION BY user_id, message_id
                 ORDER BY (kind = 'ask') DESC, id DESC
             ) AS rn
        FROM world_notifications
       WHERE message_id IS NOT NULL
         AND cleared_at IS NULL
  ) ranked
 WHERE n.id = ranked.id
   AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_world_notifications_user_msg_open
    ON world_notifications (user_id, message_id)
    WHERE message_id IS NOT NULL AND cleared_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_world_notifications_user_agent_open
    ON world_notifications (user_id, agent_id)
    WHERE cleared_at IS NULL;

CREATE OR REPLACE FUNCTION world_bell_add(person UUID, ev world_events, item_kind TEXT, item_ref TEXT, item_message_id UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    IF person IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE id = person) THEN
        RETURN;
    END IF;
    IF item_message_id IS NOT NULL THEN
        IF item_kind = 'ask' THEN
            UPDATE world_notifications
               SET kind = 'ask',
                   ref = COALESCE(item_ref, ref),
                   event_seq = ev.seq
             WHERE user_id = person
               AND message_id = item_message_id
               AND cleared_at IS NULL;
            IF FOUND THEN
                RETURN;
            END IF;
        ELSIF EXISTS (
            SELECT 1 FROM world_notifications
             WHERE user_id = person
               AND message_id = item_message_id
               AND cleared_at IS NULL
        ) THEN
            RETURN;
        END IF;
    END IF;
    INSERT INTO world_notifications (user_id, org_id, event_seq, agent_id, kind, ref, message_id)
    VALUES (person, ev.org_id, ev.seq, ev.agent_id, item_kind, item_ref, item_message_id)
    ON CONFLICT DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION world_bell_add(person UUID, ev world_events, item_kind TEXT, item_ref TEXT) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM world_bell_add(person, ev, item_kind, item_ref, NULL);
END;
$$;

CREATE OR REPLACE FUNCTION world_bell_route() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    p JSONB := NEW.payload;
    mentioned TEXT;
    msg_id UUID;
BEGIN
    IF COALESCE(p->>'quiet', '') = 'true' THEN
        RETURN NULL;
    END IF;
    IF NEW.type = 'attention.requested' AND NOT p ? 'thread_user_id' AND NEW.agent_id IS NOT NULL THEN
        msg_id := world_safe_uuid(p->>'message_id');
        PERFORM world_bell_add(world_bell_owner(NEW.agent_id), NEW, 'ask', p->>'message_id', msg_id);
    ELSIF NEW.type = 'message.created' AND NEW.agent_id IS NOT NULL
          AND p->>'author_kind' = 'agent' AND COALESCE(p->>'author_agent_id', '') = ''
          AND COALESCE(p->>'ask', '') <> 'true' THEN
        msg_id := world_safe_uuid(p->>'message_id');
        PERFORM world_bell_add(
            COALESCE(NULLIF(p->>'thread_user_id', '')::uuid, world_bell_owner(NEW.agent_id)),
            NEW, 'message', NEW.agent_id::text, msg_id);
    ELSIF NEW.type = 'channel.message' AND jsonb_typeof(p->'mentions_users') = 'array' THEN
        FOR mentioned IN SELECT jsonb_array_elements_text(p->'mentions_users') LOOP
            IF mentioned IS DISTINCT FROM NEW.actor_user_id::text THEN
                PERFORM world_bell_add(mentioned::uuid, NEW, 'mention', p->>'channel_id', NULL);
            END IF;
        END LOOP;
    ELSIF NEW.type = 'report.shared' THEN
        PERFORM world_bell_add(NULLIF(p->>'user_id', '')::uuid, NEW, 'share', p->>'report_id', NULL);
    ELSIF NEW.type = 'todo.nudge' THEN
        PERFORM world_bell_add(NULLIF(p->>'owner_user_id', '')::uuid, NEW, 'reminder', p->>'todo_id', NULL);
    ELSIF NEW.type = 'timer.done' AND NOT (NEW.agent_id IS NOT NULL AND COALESCE(p->>'then', '') <> '') THEN
        PERFORM world_bell_add(NULLIF(p->>'owner_user_id', '')::uuid, NEW, 'reminder', NULL, NULL);
    ELSIF NEW.type = 'task.finished' AND NEW.agent_id IS NOT NULL AND COALESCE(p->>'error', '') <> '' THEN
        PERFORM world_bell_add(world_bell_owner(NEW.agent_id), NEW, 'quest', NEW.task_id::text, NULL);
    ELSIF NEW.type = 'task.assigned' AND COALESCE(p->>'assignee_user_id', '') <> '' THEN
        IF COALESCE(p->>'by_kind', '') = 'agent'
           OR (p->>'assignee_user_id') IS DISTINCT FROM NEW.actor_user_id::text THEN
            PERFORM world_bell_add((p->>'assignee_user_id')::uuid, NEW, 'quest', COALESCE(NEW.task_id::text, p->>'task_id'), NULL);
        END IF;
    ELSIF NEW.type = 'task.updated' AND COALESCE(p->>'assignee_user_id', '') <> ''
          AND (p->>'assignee_user_id') IS DISTINCT FROM COALESCE(p->>'from_user_id', '') THEN
        IF COALESCE(p->>'by_kind', '') = 'agent'
           OR (p->>'assignee_user_id') IS DISTINCT FROM NEW.actor_user_id::text THEN
            PERFORM world_bell_add((p->>'assignee_user_id')::uuid, NEW, 'quest', COALESCE(NEW.task_id::text, p->>'task_id'), NULL);
        END IF;
    ELSIF NEW.type = 'action.ran' AND NEW.agent_id IS NOT NULL THEN
        PERFORM world_bell_add(world_bell_owner(NEW.agent_id), NEW, 'quest', NEW.task_id::text, NULL);
    ELSIF NEW.type IN ('action.skipped', 'action.failed') AND NEW.agent_id IS NOT NULL THEN
        PERFORM world_bell_add(world_bell_owner(NEW.agent_id), NEW, 'alert', NEW.task_id::text, NULL);
    ELSIF NEW.type = 'org.budget' AND COALESCE(p->>'paused', '') = 'true' THEN
        PERFORM world_bell_add(m.user_id, NEW, 'alert', NULL, NULL)
           FROM org_members m WHERE m.org_id = NEW.org_id AND m.role IN ('owner', 'admin');
    ELSIF NEW.type = 'runner.disk_low' THEN
        PERFORM world_bell_add(NULLIF(p->>'owner_user_id', '')::uuid, NEW, 'alert', p->>'runner_id', NULL);
    ELSIF NEW.agent_id IS NOT NULL AND (
            (NEW.type = 'agent.budget' AND COALESCE(p->>'paused', '') = 'true')
         OR (NEW.type = 'agent.status' AND p->>'status' = 'error')) THEN
        PERFORM world_bell_add(world_bell_owner(NEW.agent_id), NEW, 'alert', NULL, NULL);
    END IF;
    RETURN NULL;
EXCEPTION WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

ALTER TABLE agent_messages DROP CONSTRAINT IF EXISTS agent_messages_input_resolution_check;
ALTER TABLE agent_messages ADD CONSTRAINT agent_messages_input_resolution_check
    CHECK (input_resolution IS NULL OR input_resolution IN ('answered', 'quoted_reply', 'replied', 'dismissed', 'agent_resolved', 'auto_resolved'));

CREATE OR REPLACE FUNCTION world_message_auto_input() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    m JSONB := COALESCE(NEW.meta, '{}'::jsonb);
    auto_flag BOOLEAN := FALSE;
BEGIN
    IF NEW.session_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM agent_sessions s WHERE s.id = NEW.session_id AND s.role = 'quick'
    ) THEN
        RETURN NEW;
    END IF;
    IF NEW.author_kind = 'agent' AND NEW.reply_to IS NULL AND NOT (m ? 'room_only') THEN
        IF COALESCE(m->>'kind', '') = 'ask'
           OR NEW.kind = 'needs_you'
           OR (jsonb_typeof(m->'drafts') = 'array' AND jsonb_array_length(m->'drafts') > 0) THEN
            auto_flag := TRUE;
        END IF;
    END IF;
    IF auto_flag AND NOT NEW.needs_input THEN
        IF NEW.run_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM agent_messages existing
             WHERE existing.agent_id = NEW.agent_id
               AND existing.run_id = NEW.run_id
               AND existing.needs_input
               AND existing.input_resolved_at IS NULL
        ) THEN
            NEW.needs_input := TRUE;
        END IF;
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

CREATE OR REPLACE FUNCTION world_bell_answered() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    target_id UUID;
    target_run_id UUID;
BEGIN
    IF NEW.meta ? 'answers' THEN
        target_id := world_safe_uuid(NEW.meta->>'answers');
        UPDATE world_notifications SET cleared_at = NOW()
        WHERE agent_id = NEW.agent_id AND cleared_at IS NULL AND kind = 'ask'
          AND (ref = NEW.meta->>'answers' OR (target_id IS NOT NULL AND message_id = target_id));
        IF target_id IS NOT NULL THEN
            SELECT run_id INTO target_run_id
              FROM agent_messages
             WHERE id = target_id AND agent_id = NEW.agent_id;
            UPDATE agent_messages
               SET input_resolved_at = COALESCE(input_resolved_at, NOW()),
                   input_resolution = COALESCE(input_resolution, 'answered')
             WHERE agent_id = NEW.agent_id
               AND needs_input
               AND input_resolved_at IS NULL
               AND (id = target_id OR (target_run_id IS NOT NULL AND run_id = target_run_id));
            IF target_run_id IS NOT NULL THEN
                UPDATE world_notifications n
                   SET cleared_at = NOW()
                  FROM agent_messages sib
                 WHERE sib.agent_id = NEW.agent_id
                   AND sib.run_id = target_run_id
                   AND n.agent_id = NEW.agent_id
                   AND n.kind = 'ask'
                   AND n.cleared_at IS NULL
                   AND (n.message_id = sib.id OR n.ref = sib.id::text);
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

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

UPDATE agent_messages m
   SET input_resolved_at = NOW(),
       input_resolution = 'auto_resolved'
  FROM agent_sessions s
 WHERE s.id = m.session_id
   AND s.role = 'quick'
   AND m.needs_input
   AND m.input_resolved_at IS NULL;

UPDATE agent_messages m
   SET input_resolved_at = NOW(),
       input_resolution = 'answered'
 WHERE m.run_id IS NOT NULL
   AND m.needs_input
   AND m.input_resolved_at IS NULL
   AND EXISTS (
       SELECT 1 FROM agent_messages resolved
        WHERE resolved.agent_id = m.agent_id
          AND resolved.run_id = m.run_id
          AND resolved.needs_input
          AND resolved.input_resolved_at IS NOT NULL
   );

UPDATE agent_messages m
   SET input_resolved_at = NOW(),
       input_resolution = 'auto_resolved'
  FROM (
      SELECT id,
             ROW_NUMBER() OVER (
                 PARTITION BY agent_id, run_id
                 ORDER BY
                     CASE
                         WHEN COALESCE(meta->>'kind', '') = 'ask'
                           OR kind = 'needs_you'
                           OR (jsonb_typeof(meta->'drafts') = 'array' AND jsonb_array_length(meta->'drafts') > 0)
                           OR meta ? 'clarify_request'
                           OR meta ? 'clarification'
                         THEN 3
                         WHEN COALESCE(meta->>'kind', '') = 'ui' THEN 2
                         ELSE 1
                     END DESC,
                     created_at DESC,
                     id DESC
             ) AS rn
        FROM agent_messages
       WHERE run_id IS NOT NULL
         AND needs_input
         AND input_resolved_at IS NULL
  ) ranked
 WHERE m.id = ranked.id
   AND ranked.rn > 1;

UPDATE agent_messages m
   SET input_resolved_at = NOW(),
       input_resolution = 'auto_resolved'
 WHERE m.needs_input
   AND m.input_resolved_at IS NULL
   AND EXISTS (
       SELECT 1
         FROM agent_tasks t
        WHERE t.status IN ('done', 'cancelled')
          AND t.id IN (
              world_safe_uuid(m.meta->>'task_id'),
              world_safe_uuid(m.meta->'clarification'->>'task_id'),
              world_safe_uuid(m.meta->'clarify_request'->>'task_id'),
              world_safe_uuid(m.meta->'plan'->>'task_id'),
              (SELECT s.task_id FROM agent_sessions s WHERE s.id = m.session_id)
          )
   );

UPDATE world_notifications n
   SET cleared_at = NOW()
  FROM agent_messages m
 WHERE n.cleared_at IS NULL
   AND n.kind = 'ask'
   AND m.needs_input
   AND m.input_resolved_at IS NOT NULL
   AND (n.message_id = m.id OR n.ref = m.id::text);
