ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS change_only BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_digest TEXT;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS suppressed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_subscriptions ADD COLUMN IF NOT EXISTS last_suppressed_at TIMESTAMPTZ;

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS max_wakes INTEGER;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS max_spend_usd DOUBLE PRECISION;
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_max_wakes_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_max_wakes_check
  CHECK (max_wakes IS NULL OR max_wakes > 0);
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_max_spend_usd_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_max_spend_usd_check
  CHECK (max_spend_usd IS NULL OR max_spend_usd > 0);

ALTER TABLE agent_sessions DROP CONSTRAINT IF EXISTS agent_sessions_role_check;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_role_check
  CHECK (role IN ('main', 'task', 'aside', 'review', 'designer', 'direct', 'quick', 'action', 'script'));

ALTER TABLE session_runs DROP CONSTRAINT IF EXISTS session_runs_kind_check;
ALTER TABLE session_runs ADD CONSTRAINT session_runs_kind_check
  CHECK (kind IN ('turn', 'task', 'review', 'aside', 'followup', 'publish', 'direct', 'quick', 'action', 'script'));

ALTER TABLE schedules ADD COLUMN IF NOT EXISTS script JSONB;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS last_output_hash TEXT;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS consecutive_unchanged INTEGER NOT NULL DEFAULT 0;

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_kind_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_kind_check
  CHECK (kind IN ('routine', 'heartbeat', 'action', 'script'));

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_script_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_script_check
  CHECK ((kind = 'script') = (script IS NOT NULL) AND (kind <> 'script' OR (cron_expression IS NOT NULL OR run_at IS NOT NULL)));

ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_consecutive_unchanged_check;
ALTER TABLE schedules ADD CONSTRAINT schedules_consecutive_unchanged_check
  CHECK (consecutive_unchanged >= 0);

CREATE OR REPLACE FUNCTION world_watch_is_error(event_type TEXT, payload JSONB) RETURNS BOOLEAN AS $$
BEGIN
  IF right(event_type, 7) = '.failed' OR right(event_type, 6) = '.error'
     OR event_type IN ('task.failed', 'action.failed', 'run.failed', 'script.failed') THEN
    RETURN TRUE;
  END IF;
  IF payload IS NULL OR jsonb_typeof(payload) <> 'object' THEN
    RETURN FALSE;
  END IF;
  IF COALESCE(btrim(payload->>'error'), '') <> '' THEN
    RETURN TRUE;
  END IF;
  IF lower(COALESCE(payload->>'status', '')) IN ('failed', 'failure', 'error', 'timed_out', 'cancelled') THEN
    RETURN TRUE;
  END IF;
  IF lower(COALESCE(payload->>'conclusion', '')) IN ('failure', 'failed', 'error', 'timed_out', 'cancelled', 'startup_failure') THEN
    RETURN TRUE;
  END IF;
  IF lower(COALESCE(payload->>'state', '')) IN ('failed', 'failure', 'error') THEN
    RETURN TRUE;
  END IF;
  RETURN FALSE;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION world_watch_digest(event_type TEXT, payload JSONB) RETURNS TEXT AS $$
DECLARE
  cleaned JSONB;
BEGIN
  IF payload IS NULL THEN
    cleaned := '{}'::jsonb;
  ELSIF jsonb_typeof(payload) = 'object' THEN
    cleaned := payload - ARRAY[
      'timestamp', 'at', 'created_at', 'updated_at', 'checked_at', 'seen_at',
      'observed_at', 'received_at', 'sent_at', 'ts', 'event_ts', 'seq',
      'event_seq', 'notification_id', 'delivery_id', 'id', 'run_id',
      'message_id', 'subject_agent_id', 'subject_agent', 'subscribed',
      'watch', 'owner_user_id'
    ];
  ELSE
    cleaned := payload;
  END IF;
  RETURN encode(sha256(convert_to(event_type || ':' || cleaned::text, 'UTF8')), 'hex');
END;
$$ LANGUAGE plpgsql IMMUTABLE;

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
    SELECT DISTINCT ON (s.agent_id)
           s.id AS sub_id,
           s.agent_id,
           s.match,
           s.change_only,
           s.last_digest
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
    ORDER BY s.agent_id, s.change_only ASC, (s.match = '{}'::jsonb) DESC
  LOOP
    IF rec.change_only THEN
      IF NOT is_error AND rec.last_digest IS NOT NULL AND rec.last_digest = digest THEN
        UPDATE agent_subscriptions
        SET suppressed_count = suppressed_count + 1,
            last_suppressed_at = NOW()
        WHERE id = rec.sub_id;
        CONTINUE;
      END IF;
      UPDATE agent_subscriptions
      SET last_digest = digest
      WHERE id = rec.sub_id;
    END IF;
    INSERT INTO agent_inbox (agent_id, kind, event_seq, payload)
    VALUES (
      rec.agent_id,
      NEW.type,
      NEW.seq,
      NEW.payload || jsonb_build_object(
        'subject_agent_id', NEW.agent_id,
        'subject_agent', subject_name,
        'subscribed', true)
      || CASE WHEN rec.match <> '{}'::jsonb THEN jsonb_build_object('watch', rec.match) ELSE '{}'::jsonb END
    );
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
