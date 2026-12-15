#[allow(unused_imports)]
use super::*;

pub(super) const SUPERSEDED_RUN: &str = "EXISTS (
    SELECT 1 FROM session_runs failing JOIN session_runs later
      ON later.created_at > failing.created_at AND later.id <> failing.id
    WHERE failing.id = $2 AND later.kind IN ('task', 'followup', 'review', 'publish')
      AND (later.task_id = $1 OR later.session_id IN (SELECT id FROM agent_sessions WHERE task_id = $1))
      AND later.steered_into IS NULL
      AND NOT (later.kind = 'followup' AND later.status = 'queued' AND later.session_id = failing.session_id)
  )";

pub async fn clone_run(tx: &mut Transaction<'_, Postgres>, source: Uuid, clone: RunClone<'_>) -> Result<SessionRun> {
    let run = sqlx::query_as::<_, SessionRun>(
        "INSERT INTO session_runs
           (session_id, agent_id, task_id, kind, status, fork_from, prompt, timeout_secs, activity, retry_cause, not_before, nudge, request)
         SELECT session_id, agent_id, task_id, COALESCE($2, kind), 'queued', $3, $4, timeout_secs, $5, $6, $7, nudge,
                CASE WHEN $8 THEN COALESCE(request, '{}'::jsonb)
                                  || jsonb_build_object('retry', COALESCE((request->>'retry')::int, 0) + 1)
                     ELSE request END
         FROM session_runs WHERE id = $1
         RETURNING id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                       timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                       created_at, started_at, finished_at, request",
    )
    .bind(source)
    .bind(clone.kind)
    .bind(clone.fork_from)
    .bind(clone.prompt)
    .bind(clone.activity)
    .bind(clone.retry_cause)
    .bind(clone.not_before)
    .bind(clone.retry)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("UPDATE session_runs SET retried_as = $2 WHERE id = $1")
        .bind(source)
        .bind(run.id)
        .execute(&mut **tx)
        .await?;
    Ok(run)
}

pub(super) async fn create_run_in(conn: &mut sqlx::PgConnection, new: NewRun<'_>) -> Result<SessionRun> {
    Ok(sqlx::query_as::<_, SessionRun>(
        "INSERT INTO session_runs
           (session_id, agent_id, task_id, kind, status, fork_from, prompt, timeout_secs, started_at, heartbeat_at, request)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
                 CASE WHEN $5 = 'running' THEN NOW() END,
                 CASE WHEN $5 = 'running' THEN NOW() END,
                 $9)
         RETURNING id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                   timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                   created_at, started_at, finished_at, request",
    )
    .bind(new.session_id)
    .bind(new.agent_id)
    .bind(new.task_id)
    .bind(new.kind)
    .bind(new.status)
    .bind(new.fork_from)
    .bind(new.prompt)
    .bind(new.timeout_secs)
    .bind(new.request.as_ref().map(crate::run_request::RunRequest::value))
    .fetch_one(conn)
    .await?)
}

pub const RUN_END_EVENTS: [&str; 3] = ["run.completed", "run.failed", "run.timed_out"];

pub(crate) async fn fail_completed_run_in(
    tx: &mut Transaction<'_, Postgres>,
    run_id: Uuid,
    kind: &str,
    error: &str,
    diagnosis: &crate::run_causes::Diagnosis,
) -> Result<bool> {
    let flipped = sqlx::query_as::<_, (Uuid, Uuid, Option<Uuid>)>(
        "UPDATE session_runs SET status = 'failed', error = $2, cause = $3, diagnosis = $4
         WHERE id = $1 AND status = 'completed'
         RETURNING agent_id, session_id, task_id",
    )
    .bind(run_id)
    .bind(error)
    .bind(diagnosis.cause.as_str())
    .bind(serde_json::to_value(diagnosis)?)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((agent_id, session_id, task_id)) = flipped else {
        return Ok(false);
    };
    if !run_end_announced(tx, run_id).await? {
        let mut payload = crate::cli_errors::failure_payload(task_id, error, session_id, kind);
        diagnosis.merge_into(&mut payload);
        payload["quiet"] = json!(true);
        let event = NewEvent::new("run.failed").agent(agent_id).session(session_id).run(run_id).task(task_id).payload(payload);
        emit_in(tx, &event, None).await?;
    }
    Ok(true)
}

pub(super) async fn run_end_announced(tx: &mut Transaction<'_, Postgres>, run_id: Uuid) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM world_events WHERE run_id = $1 AND type = ANY($2))")
        .bind(run_id)
        .bind(&RUN_END_EVENTS[..])
        .fetch_one(&mut **tx)
        .await?)
}

pub(super) async fn finish_run_on(executor: impl sqlx::PgExecutor<'_>, id: Uuid, outcome: RunOutcome<'_>) -> Result<bool> {
    let live: Option<bool> = sqlx::query_scalar(
        "WITH prev AS (SELECT id, status IN ('queued', 'running') AS live FROM session_runs WHERE id = $1 FOR UPDATE)
         UPDATE session_runs r
         SET status = CASE WHEN prev.live THEN $2 ELSE r.status END,
             output = CASE WHEN prev.live THEN $3 ELSE r.output END,
             error = CASE WHEN prev.live THEN $4 ELSE r.error END,
             cost_usd = CASE WHEN prev.live AND $2 = 'completed' THEN $5 ELSE GREATEST(r.cost_usd, $5) END,
             input_tokens = CASE WHEN prev.live AND $2 = 'completed' THEN $6 ELSE GREATEST(r.input_tokens, $6) END,
             cached_input_tokens = CASE WHEN prev.live AND $2 = 'completed' THEN $7 ELSE GREATEST(r.cached_input_tokens, $7) END,
             cache_usage_measured = CASE
                 WHEN prev.live AND $2 = 'completed' AND $10 THEN true
                 WHEN prev.live AND $2 = 'completed' AND r.input_tokens = $6 AND r.cached_input_tokens = $7 THEN r.cache_usage_measured
                 WHEN prev.live AND $2 = 'completed' THEN false
                 WHEN r.cache_usage_measured AND r.input_tokens >= $6 AND r.cached_input_tokens >= $7 THEN true
                 WHEN $10 AND $6 >= r.input_tokens AND $7 >= r.cached_input_tokens THEN true
                 ELSE false END,
             cache_write_input_tokens = CASE
                 WHEN prev.live AND $2 = 'completed' AND $9::bigint IS NOT NULL AND $9 <= $6 THEN $9
                 WHEN prev.live AND $2 = 'completed' AND r.input_tokens = $6 THEN r.cache_write_input_tokens
                 WHEN prev.live AND $2 = 'completed' THEN NULL
                 WHEN r.input_tokens > $6 THEN r.cache_write_input_tokens
                 WHEN r.input_tokens < $6 AND $9::bigint IS NOT NULL AND $9 <= $6 THEN GREATEST(COALESCE(r.cache_write_input_tokens, 0), $9)
                 WHEN r.input_tokens < $6 THEN NULL
                 WHEN $9::bigint IS NULL OR $9 > $6 THEN r.cache_write_input_tokens
                 ELSE GREATEST(COALESCE(r.cache_write_input_tokens, 0), $9) END,
             output_tokens = CASE WHEN prev.live AND $2 = 'completed' THEN $8 ELSE GREATEST(r.output_tokens, $8) END,
             finished_at = CASE WHEN prev.live THEN NOW() ELSE COALESCE(r.finished_at, NOW()) END
         FROM prev WHERE r.id = prev.id
         RETURNING prev.live",
    )
    .bind(id)
    .bind(outcome.status)
    .bind(outcome.output.map(|output| output.replace('\0', "")))
    .bind(outcome.error.map(|error| error.replace('\0', "")))
    .bind(outcome.cost_usd)
    .bind(outcome.input_tokens)
    .bind(outcome.cached_input_tokens)
    .bind(outcome.output_tokens)
    .bind(outcome.cache_write_input_tokens)
    .bind(outcome.cache_usage_measured)
    .fetch_optional(executor)
    .await?;
    Ok(live.unwrap_or(false))
}

impl WorldStore {
    pub async fn emit_progress(&self, agent_id: Uuid, run_id: Uuid, run_kind: &str, text: &str) -> Result<()> {
        self.emit(
            NewEvent::new("agent.progress")
                .agent(agent_id)
                .run(run_id)
                .payload(serde_json::json!({ "text": text, "run_kind": run_kind })),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn set_run_activity(&self, run: &SessionRun, text: &str) -> Result<()> {
        let changed = sqlx::query(
            "UPDATE session_runs SET activity = $2 WHERE id = $1 AND activity IS DISTINCT FROM $2",
        )
        .bind(run.id)
        .bind(text)
        .execute(&self.pool)
        .await?
        .rows_affected();
        if changed > 0 {
            self.emit(
                NewEvent::new("run.activity")
                    .agent(run.agent_id)
                    .session(run.session_id)
                    .run(run.id)
                    .task(run.task_id)
                    .payload(serde_json::json!({ "text": text, "run_kind": run.kind, "task_id": run.task_id })),
                None,
            )
            .await?;
        }
        Ok(())
    }

    pub async fn insert_run_event(&self, run_id: Uuid, kind: &str, tool: Option<&str>, body: &str) -> Result<()> {
        self.insert_run_event_sized(run_id, kind, tool, body, None).await
    }

    pub async fn insert_run_event_sized(
        &self,
        run_id: Uuid,
        kind: &str,
        tool: Option<&str>,
        body: &str,
        raw_bytes: Option<i64>,
    ) -> Result<()> {
        sqlx::query("INSERT INTO session_run_events (run_id, kind, tool, body, raw_bytes) VALUES ($1, $2, $3, $4, $5)")
            .bind(run_id)
            .bind(kind)
            .bind(tool)
            .bind(body)
            .bind(raw_bytes)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn run_events(&self, run_id: Uuid, limit: i64) -> Result<Vec<RunEvent>> {
        self.run_events_after(run_id, None, limit).await
    }

    pub async fn run_events_after(&self, run_id: Uuid, after: Option<i64>, limit: i64) -> Result<Vec<RunEvent>> {
        Ok(sqlx::query_as::<_, RunEvent>(
            "SELECT * FROM session_run_events WHERE run_id = $1 AND id > COALESCE($2, 0) ORDER BY id LIMIT $3",
        )
        .bind(run_id)
        .bind(after)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn run_events_tail(&self, run_id: Uuid, limit: i64) -> Result<Vec<RunEvent>> {
        let mut rows = sqlx::query_as::<_, RunEvent>(
            "SELECT * FROM session_run_events WHERE run_id = $1 AND kind <> 'tool_timing' ORDER BY id DESC LIMIT $2",
        )
            .bind(run_id)
            .bind(limit)
            .fetch_all(&self.pool)
            .await?;
        rows.reverse();
        Ok(rows)
    }

    pub async fn find_owner_runs(&self, owner: Uuid, prefix: &str) -> Result<Vec<SessionRun>> {
        Ok(sqlx::query_as::<_, SessionRun>(
            "SELECT r.id, r.session_id, r.agent_id, r.task_id, r.kind, r.status, r.fork_from, r.prompt, r.output, r.error,
                    r.timeout_secs, r.cost_usd, r.input_tokens, r.cached_input_tokens, r.cache_usage_measured, r.cache_write_input_tokens, r.output_tokens, r.stable_head_fingerprint,
                    r.created_at, r.started_at, r.finished_at
             FROM session_runs r JOIN agent_profiles p ON p.id = r.agent_id
             WHERE p.owner_user_id = $1 AND r.id::text LIKE $2 || '%'
             ORDER BY r.created_at DESC LIMIT 5",
        )
        .bind(owner)
        .bind(prefix.trim().to_lowercase())
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn run_agent_id(&self, id: Uuid) -> Result<Option<Uuid>> {
        Ok(sqlx::query_scalar::<_, Uuid>("SELECT agent_id FROM session_runs WHERE id = $1")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?)
    }

    pub async fn run_text(&self, id: Uuid) -> Result<Option<(String, Option<String>)>> {
        Ok(sqlx::query_as::<_, (String, Option<String>)>("SELECT prompt, output FROM session_runs WHERE id = $1")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?)
    }

    pub async fn run_checkpoint(&self, run_id: Uuid) -> Result<Option<crate::runners::RunCheckpoint>> {
        let raw: Option<String> = sqlx::query_scalar("SELECT checkpoint FROM session_runs WHERE id = $1")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten();
        Ok(raw.as_deref().and_then(crate::runners::RunCheckpoint::parse))
    }

    pub async fn get_run(&self, id: Uuid) -> Result<Option<SessionRun>> {
        Ok(sqlx::query_as::<_, SessionRun>(
            "SELECT id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                    timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                    created_at, started_at, finished_at, request
             FROM session_runs WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn run_live_context(&self, run_id: Uuid) -> Result<Option<RunLiveContext>> {
        let row = sqlx::query_as::<_, RunLiveRow>(
            "SELECT a.org_id,
                    r.task_id,
                    a.owner_user_id,
                    w.owner_user_id AS runner_owner_id,
                    r.kind,
                    r.session_id,
                    s.asked_by,
                    CASE WHEN r.kind = 'turn' THEN (
                        SELECT i.payload->>'reply_to'
                        FROM agent_inbox i
                        WHERE i.agent_id = r.agent_id
                          AND i.status = 'processing'
                          AND i.kind = 'message'
                          AND COALESCE(i.payload->>'author_kind', '') <> 'agent'
                          AND i.payload->>'from_owner' = 'true'
                          AND NOT (i.payload ? 'thread_user_id')
                        ORDER BY i.id DESC
                        LIMIT 1
                    ) ELSE NULL END AS turn_reply_to,
                    CASE WHEN r.kind = 'turn' THEN EXISTS (
                        SELECT 1
                        FROM agent_inbox i
                        WHERE i.agent_id = r.agent_id
                          AND i.status = 'processing'
                          AND i.kind = 'message'
                          AND COALESCE(i.payload->>'author_kind', '') <> 'agent'
                          AND i.payload->>'from_owner' = 'true'
                          AND NOT (i.payload ? 'thread_user_id')
                    ) ELSE false END AS turn_owner_chat
             FROM session_runs r
             JOIN agent_profiles a ON a.id = r.agent_id
             JOIN agent_sessions s ON s.id = r.session_id
             LEFT JOIN world_runners w ON w.id = r.runner_id
             WHERE r.id = $1",
        )
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(RunLiveContext::from))
    }

    pub async fn run_transcript_target(&self, run_id: Uuid) -> Result<Option<RunTranscriptTarget>> {
        Ok(sqlx::query_as::<_, RunTranscriptTarget>(
            "SELECT r.id AS run_id,
                    r.session_id,
                    r.agent_id,
                    a.owner_user_id AS agent_owner_user_id,
                    COALESCE(r.runner_id, s.runner_id) AS runner_id,
                    w.owner_user_id AS runner_owner_user_id,
                    w.name AS runner_name,
                    w.platform AS runner_platform,
                    w.status AS runner_status,
                    r.kind AS run_kind,
                    COALESCE(r.cli_backend, s.backend) AS cli_backend,
                    COALESCE(r.cli_session_id, CASE WHEN r.kind IN ('publish', 'action') THEN NULL ELSE s.cli_session_id END) AS cli_session_id,
                    r.transcript_span,
                    r.started_at,
                    r.finished_at
             FROM session_runs r
             JOIN agent_profiles a ON a.id = r.agent_id
             JOIN agent_sessions s ON s.id = r.session_id
             LEFT JOIN world_runners w ON w.id = COALESCE(r.runner_id, s.runner_id)
             WHERE r.id = $1",
        )
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn create_run(&self, new: NewRun<'_>) -> Result<SessionRun> {
        let mut conn = self.pool.acquire().await?;
        create_run_in(&mut conn, new).await
    }

    pub async fn create_quest_run(&self, new: NewRun<'_>) -> Result<Option<SessionRun>> {
        let mut tx = self.pool.begin().await?;
        if let Some(task_id) = new.task_id {
            if quest_held_in(&mut tx, task_id).await? {
                return Ok(None);
            }
            let cancelled = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM agent_tasks WHERE id = $1 AND status = 'cancelled')",
            )
            .bind(task_id)
            .fetch_one(&mut *tx)
            .await?;
            if cancelled {
                return Ok(None);
            }
        }
        let run = create_run_in(&mut tx, new).await?;
        tx.commit().await?;
        Ok(Some(run))
    }

    pub async fn create_clarification_run(&self, item: &InboxItem, new: NewRun<'_>) -> Result<Option<SessionRun>> {
        let unbound = clarification_continuation_unbound(item);
        let task_id = clarification_continuation_meta(&item.payload)
            .map(|(_, task_id, _, _)| task_id)
            .or_else(|| unbound.then_some(new.task_id).flatten());
        let Some(task_id) = task_id else {
            return Ok(None);
        };
        let mut tx = self.pool.begin().await?;
        let task = sqlx::query_as::<_, (String, Option<Uuid>)>(
            "SELECT status, assigned_agent_id FROM agent_tasks WHERE id = $1 FOR NO KEY UPDATE",
        )
        .bind(task_id)
        .fetch_optional(&mut *tx)
        .await?;
        let reopening_done = task.as_ref().is_some_and(|(status, _)| status == "done");
        let bound_pending = unbound && clarification_continuation_pending_with(&mut tx, task_id, item.agent_id).await?;
        let continuation_kind = if bound_pending {
            None
        } else {
            match task.as_ref() {
                Some((status, assigned)) => {
                    clarification_continuation_current_for_task(&mut tx, item, task_id, status, *assigned).await?
                }
                None => None,
            }
        };
        let valid = continuation_kind.is_some()
            && new.task_id == Some(task_id)
            && new.agent_id == item.agent_id
            && new.status == "queued";
        let active = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM session_runs
               WHERE task_id = $1 AND kind IN ('task', 'followup', 'review', 'publish') AND status IN ('queued', 'running')
             )",
        )
        .bind(task_id)
        .fetch_one(&mut *tx)
        .await?;
        if active && !unbound {
            sqlx::query("UPDATE agent_sessions SET status = 'archived', updated_at = NOW() WHERE id = $1")
                .bind(new.session_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            anyhow::bail!("quest work already started")
        }
        if !valid || active {
            let error = if active { "Already started" } else { "Quest changed after the clarification answer" };
            if !unbound {
                finish_clarification_continuation(&mut tx, item.id, Some(error)).await?;
            }
            sqlx::query("UPDATE agent_sessions SET status = 'archived', updated_at = NOW() WHERE id = $1")
                .bind(new.session_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(None);
        }
        let run = create_run_in(&mut tx, new).await?;
        link_clarification_continuation(&mut tx, run.id, item).await?;
        sqlx::query("UPDATE agent_tasks SET status = 'in_progress', error_message = NULL WHERE id = $1")
            .bind(task_id)
            .execute(&mut *tx)
            .await?;
        let contextual_agents = if reopening_done {
            settle_contextual_task_clarifications(&mut tx, &[task_id], "Quest resumed").await?
        } else {
            Vec::new()
        };
        finish_clarification_continuation(&mut tx, item.id, None).await?;
        tx.commit().await?;
        let _ = self.clear_clarification_waiting(&contextual_agents).await;
        Ok(Some(run))
    }

    pub async fn claim_queued_run(&self, worker: &str) -> Result<Option<SessionRun>> {
        let mut tx = self.pool.begin().await?;
        let candidate = sqlx::query_scalar::<_, Uuid>(&format!(
            "SELECT q.id FROM session_runs q
               JOIN agent_sessions s ON s.id = q.session_id
               JOIN agent_profiles a ON a.id = q.agent_id
               WHERE q.status = 'queued'
                 AND q.runner_id IS NULL
                 AND s.runner_id IS NULL
                AND s.status <> 'archived'
                AND a.paused_reason IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM session_runs r WHERE r.session_id = q.session_id AND r.status = 'running'
                 )
                AND {followup_ready}
                AND (q.not_before IS NULL OR q.not_before <= NOW())
                AND {folder_free} AND {not_paused}
                AND (NOT {writes} OR pg_try_advisory_xact_lock({folder_lock}))
              ORDER BY {urgent} DESC, {priority} ASC, {place} FOR UPDATE OF s SKIP LOCKED LIMIT 1",
            followup_ready = followup_ready_sql("q"),
            urgent = urgent_run_sql("q"),
            priority = queue_priority_sql("q"),
            place = queue_place_sql("q"),
            folder_free = folder_free_sql("q", "s"),
            not_paused = quest_not_paused_sql("q", "s"),
            writes = writes_folder_sql("q", "s"),
            folder_lock = folder_lock_sql("s.runner_id", "s.working_dir"),
        ))
        .fetch_optional(&mut *tx)
        .await?;
        let Some(candidate) = candidate else {
            tx.rollback().await?;
            return Ok(None);
        };
        let claimed = sqlx::query_as::<_, SessionRun>(&format!(
            "UPDATE session_runs q SET status = 'running', claimed_by = $1, started_at = NOW(), heartbeat_at = NOW()
             FROM agent_sessions s, agent_profiles a
             WHERE q.id = $2 AND q.status = 'queued' AND q.runner_id IS NULL
              AND s.id = q.session_id AND s.runner_id IS NULL AND s.status <> 'archived' AND a.id = q.agent_id AND a.paused_reason IS NULL
               AND NOT EXISTS (SELECT 1 FROM session_runs r WHERE r.session_id = q.session_id AND r.status = 'running')
               AND {followup_ready}
               AND (q.not_before IS NULL OR q.not_before <= NOW()) AND {folder_free} AND {not_paused}
             RETURNING q.id, q.session_id, q.agent_id, q.task_id, q.kind, q.status, q.fork_from, q.prompt, q.output, q.error,
                       q.timeout_secs, q.cost_usd, q.input_tokens, q.cached_input_tokens, q.cache_usage_measured, q.cache_write_input_tokens, q.output_tokens, q.stable_head_fingerprint,
                       q.created_at, q.started_at, q.finished_at",
            followup_ready = followup_ready_sql("q"),
            folder_free = folder_free_sql("q", "s"),
            not_paused = quest_not_paused_sql("q", "s"),
        ))
        .bind(worker)
        .bind(candidate)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(claimed)
    }

    pub async fn heartbeat_run(&self, id: Uuid) -> Result<()> {
        sqlx::query("UPDATE session_runs SET heartbeat_at = NOW() WHERE id = $1 AND status = 'running'")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn finish_run(&self, id: Uuid, outcome: RunOutcome<'_>) -> Result<bool> {
        finish_run_on(&self.pool, id, outcome).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn complete_owned_turn(
        &self,
        run_id: Uuid,
        agent_id: Uuid,
        worker: &str,
        session_id: Uuid,
        outcome: RunOutcome<'_>,
        cli_session_id: Option<&str>,
        usage_baseline: Option<&serde_json::Value>,
        context_tokens: Option<i64>,
    ) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM agent_profiles WHERE id = $1 AND inbox_claimed_by = $2 FOR SHARE)",
        )
        .bind(agent_id)
        .bind(worker)
        .fetch_one(&mut *tx)
        .await?;
        let live: bool = sqlx::query_scalar(
            "SELECT status IN ('queued', 'running') FROM session_runs WHERE id = $1 FOR UPDATE",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or(false);
        if !live || !owned {
            let closed_outcome = if live {
                RunOutcome {
                    status: "failed",
                    output: None,
                    error: Some("turn lost its inbox claim"),
                    cost_usd: outcome.cost_usd,
                    input_tokens: outcome.input_tokens,
                    cached_input_tokens: outcome.cached_input_tokens,
                    output_tokens: outcome.output_tokens,
                    cache_write_input_tokens: outcome.cache_write_input_tokens,
                    cache_usage_measured: outcome.cache_usage_measured,
                }
            } else {
                outcome
            };
            finish_run_on(&mut *tx, run_id, closed_outcome).await?;
            if let Some(baseline) = usage_baseline {
                crate::run_recording::raise_session_baseline(&mut tx, session_id, baseline).await?;
            }
            tx.commit().await?;
            return Ok(false);
        }
        finish_run_on(&mut *tx, run_id, outcome).await?;
        if let Some(baseline) = usage_baseline {
            crate::run_recording::raise_session_baseline(&mut tx, session_id, baseline).await?;
        }
        if cli_session_id.is_some() || context_tokens.is_some() {
            crate::run_recording::write_session_after_run(&mut tx, session_id, cli_session_id, context_tokens).await?;
        }
        tx.commit().await?;
        Ok(true)
    }

    pub async fn complete_run(
        &self,
        run: &SessionRun,
        output: &str,
        reported: &crate::run_recording::Reported,
        cli_session_id: Option<&str>,
        context_tokens: i64,
    ) -> Result<bool> {
        let reported = crate::run_recording::accounts_spend(&run.kind).then_some(reported);
        let mut tx = self.pool.begin().await?;
        let live = sqlx::query_scalar::<_, bool>("SELECT status IN ('queued', 'running') FROM session_runs WHERE id = $1 FOR UPDATE")
            .bind(run.id)
            .fetch_optional(&mut *tx)
            .await?
            .unwrap_or(false);
        if !live {
            if let Some(reported) = reported {
                crate::run_recording::keep_spend_of_closed_run(&mut tx, run.id, run.session_id, reported).await?;
                tx.commit().await?;
            }
            return Ok(false);
        }
        let billed = match reported {
            Some(reported) => crate::run_recording::bill_session(&mut tx, run.session_id, reported).await?,
            None => None,
        };
        let outcome = RunOutcome {
            status: "completed",
            output: Some(output),
            error: None,
            cost_usd: billed.as_ref().map_or(0.0, |billed| billed.cost_usd),
            input_tokens: billed.as_ref().map_or(0, |billed| billed.input_tokens),
            cached_input_tokens: billed.as_ref().map_or(0, |billed| billed.cached_input_tokens),
            output_tokens: billed.as_ref().map_or(0, |billed| billed.output_tokens),
            cache_write_input_tokens: billed.as_ref().and_then(|billed| billed.cache_write_input_tokens),
            cache_usage_measured: billed.as_ref().is_some_and(|billed| billed.cache_usage_measured),
        };
        finish_run_on(&mut *tx, run.id, outcome).await?;
        crate::run_recording::write_session_after_run(&mut tx, run.session_id, cli_session_id, Some(context_tokens)).await?;
        tx.commit().await?;
        Ok(true)
    }

    pub async fn record_stable_head(&self, run_id: Uuid, fingerprint: &str) -> Result<()> {
        anyhow::ensure!(
            fingerprint.len() == 64 && fingerprint.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
            "invalid stable head fingerprint"
        );
        sqlx::query("UPDATE session_runs SET stable_head_fingerprint = $2 WHERE id = $1 AND status IN ('queued', 'running')")
            .bind(run_id)
            .bind(fingerprint)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn requeue_for_space(&self, run: &SessionRun, error: &str) -> Result<bool> {
        if !crate::run_recording::waits_for_space(&run.kind, error) {
            return Ok(false);
        }
        let mut tx = self.pool.begin().await?;
        if !crate::run_recording::requeue_for_space(&mut tx, run.id, None).await? {
            return Ok(false);
        }
        tx.commit().await?;
        Ok(true)
    }

    pub async fn release_space_wait(&self, run: &SessionRun) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        let released = sqlx::query_scalar::<_, bool>(
            "WITH prev AS (SELECT id, waiting_for FROM session_runs WHERE id = $1 FOR UPDATE),
                  cleared AS (UPDATE session_runs r SET waiting_for = NULL FROM prev WHERE r.id = prev.id AND prev.waiting_for IS NOT NULL RETURNING r.id)
             SELECT EXISTS (SELECT 1 FROM cleared)",
        )
        .bind(run.id)
        .fetch_one(&mut *tx)
        .await?;
        if released {
            crate::run_recording::emit_waiting(&mut tx, run.id, run.session_id, run.agent_id, run.task_id, &run.kind, false).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn previous_run_id(&self, session_id: Uuid, run_id: Uuid) -> Result<Option<Uuid>> {
        Ok(sqlx::query_scalar::<_, Uuid>(
            "SELECT p.id FROM session_runs p, session_runs r
             WHERE r.id = $2 AND p.session_id = $1 AND p.id <> $2
               AND (p.created_at, p.id) < (r.created_at, r.id)
             ORDER BY p.created_at DESC, p.id DESC LIMIT 1",
        )
        .bind(session_id)
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn last_run_id(&self, session_id: Uuid) -> Result<Option<Uuid>> {
        Ok(sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM session_runs WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
        )
        .bind(session_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn list_runs(&self, agent_id: Uuid, limit: i64) -> Result<Vec<SessionRun>> {
        Ok(sqlx::query_as::<_, SessionRun>(
            "SELECT id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                    timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                    created_at, started_at, finished_at
             FROM session_runs WHERE agent_id = $1 ORDER BY created_at DESC LIMIT $2",
        )
        .bind(agent_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn list_runs_for_session(&self, session_id: Uuid) -> Result<Vec<SessionRunView>> {
        self.list_runs_page(session_id, None, i64::MAX, false).await
    }

    pub async fn list_runs_page(
        &self,
        session_id: Uuid,
        before: Option<DateTime<Utc>>,
        limit: i64,
        light: bool,
    ) -> Result<Vec<SessionRunView>> {
        self.list_runs_pages(&[session_id], before, limit, light).await
    }

    pub(crate) async fn list_room_runs(&self, session_ids: &[Uuid], limit: i64) -> Result<Vec<SessionRunView>> {
        self.list_runs_pages(session_ids, None, limit, true).await
    }

    async fn list_runs_pages(
        &self,
        session_ids: &[Uuid],
        before: Option<DateTime<Utc>>,
        limit: i64,
        light: bool,
    ) -> Result<Vec<SessionRunView>> {
        if session_ids.is_empty() {
            return Ok(Vec::new());
        }
        let runs = sqlx::query_as::<_, SessionRun>(
            "SELECT page.*
             FROM unnest($1::uuid[]) WITH ORDINALITY AS requested(session_id, ordinal)
             CROSS JOIN LATERAL (
               SELECT id, session_id, agent_id, task_id, kind, status, fork_from,
                      CASE WHEN $4 THEN '' ELSE prompt END AS prompt,
                      CASE WHEN $4 THEN NULL ELSE output END AS output, error,
                      timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                      created_at, started_at, finished_at, request
               FROM session_runs
               WHERE session_id = requested.session_id AND ($2::timestamptz IS NULL OR created_at < $2)
               ORDER BY created_at DESC LIMIT $3
             ) page
             ORDER BY page.created_at, requested.ordinal",
        )
        .bind(session_ids)
        .bind(before)
        .bind(limit.max(1))
        .bind(light)
        .fetch_all(&self.pool)
        .await?;
        if runs.is_empty() {
            return Ok(Vec::new());
        }
        let ids: Vec<Uuid> = runs.iter().map(|run| run.id).collect();
        let states = sqlx::query_as::<_, (Uuid, bool, Option<String>, Option<Uuid>, bool, Option<String>)>(
            "SELECT r.id,
                    COALESCE(r.status IN ('failed', 'timed_out')
                    AND s.status <> 'archived'
                    AND NULLIF(BTRIM(s.working_dir), '') IS NOT NULL
                    AND NOT EXISTS (
                      SELECT 1 FROM session_runs newer
                      WHERE newer.session_id = r.session_id
                        AND (newer.created_at, newer.id) > (r.created_at, r.id)
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM session_runs active
                      WHERE active.status IN ('queued', 'running')
                        AND (active.session_id = r.session_id OR (r.task_id IS NOT NULL AND active.task_id = r.task_id))
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM agent_sessions newer_session
                      WHERE r.task_id IS NOT NULL AND s.role IN ('task', 'review')
                        AND newer_session.task_id = r.task_id AND newer_session.role = s.role
                        AND (newer_session.created_at, newer_session.id) > (s.created_at, s.id)
                    )
                    AND CASE r.kind
                      WHEN 'turn' THEN s.role = 'main' AND r.prompt <> '/compact'
                        AND NOT EXISTS (
                          SELECT 1 FROM agent_inbox i
                          WHERE i.agent_id = r.agent_id AND i.status IN ('pending', 'processing')
                        )
                        AND NOT EXISTS (
                          SELECT 1 FROM world_events e
                          WHERE e.run_id = r.id AND e.type = 'message.created' AND e.payload->>'retry' = 'true'
                        )
                      WHEN 'task' THEN s.role = 'task' AND s.status = 'failed'
                        AND t.status = 'failed' AND t.pr_url IS NULL
                      WHEN 'review' THEN s.role = 'review' AND s.status = 'failed'
                        AND (COALESCE((s.asked_by->>'manual')::boolean, false)
                          OR (t.status = 'failed' AND s.parent_session_id IS NOT NULL))
                      WHEN 'followup' THEN s.role IN ('task', 'review')
                        AND (s.status = 'completed'
                          OR (s.role = 'task' AND s.status = 'failed' AND t.status = 'failed'))
                      WHEN 'aside' THEN s.role = 'aside' AND s.status = 'failed'
                      ELSE false
                    END, false),
                    CASE WHEN s.cli_session_id IS NULL THEN 'restart' ELSE 'resume' END,
                    r.steered_into, r.interrupt, CASE WHEN r.status = 'queued' THEN r.waiting_for END
             FROM session_runs r
             JOIN agent_sessions s ON s.id = r.session_id
             LEFT JOIN agent_tasks t ON t.id = r.task_id
             WHERE r.id = ANY($1)",
        )
        .bind(&ids)
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .map(|(id, retryable, mode, steered_into, interrupt, waiting_for)| {
            (id, (retryable, retryable.then_some(mode).flatten(), steered_into, interrupt, waiting_for))
        })
        .collect::<HashMap<_, _>>();
        Ok(runs
            .into_iter()
            .map(|run| {
                let (retryable, retry_mode, steered_into, interrupt, waiting_for) = states.get(&run.id).cloned().unwrap_or_default();
                SessionRunView { run, retryable, retry_mode, steered_into, interrupt, waiting_for }
            })
            .collect())
    }

    pub async fn active_task_runs(&self, agent_id: Uuid) -> Result<i64> {
        Ok(sqlx::query_scalar::<_, i64>(&format!(
            "SELECT COUNT(*) FROM session_runs WHERE agent_id = $1 AND kind <> 'turn' AND {} AND status IN ('queued', 'running')",
            agent_run_kind_sql(""),
        ))
        .bind(agent_id)
        .fetch_one(&self.pool)
        .await?)
    }

    pub(super) async fn settle_stopped_check(&self, run_id: Uuid, kind: &str, reason: &str) -> Result<()> {
        if kind == crate::script_schedules::KIND {
            self.settle_script_schedule(run_id, &crate::script_schedules::ScriptResult::failed(reason.to_string())).await?;
        } else if kind == crate::conditional_schedules::CHECK_RUN_KIND {
            self.settle_conditional_schedule(run_id, &crate::conditional_schedules::CheckOutcome::failed(reason.to_string())).await?;
        }
        Ok(())
    }

    pub async fn set_run_checkpoint(&self, run_id: Uuid, checkpoint: Option<&str>) -> Result<()> {
        if let Some(checkpoint) = checkpoint.filter(|c| !c.is_empty()) {
            sqlx::query("UPDATE session_runs SET checkpoint = $2 WHERE id = $1")
                .bind(run_id)
                .bind(checkpoint)
                .execute(&self.pool)
                .await?;
        }
        Ok(())
    }

    pub async fn set_run_transcript_pointer(
        &self,
        run_id: Uuid,
        cli_backend: Option<&str>,
        cli_session_id: Option<&str>,
        transcript_span: Option<&crate::transcripts::TranscriptSpan>,
    ) -> Result<()> {
        let cli_backend = cli_backend.filter(|value| !value.is_empty());
        let cli_session_id = cli_session_id.filter(|value| crate::transcripts::valid_cli_session_id(value));
        let transcript_span = transcript_span
            .filter(|span| !span.is_empty() && span.valid())
            .and_then(|span| serde_json::to_value(span).ok());
        if cli_backend.is_none() && cli_session_id.is_none() && transcript_span.is_none() {
            return Ok(());
        }
        sqlx::query(
            "UPDATE session_runs
             SET cli_backend = COALESCE($2, cli_backend),
                 cli_session_id = COALESCE($3, cli_session_id),
                 transcript_span = COALESCE($4, transcript_span)
             WHERE id = $1",
        )
        .bind(run_id)
        .bind(cli_backend)
        .bind(cli_session_id)
        .bind(transcript_span)
        .execute(&self.pool)
        .await?;
        Ok(())
    }


    pub async fn other_folder_writer(&self, session: &AgentSession) -> Result<Option<String>> {
        if session.role != "task" || session.working_dir.as_deref().is_none_or(|dir| dir.trim().is_empty()) {
            return Ok(None);
        }
        let last = sqlx::query_as::<_, (Uuid, Uuid, String)>(&format!(
            "SELECT writer.id, writer.session_id, writer.kind FROM session_runs writer
             JOIN agent_sessions held ON held.id = writer.session_id
             JOIN agent_sessions s ON s.id = $1
             WHERE {shares} AND writer.kind IN ('task', 'followup') AND writer.started_at IS NOT NULL
             ORDER BY writer.started_at DESC, writer.id DESC LIMIT 1",
            shares = shares_folder_sql("held", "s")
        ))
        .bind(session.id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(last.filter(|(_, writer, _)| *writer != session.id).map(|(run, writer, kind)| {
            let what = if kind == "followup" { "a follow-up" } else { "a task run" };
            format!("{what} ({}) of another session of this quest ({})", &run.to_string()[..8], &writer.to_string()[..8])
        }))
    }

    pub async fn hold_folder(&self, session: &AgentSession) -> Result<Option<FolderHold>> {
        let held = sqlx::query_as::<_, (Option<Uuid>, String)>(
            "SELECT runner_id, working_dir FROM agent_sessions WHERE id = $1 AND role IN ('task', 'review') AND NULLIF(BTRIM(working_dir), '') IS NOT NULL",
        )
        .bind(session.id)
        .fetch_optional(&self.pool)
        .await?;
        let Some((runner, folder)) = held else {
            return Ok(None);
        };
        let mut conn = <sqlx::PgConnection as sqlx::Connection>::connect_with(&self.pool.connect_options()).await?;
        sqlx::query(&format!("SELECT pg_advisory_lock({})", folder_lock_sql("$1::uuid", "$2::text")))
            .persistent(false)
            .bind(runner)
            .bind(&folder)
            .execute(&mut conn)
            .await?;
        Ok(Some(FolderHold { conn, runner, folder }))
    }

    pub async fn withdraw_queued(&self, run_id: Uuid, by: &str) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        sqlx::query_scalar::<_, Uuid>(
            "SELECT t.id FROM session_runs w
             JOIN agent_sessions s ON s.id = w.session_id
             JOIN agent_tasks t ON t.id = COALESCE(w.task_id, s.task_id)
             WHERE w.id = $1 FOR UPDATE OF t",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        let session = sqlx::query_scalar::<_, Uuid>(
            "SELECT s.id FROM session_runs w JOIN agent_sessions s ON s.id = w.session_id WHERE w.id = $1 FOR UPDATE OF s",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        if session.is_none() {
            return Ok(false);
        }
        let withdrawn = sqlx::query_as::<_, (Option<Uuid>, String)>(
            "UPDATE session_runs SET status = 'cancelled', finished_at = NOW(), waiting_for = NULL, stop_requested_by = $2, error = $3
             WHERE id = $1 AND status = 'queued' AND kind <> 'turn'
             RETURNING runner_id, kind",
        )
        .bind(run_id)
        .bind(by)
        .bind(withdrawn_note(by))
        .fetch_optional(&mut *tx)
        .await?;
        let Some((runner_id, kind)) = withdrawn else {
            return Ok(false);
        };
        sqlx::query(
            "UPDATE session_runs SET carries_on = (
               SELECT prior.id FROM session_runs w
               JOIN agent_sessions s ON s.id = w.session_id AND s.role = 'task' AND s.status <> 'archived'
               JOIN session_runs prior ON prior.session_id = w.session_id AND prior.kind = 'followup'
                 AND prior.status = 'completed' AND prior.finished_at >= w.created_at
               WHERE w.id = $1 AND w.kind = 'followup' AND w.started_at IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM session_runs live
                   WHERE live.session_id = w.session_id AND live.kind = 'followup' AND live.status IN ('queued', 'running'))
                 AND NOT EXISTS (
                   SELECT 1 FROM session_runs later
                   WHERE later.created_at > prior.finished_at AND later.status <> 'cancelled'
                     AND (later.session_id = s.id OR later.session_id IN (SELECT id FROM agent_sessions WHERE parent_session_id = s.id)))
               ORDER BY prior.finished_at DESC LIMIT 1)
             WHERE id = $1",
        )
        .bind(run_id)
        .execute(&mut *tx)
        .await?;
        notify_run_channels(&mut tx, run_id, runner_id).await?;
        let note = withdrawn_note(by);
        if !is_internal_check_kind(&kind) {
            crate::conditional_schedules::cancel_quest_waits_for_run_in(&mut tx, run_id, &note).await?;
        }
        tx.commit().await?;
        if is_internal_check_kind(&kind) {
            self.settle_stopped_check(run_id, &kind, &note).await?;
        }
        crate::withdraw::announce_stopped(&self.pool, &crate::withdraw::StoppedWork { runs: vec![run_id], ..Default::default() }).await;
        Ok(true)
    }

    pub async fn carry_on_candidates(&self, withdrawn: Option<Uuid>, on_device: bool) -> Result<Vec<Uuid>> {
        Ok(sqlx::query_scalar::<_, Uuid>(
            "SELECT w.id FROM session_runs w
             JOIN agent_sessions s ON s.id = w.session_id
             WHERE w.carries_on IS NOT NULL AND ($1::uuid IS NULL OR w.id = $1) AND (s.runner_id IS NOT NULL) = $2
             ORDER BY w.finished_at, w.id",
        )
        .bind(withdrawn)
        .bind(on_device)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn claim_carry_on(&self, withdrawn: Uuid, on_device: bool) -> Result<Option<CarryOn>> {
        let mut conn = <sqlx::PgConnection as sqlx::Connection>::connect_with(&self.pool.connect_options()).await?;
        let locked = sqlx::query_scalar::<_, bool>("SELECT pg_try_advisory_lock(hashtextextended('loka-carry-on:' || $1::text, 0))")
            .bind(withdrawn)
            .fetch_one(&mut conn)
            .await?;
        if !locked {
            sqlx::Connection::close(conn).await?;
            return Ok(None);
        }
        let prior = sqlx::query_scalar::<_, Uuid>(
            "SELECT w.carries_on FROM session_runs w
             JOIN agent_sessions s ON s.id = w.session_id
             WHERE w.id = $1 AND w.carries_on IS NOT NULL AND (s.runner_id IS NOT NULL) = $2
               AND (NOT $2 OR NOT EXISTS (
                 SELECT 1 FROM runner_leases l WHERE l.run_id = w.carries_on AND l.status IN ('active', 'finishing')))",
        )
        .bind(withdrawn)
        .bind(on_device)
        .fetch_optional(&mut conn)
        .await?;
        let Some(prior) = prior else {
            sqlx::Connection::close(conn).await?;
            return Ok(None);
        };
        Ok(Some(CarryOn { conn, withdrawn, prior }))
    }

}
