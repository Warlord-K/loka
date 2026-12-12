#[allow(unused_imports)]
use super::*;

pub(super) const QUEUED_FORK_SQL: &str = "r.status = 'queued' AND r.kind = ANY($2)
     AND (r.fork_from = $1
          OR (r.kind = 'quick' AND r.fork_from IS NULL AND q.role = 'quick' AND q.parent_session_id = $1 AND q.cli_session_id IS NULL))";

pub async fn unfork_queued_runs(tx: &mut Transaction<'_, Postgres>, main: Uuid, kinds: &[&str], memories: &[(String, String)]) -> Result<()> {
    for (memory, fork_backend) in memories {
        sqlx::query(&format!(
            "WITH moved AS (
               UPDATE session_runs r SET fork_from = NULL, prompt = $3 || E'\\n\\n' || r.prompt
               FROM agent_sessions q
               WHERE q.id = r.session_id AND q.backend = $4 AND {QUEUED_FORK_SQL}
               RETURNING r.session_id
             )
             UPDATE agent_sessions SET usage_baseline = '{{}}'::jsonb
             WHERE id IN (SELECT session_id FROM moved) AND cli_session_id IS NULL"
        ))
        .bind(main)
        .bind(kinds)
        .bind(memory)
        .bind(fork_backend)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

impl WorldStore {
    pub async fn owner_asked_now(&self, agent_id: Uuid) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND status = 'processing' AND kind = ANY($2) AND {OWNER_SPOKE})
                   AND NOT EXISTS (SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND status = 'processing' AND {})",
                crate::outside::SQL_OUTSIDE_KINDS
            ),
        )
        .bind(agent_id)
        .bind(OWNER_SPEECH_KINDS)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn others_spoke_now(&self, agent_id: Uuid) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(&format!(
            "SELECT EXISTS (SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND status = 'processing'
                             AND kind = ANY($2) AND NOT ({OWNER_SPOKE}))"
        ))
        .bind(agent_id)
        .bind(OWNER_SPEECH_KINDS)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn outside_led_now(&self, agent_id: Uuid) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(&format!(
            "SELECT EXISTS (SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND status = 'processing' AND {})",
            crate::outside::SQL_OUTSIDE_KINDS
        ))
        .bind(agent_id)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn claim_agent_inbox(&self, worker: &str) -> Result<Option<Uuid>> {
        Ok(sqlx::query_scalar::<_, Uuid>(&format!(
            "UPDATE agent_profiles SET inbox_claimed_by = $1, inbox_claimed_at = NOW()
             WHERE id = (
               SELECT a.id FROM agent_profiles a
               WHERE a.paused_reason IS NULL
                 AND a.runner_id IS NULL
                 AND a.inbox_claimed_by IS NULL
                 AND EXISTS (SELECT 1 FROM agent_inbox i WHERE i.agent_id = a.id AND i.status = 'pending' AND (i.retry_at IS NULL OR i.retry_at <= NOW()))
                 AND {ready}
               ORDER BY {urgent} DESC, (SELECT MIN(i.id) FROM agent_inbox i WHERE i.agent_id = a.id AND i.status = 'pending')
               FOR UPDATE SKIP LOCKED
               LIMIT 1
             )
             RETURNING id",
            ready = inbox_ready_sql("a"),
            urgent = urgent_inbox_sql("a")
        ))
        .bind(worker)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn heartbeat_agent_claim(&self, agent_id: Uuid, worker: &str) -> Result<()> {
        sqlx::query(
            "UPDATE agent_profiles SET inbox_claimed_at = NOW() WHERE id = $1 AND inbox_claimed_by = $2",
        )
        .bind(agent_id)
        .bind(worker)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn owns_agent_inbox_claim(&self, agent_id: Uuid, worker: &str) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM agent_profiles WHERE id = $1 AND inbox_claimed_by = $2)",
        )
        .bind(agent_id)
        .bind(worker)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn release_agent_inbox(&self, agent_id: Uuid, worker: &str) -> Result<()> {
        sqlx::query(
            "UPDATE agent_profiles SET inbox_claimed_by = NULL, inbox_claimed_at = NULL
             WHERE id = $1 AND inbox_claimed_by = $2",
        )
        .bind(agent_id)
        .bind(worker)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn take_pending_inbox(&self, agent_id: Uuid, limit: i64) -> Result<Vec<InboxItem>> {
        self.drop_stale_clarification_continuations(agent_id).await?;
        self.drop_started_assignments(agent_id).await?;
        let mut items = sqlx::query_as::<_, InboxItem>(
            "UPDATE agent_inbox SET status = 'processing', attempts = attempts + 1
             WHERE id IN (
               SELECT id FROM agent_inbox WHERE agent_id = $1 AND status = 'pending' AND NOT guest
                 AND (retry_at IS NULL OR retry_at <= NOW())
                 AND (NOT __OUTSIDE__ OR NOT EXISTS (
                   SELECT 1 FROM agent_inbox o
                   WHERE o.agent_id = $1 AND o.status = 'pending' AND NOT o.guest
                     AND (o.retry_at IS NULL OR o.retry_at <= NOW())
                     AND o.kind = ANY($3) AND __OWNER_SPOKE__))
               ORDER BY id LIMIT $2
             )
             RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at"
                .replace("__OUTSIDE__", crate::outside::SQL_OUTSIDE_KINDS)
                .replace("__OWNER_SPOKE__", &OWNER_SPOKE.replace("payload", "o.payload"))
                .as_str(),
        )
        .bind(agent_id)
        .bind(limit)
        .bind(OWNER_SPEECH_KINDS)
        .fetch_all(&self.pool)
        .await?;
        items.sort_by_key(|i| i.id);
        Ok(items)
    }

    async fn drop_stale_clarification_continuations(&self, agent_id: Uuid) -> Result<()> {
        let items = sqlx::query_as::<_, InboxItem>(
            "SELECT id, agent_id, kind, event_seq, payload, status, attempts, created_at
             FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'task.assigned' AND status IN ('pending', 'processing')
               AND payload ? 'clarification_continuation'",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?;
        for item in items {
            self.clarification_continuation_open(&item).await?;
        }
        Ok(())
    }

    pub async fn clarification_continuation_open(&self, item: &InboxItem) -> Result<bool> {
        if item.payload.get("clarification_continuation").is_none() {
            return Ok(true);
        }
        if clarification_continuation_unbound(item) {
            let mut tx = self.pool.begin().await?;
            let current = sqlx::query_as::<_, (Uuid, String, String, Value)>(
                "SELECT agent_id, kind, status, payload FROM agent_inbox WHERE id = $1 FOR UPDATE",
            )
            .bind(item.id)
            .fetch_optional(&mut *tx)
            .await?;
            let valid = current.as_ref().is_some_and(|(agent_id, kind, status, payload)| {
                clarification_continuation_unbound_matches(item, *agent_id, kind, status, payload)
            });
            tx.commit().await?;
            return Ok(valid);
        }
        let Some((_, task_id, _, _)) = clarification_continuation_meta(&item.payload) else {
            sqlx::query(
                "UPDATE agent_inbox SET status = 'done', error = 'Invalid clarification continuation', done_at = NOW()
                 WHERE id = $1 AND status IN ('pending', 'processing') AND payload ? 'clarification_continuation'",
            )
            .bind(item.id)
            .execute(&self.pool)
            .await?;
            return Ok(false);
        };
        let mut tx = self.pool.begin().await?;
        let task = sqlx::query_as::<_, (String, Option<Uuid>)>(
            "SELECT status, assigned_agent_id FROM agent_tasks WHERE id = $1 FOR UPDATE",
        )
        .bind(task_id)
        .fetch_optional(&mut *tx)
        .await?;
        let current = sqlx::query_as::<_, (Uuid, String, String, Value)>(
            "SELECT agent_id, kind, status, payload FROM agent_inbox WHERE id = $1 FOR UPDATE",
        )
        .bind(item.id)
        .fetch_optional(&mut *tx)
        .await?;
        let valid = match (task, current.as_ref()) {
            (Some((status, assigned)), Some((agent_id, kind, inbox_status, payload))) => {
                clarification_continuation_matches(item, &status, assigned, *agent_id, kind, inbox_status, payload)
            }
            _ => false,
        };
        if !valid {
            sqlx::query(
                "UPDATE agent_inbox SET status = 'done', error = 'Quest changed after the clarification answer', done_at = NOW()
                 WHERE id = $1 AND status IN ('pending', 'processing') AND payload ? 'clarification_continuation'",
            )
            .bind(item.id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(valid)
    }

    pub async fn drop_started_assignments(&self, agent_id: Uuid) -> Result<u64> {
        Ok(sqlx::query(
            "UPDATE agent_inbox i SET status = 'done', error = 'Already started', done_at = NOW()
             WHERE i.agent_id = $1 AND i.status = 'pending' AND i.kind = 'task.assigned'
               AND NOT i.payload ? 'clarification_continuation'
               AND EXISTS (
                 SELECT 1 FROM session_runs r
                 WHERE r.agent_id = i.agent_id AND r.task_id::text = i.payload->>'task_id'
                   AND r.kind IN ('task', 'followup') AND r.created_at >= i.created_at)",
        )
        .bind(agent_id)
        .execute(&self.pool)
        .await?
        .rows_affected())
    }

    pub async fn finish_inbox(&self, ids: &[i64], status: &str, error: Option<&str>) -> Result<()> {
        sqlx::query(
            "UPDATE agent_inbox SET status = $2, error = $3, done_at = NOW()
             WHERE id = ANY($1) AND (status = 'processing' OR NOT (payload ? 'clarification_continuation'))",
        )
        .bind(ids)
        .bind(status)
        .bind(error)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn requeue_inbox_now(&self, ids: &[i64], error: &str) -> Result<()> {
        sqlx::query(&requeue_inbox_sql("id = ANY($1)"))
            .bind(ids)
            .bind(error)
            .bind(Utc::now())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn requeue_inbox(&self, ids: &[i64], error: &str) -> Result<()> {
        sqlx::query(&requeue_inbox_sql("id = ANY($1)"))
            .bind(ids)
            .bind(error)
            .bind(limit_retry_at(error))
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn requeue_clarification_starts(&self, ids: &[i64]) -> Result<()> {
        sqlx::query(&requeue_inbox_sql("id = ANY($1) AND status = 'processing'"))
            .bind(ids)
            .bind("Could not start the clarification continuation")
            .bind(Option::<DateTime<Utc>>::None)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn main_session(&self, agent_id: Uuid) -> Result<Option<AgentSession>> {
        Ok(sqlx::query_as::<_, AgentSession>(
            "SELECT * FROM agent_sessions WHERE agent_id = $1 AND role = 'main' AND status = 'active'",
        )
        .bind(agent_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn request_context_reset(&self, agent_id: Uuid, payload: Value) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM agent_profiles WHERE id = $1 FOR SHARE")
            .bind(agent_id)
            .fetch_one(&mut *tx)
            .await?;
        let exists = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND kind = $2 AND status IN ('pending', 'processing'))",
        )
        .bind(agent_id)
        .bind(RESET_INBOX_KIND)
        .fetch_one(&mut *tx)
        .await?;
        if exists {
            return Ok(false);
        }
        sqlx::query("INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, $2, $3)")
            .bind(agent_id)
            .bind(RESET_INBOX_KIND)
            .bind(&payload)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(true)
    }

    pub async fn repend_inbox(&self, ids: &[i64]) -> Result<()> {
        sqlx::query(
            "UPDATE agent_inbox SET status = 'pending', attempts = GREATEST(attempts - 1, 0), retry_at = NOW()
             WHERE id = ANY($1) AND status = 'processing'",
        )
        .bind(ids)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn mark_context_reset(&self, agent_id: Uuid, session_id: Uuid, old_session: Uuid) -> Result<()> {
        let message = self
            .insert_message(NewMessage {
                agent_id,
                author_kind: "system",
                author_user_id: None,
                author_agent_id: None,
                body: "Context reset",
                session_id: Some(session_id),
                run_id: None,
                meta: json!({ "kind": "reset" }),
            })
            .await?;
        self.emit(
            NewEvent::new("message.created")
                .agent(agent_id)
                .payload(json!({ "message_id": message.id, "author_kind": "system", "reset": true })),
            None,
        )
        .await?;
        self.emit(
            NewEvent::new("context.reset")
                .agent(agent_id)
                .session(session_id)
                .payload(json!({ "old_session": old_session })),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn cancel_queued_turns(&self, session_id: Uuid) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        let runs = sqlx::query_scalar::<_, Uuid>(
            "UPDATE session_runs SET status = 'cancelled', finished_at = NOW()
             WHERE session_id = $1 AND status = 'queued' AND kind = 'turn' RETURNING id",
        )
        .bind(session_id)
        .fetch_all(&mut *tx)
        .await?;
        if !runs.is_empty() {
            sqlx::query(
                "UPDATE agent_inbox SET status = 'pending', attempts = GREATEST(attempts - 1, 0), retry_at = NOW()
                 WHERE status = 'processing' AND id IN (SELECT inbox_id FROM runner_run_inbox WHERE run_id = ANY($1))",
            )
            .bind(&runs)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn restart_main_session(&self, agent_id: Uuid, backend: &str, model: &str, notes: &str) -> Result<AgentSession> {
        let main = self.main_session(agent_id).await?;
        let memories = match &main {
            Some(main) => self.queued_fork_memories(agent_id, main.id, QUEST_FORKS, crate::context::FreshWhy::Overflow).await?,
            None => Vec::new(),
        };
        let mut tx = self.pool.begin().await?;
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM agent_profiles WHERE id = $1 FOR SHARE")
            .bind(agent_id)
            .fetch_one(&mut *tx)
            .await?;
        let old = sqlx::query_as::<_, AgentSession>(
            "SELECT * FROM agent_sessions WHERE agent_id = $1 AND role = 'main' AND status = 'active' FOR UPDATE",
        )
        .bind(agent_id)
        .fetch_optional(&mut *tx)
        .await?;
        let old_id = old.as_ref().map(|session| session.id);
        let working_dir = old.as_ref().and_then(|session| session.working_dir.clone());
        if let Some(id) = old_id {
            sqlx::query("UPDATE agent_sessions SET status = 'archived', updated_at = NOW() WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            unfork_queued_runs(&mut tx, id, QUEST_FORKS, &memories).await?;
        }
        let session = sqlx::query_as::<_, AgentSession>(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, working_dir, summary, usage_baseline)
             VALUES ($1, 'main', $2, $3, $4, $5, '{}'::jsonb) RETURNING *",
        )
        .bind(agent_id)
        .bind(backend)
        .bind(model)
        .bind(working_dir)
        .bind(notes)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(session)
    }

    pub async fn queued_fork_memories(
        &self,
        agent_id: Uuid,
        main: Uuid,
        kinds: &[&str],
        why: crate::context::FreshWhy,
    ) -> Result<Vec<(String, String)>> {
        let fork_backends = sqlx::query_scalar::<_, String>(&format!(
            "SELECT DISTINCT q.backend FROM session_runs r
             JOIN agent_sessions q ON q.id = r.session_id
             WHERE {QUEUED_FORK_SQL}"
        ))
        .bind(main)
        .bind(kinds)
        .fetch_all(&self.pool)
        .await?;
        let mut memories = Vec::with_capacity(fork_backends.len());
        if !fork_backends.is_empty() {
            if let Some(agent) = self.get_agent(agent_id).await? {
                for fork_backend in fork_backends {
                    let intro = why.intro(&agent.name, &fork_backend);
                    memories.push((self.fresh_start_memory(&agent, &intro).await?, fork_backend));
                }
            }
        }
        Ok(memories)
    }

    pub async fn sweep_stale(&self, agent_claim_secs: i64, run_heartbeat_secs: i64) -> Result<Vec<SessionRun>> {
        sqlx::query(
            "UPDATE agent_profiles SET inbox_claimed_by = NULL, inbox_claimed_at = NULL
             WHERE inbox_claimed_by IS NOT NULL AND inbox_claimed_at < NOW() - make_interval(secs => $1)",
        )
        .bind(agent_claim_secs as f64)
        .execute(&self.pool)
        .await?;
        sqlx::query(
            "UPDATE agent_inbox i SET status = 'pending'
             WHERE status = 'processing'
               AND NOT EXISTS (SELECT 1 FROM agent_profiles p WHERE p.id = i.agent_id AND p.inbox_claimed_by IS NOT NULL)
               AND NOT EXISTS (
                 SELECT 1 FROM runner_run_inbox x
                 JOIN session_runs r ON r.id = x.run_id
                 LEFT JOIN runner_leases l ON l.run_id = r.id
                 WHERE x.inbox_id = i.id
                   AND (r.status IN ('queued', 'running') OR l.status = 'finishing'))",
        )
        .execute(&self.pool)
        .await?;
        let swept = sqlx::query_as::<_, SessionRun>(
            "UPDATE session_runs SET status = 'failed', error = 'worker stopped responding', finished_at = NOW()
             WHERE status = 'running' AND runner_id IS NULL
               AND COALESCE(heartbeat_at, started_at, created_at) < NOW() - make_interval(secs => $1)
             RETURNING id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                       timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                       created_at, started_at, finished_at",
        )
        .bind(run_heartbeat_secs as f64)
        .fetch_all(&self.pool)
        .await?;
        if !swept.is_empty() {
            let run_ids: Vec<Uuid> = swept.iter().map(|run| run.id).collect();
            let checkpoints = sqlx::query_as::<_, (Uuid, Uuid, Option<String>)>(
                "SELECT id, session_id, checkpoint FROM session_runs WHERE id = ANY($1) AND checkpoint IS NOT NULL",
            )
            .bind(&run_ids)
            .fetch_all(&self.pool)
            .await?;
            for (run_id, session_id, checkpoint) in checkpoints {
                let Some(cp) = checkpoint.as_deref().and_then(crate::runners::RunCheckpoint::parse) else {
                    continue;
                };
                if let Some(cli_session_id) = cp.cli_session_id.as_deref() {
                    sqlx::query("UPDATE agent_sessions SET cli_session_id = COALESCE(cli_session_id, $2) WHERE id = $1")
                        .bind(session_id)
                        .bind(cli_session_id)
                        .execute(&self.pool)
                        .await?;
                }
                sqlx::query(
                    "UPDATE session_runs
                     SET cli_session_id = COALESCE(cli_session_id, $2),
                         output = CASE WHEN COALESCE(output, '') = '' AND $3 IS NOT NULL THEN $3 ELSE output END
                     WHERE id = $1",
                )
                .bind(run_id)
                .bind(cp.cli_session_id.as_deref())
                .bind(cp.partial_output.as_deref())
                .execute(&self.pool)
                .await?;
            }
            sqlx::query(
                "UPDATE agent_inbox SET status = 'pending'
                 WHERE id IN (SELECT inbox_id FROM runner_run_inbox WHERE run_id = ANY($1))
                   AND status = 'processing'",
            )
            .bind(&run_ids)
            .execute(&self.pool)
            .await?;
        }
        let _ = self.settle_closed_wakes().await;
        Ok(swept)
    }

}
