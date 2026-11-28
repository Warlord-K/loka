CREATE OR REPLACE FUNCTION world_notify_inbox() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'pending' AND (NEW.retry_at IS NULL OR NEW.retry_at < 'infinity'::timestamptz) THEN
    IF TG_OP = 'INSERT'
      OR OLD.status IS DISTINCT FROM 'pending'
      OR (NEW.retry_at IS DISTINCT FROM OLD.retry_at AND (NEW.retry_at IS NULL OR NEW.retry_at <= clock_timestamp()))
    THEN
      PERFORM pg_notify('agent_inbox', NEW.agent_id::text);
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agent_inbox_notify ON agent_inbox;
CREATE TRIGGER agent_inbox_notify AFTER INSERT OR UPDATE OF status, retry_at ON agent_inbox
  FOR EACH ROW EXECUTE FUNCTION world_notify_inbox();
