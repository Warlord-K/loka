CREATE OR REPLACE FUNCTION world_reopen_quest_milestones() RETURNS trigger AS $$
BEGIN
  UPDATE task_milestones
     SET status = 'pending', detail = NULL, next_check_at = NULL, done_at = NULL, updated_at = NOW()
   WHERE task_id = NEW.id AND status = 'skipped' AND detail = 'Quest closed';
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS world_reopen_quest_milestones ON agent_tasks;
CREATE TRIGGER world_reopen_quest_milestones AFTER UPDATE OF status ON agent_tasks
FOR EACH ROW
WHEN (OLD.status IN ('done', 'cancelled') AND NEW.status NOT IN ('done', 'cancelled'))
EXECUTE FUNCTION world_reopen_quest_milestones();

UPDATE task_milestones m
   SET status = 'pending', detail = NULL, next_check_at = NULL, done_at = NULL, updated_at = NOW()
  FROM agent_tasks t
 WHERE t.id = m.task_id AND t.status NOT IN ('done', 'cancelled')
   AND m.status = 'skipped' AND m.detail = 'Quest closed';
