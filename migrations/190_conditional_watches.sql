ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS condition JSONB;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS notify_mode TEXT NOT NULL DEFAULT 'every_match';
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS cooldown_minutes INTEGER;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_signal_state TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_signal_at TIMESTAMPTZ;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_signal_summary TEXT;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_output_hash TEXT;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS events_received INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS wakes_triggered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_event_at TIMESTAMPTZ;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_wake_at TIMESTAMPTZ;

ALTER TABLE agent_subscriptions DROP CONSTRAINT IF EXISTS agent_subscriptions_notify_mode_check;
ALTER TABLE agent_subscriptions ADD CONSTRAINT agent_subscriptions_notify_mode_check
  CHECK (notify_mode IN ('on_transition', 'every_match'));
ALTER TABLE agent_subscriptions DROP CONSTRAINT IF EXISTS agent_subscriptions_cooldown_minutes_check;
ALTER TABLE agent_subscriptions ADD CONSTRAINT agent_subscriptions_cooldown_minutes_check
  CHECK (cooldown_minutes IS NULL OR (cooldown_minutes >= 1 AND cooldown_minutes <= 10080));
ALTER TABLE agent_subscriptions DROP CONSTRAINT IF EXISTS agent_subscriptions_last_signal_state_check;
ALTER TABLE agent_subscriptions ADD CONSTRAINT agent_subscriptions_last_signal_state_check
  CHECK (last_signal_state IN ('ok', 'triggered', 'error'));
ALTER TABLE agent_subscriptions DROP CONSTRAINT IF EXISTS agent_subscriptions_condition_scoped;
ALTER TABLE agent_subscriptions ADD CONSTRAINT agent_subscriptions_condition_scoped
  CHECK (condition IS NULL OR (jsonb_typeof(condition) = 'object' AND match <> '{}'::jsonb AND task_id IS NULL));

ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS condition JSONB;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS notify_mode TEXT NOT NULL DEFAULT 'every_match';
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS cooldown_minutes INTEGER;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS last_signal_state TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS last_signal_at TIMESTAMPTZ;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS last_signal_summary TEXT;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS last_output_hash TEXT;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS events_received INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS wakes_triggered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS last_event_at TIMESTAMPTZ;
ALTER TABLE agent_feeds ADD COLUMN IF NOT EXISTS last_wake_at TIMESTAMPTZ;

ALTER TABLE agent_feeds DROP CONSTRAINT IF EXISTS agent_feeds_notify_mode_check;
ALTER TABLE agent_feeds ADD CONSTRAINT agent_feeds_notify_mode_check
  CHECK (notify_mode IN ('on_transition', 'every_match'));
ALTER TABLE agent_feeds DROP CONSTRAINT IF EXISTS agent_feeds_cooldown_minutes_check;
ALTER TABLE agent_feeds ADD CONSTRAINT agent_feeds_cooldown_minutes_check
  CHECK (cooldown_minutes IS NULL OR (cooldown_minutes >= 1 AND cooldown_minutes <= 10080));
ALTER TABLE agent_feeds DROP CONSTRAINT IF EXISTS agent_feeds_last_signal_state_check;
ALTER TABLE agent_feeds ADD CONSTRAINT agent_feeds_last_signal_state_check
  CHECK (last_signal_state IN ('ok', 'triggered', 'error'));
ALTER TABLE agent_feeds DROP CONSTRAINT IF EXISTS agent_feeds_condition_object;
ALTER TABLE agent_feeds ADD CONSTRAINT agent_feeds_condition_object
  CHECK (condition IS NULL OR jsonb_typeof(condition) = 'object');

CREATE TABLE IF NOT EXISTS agent_watch_gate (
  id BIGSERIAL PRIMARY KEY,
  subscription_id UUID NOT NULL REFERENCES agent_subscriptions(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  event_seq BIGINT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION world_route_subscriptions() RETURNS trigger AS $$
DECLARE
  subject_name TEXT;
  subject_owner UUID;
  subject_visibility TEXT;
  event_owner UUID;
  event_channel UUID;
  channel_public BOOLEAN := TRUE;
  digest TEXT;
  is_error BOOLEAN := FALSE;
  inbox_payload JSONB;
  handled_agent UUID;
  rec RECORD;
BEGIN
  IF COALESCE(NEW.payload->>'quiet', '') = 'true' OR NEW.payload->>'run_kind' = 'turn' OR NEW.org_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM agent_subscriptions s
    WHERE s.task_id IS NULL
      AND (s.event_type = NEW.type
           OR (right(s.event_type, 1) = '.' AND starts_with(NEW.type, s.event_type)
               AND NEW.type NOT IN ('agent.progress', 'run.activity')))
      AND (NEW.type <> 'slack.watched' OR s.match <> '{}'::jsonb)
  ) THEN
    RETURN NEW;
  END IF;
  IF NEW.agent_id IS NOT NULL THEN
    SELECT name, owner_user_id, visibility INTO subject_name, subject_owner, subject_visibility FROM agent_profiles WHERE id = NEW.agent_id;
  END IF;
  IF starts_with(NEW.type, 'slack.') OR starts_with(NEW.type, 'github.') THEN
    event_owner := world_safe_uuid(NEW.payload->>'owner_user_id');
    IF event_owner IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.payload ? 'owner_user_id' THEN
    event_owner := world_safe_uuid(NEW.payload->>'owner_user_id');
  END IF;
  IF starts_with(NEW.type, 'channel.') AND NEW.payload ? 'channel_id' THEN
    event_channel := world_safe_uuid(NEW.payload->>'channel_id');
    SELECT kind = 'channel' INTO channel_public FROM channels WHERE id = event_channel;
    channel_public := COALESCE(channel_public, FALSE);
  END IF;
  digest := world_watch_digest(NEW.type, NEW.payload);
  is_error := world_watch_is_error(NEW.type, NEW.payload);
  FOR rec IN
    SELECT
           s.id AS sub_id,
           s.agent_id,
           s.match,
           s.change_only,
           s.last_digest,
           s.condition IS NOT NULL AS gated
    FROM agent_subscriptions s
    JOIN agent_profiles p ON p.id = s.agent_id
    WHERE s.task_id IS NULL
      AND (s.event_type = NEW.type
           OR (right(s.event_type, 1) = '.' AND starts_with(NEW.type, s.event_type)
               AND NEW.type NOT IN ('agent.progress', 'run.activity')))
      AND (NEW.type <> 'slack.watched' OR s.match <> '{}'::jsonb)
      AND s.match <@ NEW.payload
      AND (s.expires_at IS NULL OR s.expires_at > NOW())
      AND p.org_id = NEW.org_id
      AND s.agent_id IS DISTINCT FROM NEW.agent_id
      AND (
        (NEW.quest_scope IS NULL AND (NEW.agent_id IS NULL OR subject_owner IS NULL OR p.owner_user_id IS NULL OR p.owner_user_id = subject_owner))
        OR (NEW.quest_scope IS NOT NULL
          AND world_quest_event_detail_allows_in(NEW.quest_scope, p.owner_user_id, NEW.org_id)
          AND (NEW.agent_id IS NULL
            OR (subject_visibility = 'public' AND (subject_owner IS NULL OR p.owner_user_id IS NULL OR p.owner_user_id = subject_owner))
            OR (subject_visibility = 'private' AND subject_owner IS NOT NULL AND p.owner_user_id = subject_owner)))
      )
      AND (
        NEW.type <> 'task.deleted'
        OR NEW.quest_scope IS NOT NULL
        OR NEW.task_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM agent_tasks legacy_quest WHERE legacy_quest.id = NEW.task_id)
        OR EXISTS (
          SELECT 1
          FROM agent_tasks legacy_quest
          WHERE legacy_quest.id = NEW.task_id
            AND legacy_quest.org_id = NEW.org_id
            AND world_quest_event_scope_allows_in(
              jsonb_build_object(
                'delivery',
                world_quest_card_scope(
                  legacy_quest.org_id,
                  legacy_quest.assigned_agent_id,
                  legacy_quest.user_id,
                  legacy_quest.assignee_user_id,
                  legacy_quest.source
                )
              ),
              p.owner_user_id,
              NEW.org_id
            )
        )
      )
      AND (event_owner IS NULL OR p.owner_user_id = event_owner)
      AND (event_channel IS NULL OR channel_public OR EXISTS (
        SELECT 1 FROM channel_members m
        WHERE m.channel_id = event_channel AND m.member_kind = 'agent' AND m.member_id = s.agent_id))
    ORDER BY s.agent_id, (s.condition IS NULL) DESC, s.change_only ASC, (s.match = '{}'::jsonb) DESC
  LOOP
    IF rec.agent_id IS NOT DISTINCT FROM handled_agent THEN
      CONTINUE;
    END IF;
    IF NOT rec.gated THEN
      handled_agent := rec.agent_id;
    END IF;
    IF rec.change_only THEN
      IF NOT is_error AND rec.last_digest IS NOT NULL AND rec.last_digest = digest THEN
        UPDATE agent_subscriptions
        SET suppressed_count = suppressed_count + 1,
            last_suppressed_at = NOW(),
            events_received = events_received + 1,
            last_event_at = NOW()
        WHERE id = rec.sub_id;
        CONTINUE;
      END IF;
      UPDATE agent_subscriptions
      SET last_digest = digest
      WHERE id = rec.sub_id;
    END IF;
    inbox_payload := NEW.payload || jsonb_build_object(
        'subject_agent_id', NEW.agent_id,
        'subject_agent', subject_name,
        'subscribed', true)
      || CASE WHEN rec.match <> '{}'::jsonb THEN jsonb_build_object('watch', rec.match) ELSE '{}'::jsonb END;
    IF rec.gated THEN
      INSERT INTO agent_watch_gate (subscription_id, agent_id, kind, event_seq, payload)
      VALUES (rec.sub_id, rec.agent_id, NEW.type, NEW.seq, inbox_payload);
      CONTINUE;
    END IF;
    IF rec.match <> '{}'::jsonb THEN
      UPDATE agent_subscriptions
      SET events_received = events_received + 1,
          wakes_triggered = wakes_triggered + 1,
          last_event_at = NOW(),
          last_wake_at = NOW()
      WHERE id = rec.sub_id;
    END IF;
    INSERT INTO agent_inbox (agent_id, kind, event_seq, payload)
    VALUES (rec.agent_id, NEW.type, NEW.seq, inbox_payload);
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
