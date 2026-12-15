#[allow(unused_imports)]
use super::*;

impl WorldStore {
    pub async fn nudge_missing(&self, run_id: Uuid, session_id: Uuid, required: Required) -> Result<Nudge> {
        self.nudge_missing_with(run_id, session_id, required, None, false).await
    }

    pub async fn nudge_single_prework(&self, run_id: Uuid, session_id: Uuid, prompt: &str) -> Result<Nudge> {
        self.nudge_missing_with(run_id, session_id, Required::Report, Some(prompt), true).await
    }

    async fn nudge_missing_with(
        &self,
        run_id: Uuid,
        session_id: Uuid,
        required: Required,
        prompt_override: Option<&str>,
        single_prework: bool,
    ) -> Result<Nudge> {
        let (role, kinds, kind, reminders, activity) = match required {
            Required::Report => ("task", &["task", "followup"][..], "followup", &[REPORT_NUDGE, REPORT_NUDGE_LAST][..], "Writing up the report"),
            Required::Verdict => ("review", &["review"][..], "review", &[VERDICT_NUDGE][..], "Waiting for the review verdict"),
        };
        let mut tx = self.pool.begin().await?;
        let quest = sqlx::query_scalar::<_, Option<Uuid>>(
            "SELECT task_id FROM agent_sessions WHERE id = $1 AND asked_by->>'manual' IS DISTINCT FROM 'true'",
        )
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten();
        if let Some(quest) = quest {
            if quest_held_in(&mut tx, quest).await? {
                return Ok(Nudge::Open);
            }
        }
        let session = sqlx::query_as::<_, (Uuid, Option<Uuid>, Option<String>)>(
            "SELECT agent_id, task_id, cli_session_id FROM agent_sessions WHERE id = $1 AND role = $2 FOR UPDATE",
        )
        .bind(session_id)
        .bind(role)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((agent_id, task_id, Some(_))) = session else {
            return Ok(Nudge::Exhausted);
        };
        if let Some(task_id) = task_id {
            if let Some(breach) = crate::quests::quest_cap_breached_in(&mut tx, task_id).await? {
                crate::quests::record_quest_cap_handoff_in(&mut tx, task_id, agent_id, "sending another reminder", &breach).await?;
                tx.commit().await?;
                return Ok(Nudge::Exhausted);
            }
        }
        if single_prework && !crate::quests::owns_single_prework_in(&mut tx, session_id, run_id).await? {
            return Ok(Nudge::Open);
        }
        let (open, sent) = sqlx::query_as::<_, (i64, i64)>(
            "SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'running') AND id <> $4),
                    COUNT(*) FILTER (WHERE nudge = $3 AND retry_cause IS NULL
                                       AND created_at >= COALESCE((SELECT MAX(created_at) FROM session_runs
                                                                   WHERE session_id = $1 AND kind = ANY($2) AND nudge IS NULL),
                                                                 '-infinity'))
             FROM session_runs WHERE session_id = $1 AND kind = ANY($2)",
        )
        .bind(session_id)
        .bind(kinds)
        .bind(required.nudge())
        .bind(run_id)
        .fetch_one(&mut *tx)
        .await?;
        if open > 0 {
            return Ok(Nudge::Open);
        }
        let Some(reminder) = usize::try_from(sent).ok().and_then(|sent| reminders.get(sent)) else {
            return Ok(Nudge::Exhausted);
        };
        let prompt = prompt_override.unwrap_or(reminder);
        let nudge = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, timeout_secs, activity, nudge)
             VALUES ($1, $2, $3, $4, 'queued', $5, 3600, $6, $7)
             RETURNING id",
        )
        .bind(session_id)
        .bind(agent_id)
        .bind(task_id)
        .bind(kind)
        .bind(prompt)
        .bind(activity)
        .bind(required.nudge())
        .fetch_one(&mut *tx)
        .await?;
        if required == Required::Verdict {
            sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
                .bind(session_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(Nudge::Queued(nudge))
    }

    pub async fn run_nudge(&self, run_id: Uuid) -> Result<Option<Required>> {
        let nudge = sqlx::query_scalar::<_, Option<String>>("SELECT nudge FROM session_runs WHERE id = $1")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten();
        Ok(match nudge.as_deref() {
            Some("report") => Some(Required::Report),
            Some("verdict") => Some(Required::Verdict),
            _ => None,
        })
    }

    pub async fn fail_missing(&self, run_id: Uuid, required: Required, output: &str) -> Result<crate::run_causes::Diagnosis> {
        let kind = sqlx::query_scalar::<_, String>("SELECT kind FROM session_runs WHERE id = $1")
            .bind(run_id)
            .fetch_one(&self.pool)
            .await?;
        let mut diagnosis = self.record_run_end(run_id, &kind, None, output, false).await?;
        diagnosis.cause = required.cause();
        diagnosis.reason = required.missed().to_string();
        let mut tx = self.pool.begin().await?;
        fail_completed_run_in(&mut tx, run_id, &kind, required.missed(), &diagnosis).await?;
        tx.commit().await?;
        Ok(diagnosis)
    }

    pub async fn settle_missing(&self, run_id: Uuid, session_id: Uuid, required: Required, output: &str) -> Result<Nudge> {
        let nudge = self.nudge_missing(run_id, session_id, required).await?;
        if nudge.handled() {
            self.announce_completed(run_id).await?;
        } else {
            self.fail_missing(run_id, required, output).await?;
        }
        Ok(nudge)
    }

    pub async fn announce_completed(&self, run_id: Uuid) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        let run = sqlx::query_as::<_, (Uuid, Uuid, Option<Uuid>, f64)>(
            "SELECT agent_id, session_id, task_id, cost_usd FROM session_runs WHERE id = $1 AND status = 'completed' FOR UPDATE",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((agent_id, session_id, task_id, cost_usd)) = run else {
            return Ok(false);
        };
        if run_end_announced(&mut tx, run_id).await? {
            return Ok(false);
        }
        let event = NewEvent::new("run.completed")
            .agent(agent_id)
            .session(session_id)
            .run(run_id)
            .task(task_id)
            .payload(json!({ "cost_usd": cost_usd }));
        emit_in(&mut tx, &event, None).await?;
        tx.commit().await?;
        Ok(true)
    }

    pub async fn record_run_end(
        &self,
        run_id: Uuid,
        kind: &str,
        error: Option<&str>,
        output: &str,
        timed_out: bool,
    ) -> Result<crate::run_causes::Diagnosis> {
        let (task_id, duration_secs, turns) = sqlx::query_as::<_, (Option<Uuid>, i64, i64)>(
            "SELECT task_id,
                    COALESCE(EXTRACT(EPOCH FROM COALESCE(finished_at, NOW()) - COALESCE(started_at, created_at)), 0)::bigint,
                    (SELECT COUNT(*) FROM session_run_events e
                      WHERE e.run_id = r.id AND e.kind IN ('text', 'tool') AND e.body NOT LIKE $2)
             FROM session_runs r WHERE id = $1",
        )
        .bind(run_id)
        .bind(SESSION_STARTED_LIKE)
        .fetch_one(&self.pool)
        .await?;
        let mut last = sqlx::query_scalar::<_, String>(
            "SELECT body FROM session_run_events WHERE run_id = $1 AND kind IN ('text', 'error', 'result') AND body NOT LIKE $2
             ORDER BY id DESC LIMIT 3",
        )
        .bind(run_id)
        .bind(SESSION_STARTED_LIKE)
        .fetch_all(&self.pool)
        .await?;
        last.reverse();
        let mut diagnosis = crate::run_causes::diagnose(&crate::run_causes::RunEnd { kind, error, output, turns, timed_out });
        diagnosis.duration_secs = duration_secs;
        let mut parts: Vec<&str> = Vec::new();
        match error.map(|e| e.split(crate::cli_errors::FRIENDLY_MARK).last().unwrap_or(e)) {
            Some(error) => {
                parts.extend(last.iter().map(String::as_str));
                parts.push(error);
            }
            None if !output.trim().is_empty() => parts.push(output),
            None => parts.extend(last.iter().map(String::as_str)),
        }
        diagnosis.tail = crate::run_causes::tail_text(&parts);
        if let Some(task_id) = task_id {
            diagnosis.auto_retried = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM session_runs WHERE task_id = $1 AND retry_cause = $2)",
            )
            .bind(task_id)
            .bind(diagnosis.cause.as_str())
            .fetch_one(&self.pool)
            .await?;
        }
        sqlx::query("UPDATE session_runs SET cause = $2, diagnosis = $3 WHERE id = $1")
            .bind(run_id)
            .bind(diagnosis.cause.as_str())
            .bind(serde_json::to_value(&diagnosis)?)
            .execute(&self.pool)
            .await?;
        Ok(diagnosis)
    }

    pub async fn auto_retry(&self, run_id: Uuid, diagnosis: &crate::run_causes::Diagnosis) -> Result<Option<Uuid>> {
        if diagnosis.overflowed() {
            return self.recover_overflow(run_id, true).await;
        }
        if diagnosis.lost_session() {
            return Ok(match self.start_over_lost_session(run_id).await? {
                crate::context::StartOver::Retried(id) => Some(id),
                _ => None,
            });
        }
        if !diagnosis.transient() || diagnosis.auto_retried {
            return Ok(None);
        }
        let mut tx = self.pool.begin().await?;
        let run = sqlx::query_as::<_, (Uuid, Uuid, Option<Uuid>, String, String, Option<Uuid>)>(
            "SELECT session_id, agent_id, task_id, kind, prompt, fork_from FROM session_runs WHERE id = $1",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((session_id, agent_id, Some(task_id), kind, prompt, fork_from)) = run else {
            return Ok(None);
        };
        if !matches!(kind.as_str(), "task" | "followup" | "review") {
            return Ok(None);
        }
        lock_quest(&mut tx, task_id).await?;
        let status = sqlx::query_as::<_, (String, bool)>(&format!(
            "SELECT t.status, {QUEST_HELD} FROM agent_tasks t WHERE t.id = $1"
        ))
        .bind(task_id)
        .fetch_optional(&mut *tx)
        .await?;
        if !status.is_some_and(|(status, held)| !held && !matches!(status.as_str(), "cancelled" | "done")) {
            return Ok(None);
        }
        let update = diagnosis.for_update();
        if !update {
            if let Some(breach) = crate::quests::quest_cap_breached_in(&mut tx, task_id).await? {
                crate::quests::record_quest_cap_handoff_in(&mut tx, task_id, agent_id, "retrying after a hiccup", &breach).await?;
                tx.commit().await?;
                return Ok(None);
            }
        }
        let retried = !update
            && sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM session_runs WHERE task_id = $1 AND retry_cause = $2)",
            )
            .bind(task_id)
            .bind(diagnosis.cause.as_str())
            .fetch_one(&mut *tx)
            .await?;
        if retried {
            return Ok(None);
        }
        let session = sqlx::query_as::<_, (String, Option<String>, Option<String>, Option<Value>)>(
            "SELECT status, cli_session_id, plan_state, asked_by FROM agent_sessions WHERE id = $1 FOR UPDATE",
        )
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((session_status, cli_session_id, plan_state, asked_by)) = session else {
            return Ok(None);
        };
        if session_status == "archived" {
            return Ok(None);
        }
        let resume = diagnosis.cause == crate::run_causes::Cause::CliError
            && kind != "review"
            && cli_session_id.is_some();
        let source_is_task = kind == "task";
        let (kind, prompt, fork_from) = if resume {
            let prompt = if update { crate::run_causes::RESUME_AFTER_UPDATE } else { crate::run_causes::RESUME_AFTER_ERROR };
            ("followup".to_string(), prompt.to_string(), None)
        } else {
            (kind, prompt, fork_from)
        };
        let answer_prework = crate::quests::single_prework_phase(asked_by.as_ref()).is_some()
            && sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM agent_messages WHERE run_id = $1 AND meta ? 'answers')")
                .bind(run_id)
                .fetch_one(&mut *tx)
                .await?;
        let retry_prework = crate::quests::single_prework_phase(asked_by.as_ref()).is_some()
            && (source_is_task
                || plan_state.as_deref() == Some("planning")
                || answer_prework
                || crate::quests::single_prework_retry(asked_by.as_ref(), run_id));
        let id = clone_run(
            &mut tx,
            run_id,
            RunClone {
                kind: Some(&kind),
                fork_from,
                prompt: &prompt,
                activity: Some(if update { "Picking up after the update" } else { "Trying again after a hiccup" }),
                retry_cause: Some(if update { "update" } else { diagnosis.cause.as_str() }),
                not_before: Some(diagnosis.retry_at(Utc::now())),
                retry: !update,
            },
        )
        .await?
        .id;
        if retry_prework {
            sqlx::query(
                "UPDATE agent_sessions
                 SET asked_by = jsonb_set(asked_by, '{before_big_work_retry}', to_jsonb($2::text)), updated_at = NOW()
                 WHERE id = $1 AND asked_by->>'before_big_work_phase' IN ('pending', 'planning')",
            )
            .bind(session_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        transfer_retry_clarification_resources(&mut tx, run_id, id).await?;
        sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
            .bind(session_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let retry_at = diagnosis.retry_at(Utc::now());
        let mut payload = json!({
            "task_id": task_id,
            "session_id": session_id,
            "failed_run_id": run_id,
            "retry_run_id": id,
            "retry_at": retry_at,
            "quiet": true,
        });
        diagnosis.merge_into(&mut payload);
        self.emit(
            NewEvent::new("run.retrying").agent(agent_id).session(session_id).run(id).task(Some(task_id)).payload(payload),
            None,
        )
        .await?;
        Ok(Some(id))
    }

    pub async fn recover_checkpointed_run(
        &self,
        run_id: Uuid,
        error: &str,
        timed_out: bool,
        diagnosis: Option<&crate::run_causes::Diagnosis>,
    ) -> Result<CheckpointRecovery> {
        if timed_out {
            return Ok(CheckpointRecovery::NotApplicable);
        }
        let mut tx = self.pool.begin().await?;
        let run = sqlx::query_as::<_, (Uuid, Uuid, Option<Uuid>, String, Option<String>, Option<Uuid>)>(
            "SELECT session_id, agent_id, task_id, kind, checkpoint, retried_as
             FROM session_runs WHERE id = $1 FOR UPDATE",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((session_id, agent_id, task_id, kind, raw_checkpoint, retried_as)) = run else {
            return Ok(CheckpointRecovery::NotApplicable);
        };
        if !matches!(kind.as_str(), "task" | "followup" | "review" | "direct" | "quick") {
            return Ok(CheckpointRecovery::NotApplicable);
        }
        let Some(cp) = raw_checkpoint.as_deref().and_then(crate::runners::RunCheckpoint::parse) else {
            return Ok(CheckpointRecovery::NotApplicable);
        };
        if !cp.has_resumable_session() || !crate::run_causes::is_recoverable_interruption(error, &cp) {
            return Ok(CheckpointRecovery::NotApplicable);
        }
        let Some(saved_cli_session_id) = cp.cli_session_id.as_deref() else {
            return Ok(CheckpointRecovery::NotApplicable);
        };
        if let Some(existing) = retried_as {
            return Ok(CheckpointRecovery::Scheduled(existing));
        }
        let update = crate::run_causes::update_pause(error);
        if let Some(task_id) = task_id {
            lock_quest(&mut tx, task_id).await?;
            let status = sqlx::query_as::<_, (String, bool)>(&format!(
                "SELECT t.status, {QUEST_HELD} FROM agent_tasks t WHERE t.id = $1"
            ))
            .bind(task_id)
            .fetch_optional(&mut *tx)
            .await?;
            if !status.is_some_and(|(status, held)| !held && !matches!(status.as_str(), "cancelled" | "done")) {
                return Ok(CheckpointRecovery::NotApplicable);
            }
            if !update {
                if let Some(breach) = crate::quests::quest_cap_breached_in(&mut tx, task_id).await? {
                    crate::quests::record_quest_cap_handoff_in(&mut tx, task_id, agent_id, "resuming from checkpoint", &breach).await?;
                    tx.commit().await?;
                    return Ok(CheckpointRecovery::Exhausted);
                }
            }
        }
        let session = sqlx::query_as::<_, (String, Option<String>, Option<String>, Option<String>, Option<Value>)>(
            "SELECT status, cli_session_id, working_dir, plan_state, asked_by
             FROM agent_sessions WHERE id = $1 FOR UPDATE",
        )
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((session_status, _existing_cli_id, working_dir, plan_state, asked_by)) = session else {
            return Ok(CheckpointRecovery::NotApplicable);
        };
        if session_status == "archived" {
            return Ok(CheckpointRecovery::NotApplicable);
        }
        if let Some(dir) = working_dir.as_deref().filter(|dir| !dir.is_empty()) {
            if dir != cp.workspace_key {
                return Ok(CheckpointRecovery::NotApplicable);
            }
        }
        sqlx::query(
            "UPDATE agent_sessions
             SET cli_session_id = COALESCE($2, cli_session_id), updated_at = NOW()
             WHERE id = $1",
        )
        .bind(session_id)
        .bind(saved_cli_session_id)
        .execute(&mut *tx)
        .await?;
        let already_active: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM session_runs
             WHERE session_id = $1 AND id <> $2 AND status IN ('queued', 'running')
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(session_id)
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(existing) = already_active {
            tx.commit().await?;
            return Ok(CheckpointRecovery::Scheduled(existing));
        }
        let prior_recoveries: i64 = if update {
            0
        } else {
            sqlx::query_scalar(
                "SELECT COUNT(*) FROM session_runs
                 WHERE session_id = $1 AND retry_cause = $2
                   AND (created_at, id) > COALESCE(
                     (SELECT (created_at, id) FROM session_runs
                      WHERE session_id = $1 AND status = 'completed'
                      ORDER BY created_at DESC, id DESC LIMIT 1),
                     ('-infinity'::timestamptz, '00000000-0000-0000-0000-000000000000'::uuid)
                   )",
            )
            .bind(session_id)
            .bind(crate::runners::CHECKPOINT_RECOVERY_CAUSE)
            .fetch_one(&mut *tx)
            .await?
        };
        if !update && prior_recoveries >= crate::runners::MAX_CHECKPOINT_RECOVERIES {
            tx.commit().await?;
            return Ok(CheckpointRecovery::Exhausted);
        }
        let source_is_task = kind == "task";
        let next_kind = if source_is_task { Some("followup") } else { None };
        let prompt = crate::run_causes::checkpoint_recovery_prompt(&kind, update, &cp);
        let answer_prework = task_id.is_some()
            && crate::quests::single_prework_phase(asked_by.as_ref()).is_some()
            && sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM agent_messages WHERE run_id = $1 AND meta ? 'answers')")
                .bind(run_id)
                .fetch_one(&mut *tx)
                .await?;
        let retry_prework = task_id.is_some()
            && crate::quests::single_prework_phase(asked_by.as_ref()).is_some()
            && (source_is_task
                || plan_state.as_deref() == Some("planning")
                || answer_prework
                || crate::quests::single_prework_retry(asked_by.as_ref(), run_id));
        let cloned = clone_run(
            &mut tx,
            run_id,
            RunClone {
                kind: next_kind,
                fork_from: None,
                prompt: &prompt,
                activity: Some(if update { "Picking up after the update" } else { "Resuming from checkpoint" }),
                retry_cause: Some(if update { "update" } else { crate::runners::CHECKPOINT_RECOVERY_CAUSE }),
                not_before: None,
                retry: !update,
            },
        )
        .await?;
        if retry_prework {
            sqlx::query(
                "UPDATE agent_sessions
                 SET asked_by = jsonb_set(asked_by, '{before_big_work_retry}', to_jsonb($2::text)), updated_at = NOW()
                 WHERE id = $1 AND asked_by->>'before_big_work_phase' IN ('pending', 'planning')",
            )
            .bind(session_id)
            .bind(cloned.id)
            .execute(&mut *tx)
            .await?;
        }
        if task_id.is_some() {
            transfer_retry_clarification_resources(&mut tx, run_id, cloned.id).await?;
        }
        sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
            .bind(session_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let mut payload = json!({
            "task_id": task_id,
            "session_id": session_id,
            "failed_run_id": run_id,
            "retry_run_id": cloned.id,
            "retry_at": Utc::now(),
            "checkpoint_recovery": true,
            "recovery_attempt": prior_recoveries + 1,
            "max_recoveries": crate::runners::MAX_CHECKPOINT_RECOVERIES,
            "quiet": true,
        });
        if let Some(diagnosis) = diagnosis {
            diagnosis.merge_into(&mut payload);
        }
        self.emit(
            NewEvent::new("run.retrying")
                .agent(agent_id)
                .session(session_id)
                .run(cloned.id)
                .task(task_id)
                .payload(payload),
            None,
        )
        .await?;
        Ok(CheckpointRecovery::Scheduled(cloned.id))
    }

    pub async fn disk_waiting(&self, by: DiskWaitKey, ids: &[Uuid]) -> Result<std::collections::HashSet<Uuid>> {
        if ids.is_empty() {
            return Ok(Default::default());
        }
        let column = match by {
            DiskWaitKey::Run => "id",
            DiskWaitKey::Session => "session_id",
            DiskWaitKey::Quest => "task_id",
        };
        let waiting = sqlx::query_scalar::<_, Uuid>(&format!(
            "SELECT DISTINCT {column} FROM session_runs WHERE {column} = ANY($1) AND status = 'queued' AND waiting_for = 'disk'"
        ))
        .bind(ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(waiting.into_iter().collect())
    }

    pub async fn resume_disk_stranded(&self) -> Result<Vec<Uuid>> {
        let mut tx = self.pool.begin().await?;
        let runs = sqlx::query_as::<_, (Uuid, Uuid, Uuid, Option<Uuid>, String)>(
            "UPDATE session_runs r SET status = 'queued', waiting_for = 'disk', error = NULL, cause = NULL, diagnosis = NULL,
               finished_at = NULL, claimed_by = NULL, started_at = NULL, heartbeat_at = NULL, lease_expires_at = NULL
             FROM agent_tasks t, agent_profiles a
             WHERE r.status = 'failed' AND r.kind = ANY($1) AND r.runner_id IS NOT NULL
               AND r.diagnosis->>'failure' = 'disk_full' AND r.diagnosis->>'stage' = 'start'
               AND COALESCE((r.diagnosis->>'turns')::bigint, 0) = 0
               AND NOT EXISTS (SELECT 1 FROM session_run_events e WHERE e.run_id = r.id AND e.kind IN ('text', 'tool') AND e.body NOT LIKE $2)
               AND r.finished_at > NOW() - INTERVAL '3 days'
               AND t.id = r.task_id AND t.status = 'failed'
               AND a.id = r.agent_id AND a.paused_reason IS NULL
               AND NOT EXISTS (SELECT 1 FROM session_runs n WHERE n.session_id = r.session_id AND (n.created_at, n.id) > (r.created_at, r.id))
               AND NOT EXISTS (SELECT 1 FROM session_runs live WHERE live.task_id = r.task_id AND live.status IN ('queued', 'running'))
             RETURNING r.id, r.session_id, r.agent_id, r.task_id, r.kind",
        )
        .bind(crate::runners::WORK_RUN_KINDS.map(String::from).to_vec())
        .bind(SESSION_STARTED_LIKE)
        .fetch_all(&mut *tx)
        .await?;
        for (run_id, session_id, agent_id, task_id, kind) in &runs {
            sqlx::query(
                "UPDATE agent_sessions SET status = 'active', updated_at = NOW()
                 WHERE status = 'failed' AND role IN ('task', 'review') AND attempt_state IS NULL
                   AND (id = $1 OR id = (SELECT parent_session_id FROM agent_sessions WHERE id = $1))",
            )
            .bind(session_id)
            .execute(&mut *tx)
            .await?;
            reopen_quest(&mut tx, *task_id).await?;
            emit_in(
                &mut tx,
                &NewEvent::new("run.waiting").agent(*agent_id).session(*session_id).run(*run_id).task(*task_id).payload(json!({
                    "waiting": true,
                    "reason": "disk",
                    "run_kind": kind,
                    "task_id": task_id,
                    "quiet": true,
                })),
                None,
            )
            .await?;
        }
        tx.commit().await?;
        Ok(runs.into_iter().map(|run| run.0).collect())
    }

    pub async fn run_diagnosis(&self, run_id: Uuid) -> Result<Option<crate::run_causes::Diagnosis>> {
        let value = sqlx::query_scalar::<_, Option<Value>>("SELECT diagnosis FROM session_runs WHERE id = $1")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten();
        Ok(value.and_then(|value| serde_json::from_value(value).ok()))
    }

    pub async fn latest_diagnosis(&self, session_id: Uuid) -> Result<Option<crate::run_causes::Diagnosis>> {
        let value = sqlx::query_scalar::<_, Option<Value>>(
            "SELECT r.diagnosis FROM session_runs r JOIN agent_sessions s ON s.id = r.session_id
             WHERE (r.session_id = $1 OR s.parent_session_id = $1)
               AND r.kind IN ('task', 'followup', 'review', 'publish')
               AND r.status NOT IN ('queued', 'running')
             ORDER BY r.created_at DESC, r.id DESC LIMIT 1",
        )
        .bind(session_id)
        .fetch_optional(&self.pool)
        .await?
        .flatten();
        Ok(value.and_then(|value| serde_json::from_value(value).ok()))
    }

    pub async fn tidy_failed_turns(&self, agent_id: Option<Uuid>, older_than_hours: i64) -> Result<u64> {
        Ok(sqlx::query(
            "DELETE FROM session_runs r
             USING agent_sessions s
             WHERE s.id = r.session_id AND s.role = 'main' AND r.kind = 'turn'
               AND r.status IN ('failed', 'timed_out')
               AND ($1::uuid IS NULL OR r.agent_id = $1)
               AND r.created_at < NOW() - make_interval(hours => $2::int)
               AND COALESCE(r.input_tokens, 0) + COALESCE(r.cached_input_tokens, 0) + COALESCE(r.output_tokens, 0) = 0
               AND COALESCE(r.cost_usd, 0) = 0
               AND NULLIF(BTRIM(COALESCE(r.output, '')), '') IS NULL
               AND EXISTS (
                 SELECT 1 FROM session_runs newer
                 WHERE newer.session_id = r.session_id AND newer.created_at > r.created_at
               )",
        )
        .bind(agent_id)
        .bind(older_than_hours as i32)
        .execute(&self.pool)
        .await?
        .rows_affected())
    }

    pub async fn record_approved_actions(&self, run_id: Uuid, actions: &[String]) -> Result<()> {
        sqlx::query("UPDATE session_runs SET approved_actions = $2 WHERE id = $1")
            .bind(run_id)
            .bind(json!(actions))
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn pending_steers(&self, session_id: Uuid) -> Result<Vec<PendingSteer>> {
        let rows = sqlx::query_as::<_, (Uuid, String, String, bool)>(
            "SELECT id, kind, prompt, interrupt FROM session_runs
             WHERE session_id = $1 AND kind IN ('followup', 'direct') AND status = 'queued'
               AND NOT EXISTS (
                 SELECT 1 FROM runner_run_inbox x JOIN agent_inbox i ON i.id = x.inbox_id
                 WHERE x.run_id = session_runs.id AND i.payload ? 'clarification_continuation'
               )
             ORDER BY created_at, id",
        )
        .bind(session_id)
        .fetch_all(&self.pool)
        .await?;
        if rows.is_empty() || !self.approvals_unchanged(session_id).await? {
            return Ok(Vec::new());
        }
        let ids: Vec<Uuid> = rows.iter().map(|(id, _, _, _)| *id).collect();
        sqlx::query(
            "UPDATE session_runs SET heartbeat_at = COALESCE(heartbeat_at, NOW())
             WHERE id = ANY($1) AND status = 'queued'",
        )
        .bind(&ids)
        .execute(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(id, kind, prompt, interrupt)| PendingSteer {
                id,
                text: if kind == "direct" { direct_steer_text(&prompt) } else { steer_text(&prompt) },
                interrupt,
            })
            .collect())
    }

    pub async fn sync_queued_task_prompts(
        &self,
        task_id: Uuid,
        title: &str,
        description: Option<&str>,
    ) -> Result<u64> {
        let mut tx = self.pool.begin().await?;
        let rows = sqlx::query_as::<_, (Uuid, String, Option<Value>)>(
            "SELECT id, prompt, request FROM session_runs
             WHERE task_id = $1 AND kind = 'task' AND status = 'queued'
             FOR UPDATE",
        )
        .bind(task_id)
        .fetch_all(&mut *tx)
        .await?;
        let mut updated = 0u64;
        for (run_id, prompt, request) in rows {
            let next_prompt = crate::quests::refresh_task_prompt(&prompt, title, description);
            let next_request = crate::run_request::RunRequest::from_value(request.as_ref())
                .with_description(description)
                .value();
            if let Some(next_prompt) = next_prompt {
                sqlx::query("UPDATE session_runs SET prompt = $2, request = $3 WHERE id = $1 AND status = 'queued'")
                    .bind(run_id)
                    .bind(next_prompt)
                    .bind(next_request)
                    .execute(&mut *tx)
                    .await?;
                updated += 1;
            }
        }
        tx.commit().await?;
        Ok(updated)
    }

    pub async fn run_allows_elevated_approvals(
        &self,
        agent: &WorldAgent,
        task_id: Option<Uuid>,
        session_asked_by: Option<&Value>,
    ) -> bool {
        let prework = session_asked_by
            .and_then(|asked| asked.get("best_of_prework"))
            .and_then(Value::as_bool)
            == Some(true);
        if prework || agent.approval_mode == "read_only" {
            return false;
        }
        if let Some(task_id) = task_id {
            let empty_keys = crate::environment::AgentKeys::default();
            let empty_mcps = std::collections::BTreeSet::new();
            match self.narrow_task_capabilities(task_id, agent, &empty_keys, &empty_mcps).await {
                Ok(caps) => caps.approval_mode != "read_only",
                Err(_) => false,
            }
        } else {
            true
        }
    }

    pub async fn live_approved_actions_for_run(&self, run_id: Uuid) -> Result<Option<Vec<String>>> {
        let row = sqlx::query_as::<_, (Uuid, String, Option<Uuid>, String, Option<Value>, Option<String>, Option<String>)>(
            "SELECT r.agent_id, r.kind, r.task_id, r.prompt, s.asked_by, t.repo, t.description
             FROM session_runs r
             JOIN agent_sessions s ON s.id = r.session_id
             LEFT JOIN agent_tasks t ON t.id = r.task_id
             WHERE r.id = $1",
        )
        .bind(run_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some((agent_id, kind, task_id, prompt, asked_by, repo, description)) = row else {
            return Ok(None);
        };
        let Some(agent) = self.get_agent(agent_id).await? else {
            return Ok(None);
        };
        if !self.run_allows_elevated_approvals(&agent, task_id, asked_by.as_ref()).await {
            return Ok(Some(Vec::new()));
        }
        let team_contexts = self.teams_of_agent(agent_id).await?;
        let teams: Vec<Uuid> = team_contexts.iter().map(|context| context.team.id).collect();
        let team_names: Vec<&str> = team_contexts.iter().map(|context| context.team.name.as_str()).collect();
        let domains = active_rule_domains(&agent.tags, &agent.slug, &team_names, repo.as_deref());
        let rkind = match kind.as_str() {
            "review" | "quick" | "direct" => kind.as_str(),
            _ => "task",
        };
        let place = RulePlace { agent: agent_id, teams: &teams, repo: repo.as_deref(), kind: Some(rkind), domains: &domains };
        let rules = rules_reaching(self.rules_for(agent.owner_user_id, agent.org_id).await?, &place);
        let combined_brief = match description.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(desc) if !prompt.trim().is_empty() => format!("{desc}\n{prompt}"),
            Some(desc) => desc.to_string(),
            None => prompt,
        };
        let brief = (!combined_brief.trim().is_empty()).then_some(combined_brief.as_str());
        Ok(Some(crate::approvals::from_rules_with_brief(&rules, brief).actions))
    }

    async fn approvals_unchanged(&self, session_id: Uuid) -> Result<bool> {
        let launched = sqlx::query_as::<_, (Uuid, Value)>(
            "SELECT r.id, r.approved_actions
             FROM session_runs r
             WHERE r.session_id = $1 AND r.status = 'running' AND r.approved_actions IS NOT NULL
             ORDER BY r.started_at DESC NULLS LAST LIMIT 1",
        )
        .bind(session_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some((run_id, launched)) = launched else {
            return Ok(true);
        };
        let Some(current) = self.live_approved_actions_for_run(run_id).await? else {
            return Ok(true);
        };
        Ok(serde_json::from_value::<Vec<String>>(launched).ok() == Some(current))
    }

    pub async fn should_compact(&self, session_id: Uuid, run_id: Uuid, used: i64, limit: i64) -> Result<bool> {
        self.compaction_due(session_id, run_id, used, limit, "compact_floor").await
    }

    pub async fn should_auto_compact(&self, session_id: Uuid, run_id: Uuid, used: i64, limit: i64) -> Result<bool> {
        self.compaction_due(session_id, run_id, used, limit, "auto_compact_floor").await
    }

    pub async fn clear_auto_compact_floor(&self, agent_id: Uuid) -> Result<()> {
        sqlx::query("UPDATE agent_sessions SET auto_compact_floor = NULL WHERE agent_id = $1 AND auto_compact_floor IS NOT NULL")
            .bind(agent_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn compaction_due(&self, session_id: Uuid, run_id: Uuid, used: i64, limit: i64, floor_column: &'static str) -> Result<bool> {
        let after_compaction: bool = sqlx::query_scalar(
            "SELECT COALESCE((SELECT prompt = $3 FROM session_runs
               WHERE session_id = $1 AND id <> $2 AND status = 'completed' AND kind = 'turn'
               ORDER BY created_at DESC, id DESC LIMIT 1), false)",
        )
        .bind(session_id)
        .bind(run_id)
        .bind(COMPACT_PROMPT)
        .fetch_one(&self.pool)
        .await?;
        if after_compaction {
            let floor = (used > limit).then_some(used.min(i32::MAX as i64) as i32);
            sqlx::query(&format!("UPDATE agent_sessions SET {floor_column} = $2 WHERE id = $1"))
                .bind(session_id)
                .bind(floor)
                .execute(&self.pool)
                .await?;
            if floor.is_some() {
                tracing::info!(session = %session_id, tokens = used, limit, "Compaction could not get under the limit, compacting again only after the context grows");
                return Ok(false);
            }
        }
        let floor: Option<i32> = sqlx::query_scalar(&format!("SELECT {floor_column} FROM agent_sessions WHERE id = $1"))
            .bind(session_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten();
        Ok(used > compact_limit(limit, floor.map(i64::from)))
    }

    pub async fn mark_steered(&self, followup_id: Uuid, into_run: Uuid) -> Result<bool> {
        Ok(!self.mark_steered_many(&[followup_id], into_run).await?.is_empty())
    }

    pub async fn mark_steered_many(&self, followup_ids: &[Uuid], into_run: Uuid) -> Result<Vec<Uuid>> {
        if followup_ids.is_empty() {
            return Ok(Vec::new());
        }
        Ok(sqlx::query_scalar(
            "UPDATE session_runs f
             SET status = 'completed', steered_into = r.id, started_at = NOW(), finished_at = NOW(),
                 output = 'Delivered into the running work.'
             FROM session_runs r
             WHERE f.id = ANY($1) AND f.kind IN ('followup', 'direct') AND f.status = 'queued'
               AND r.id = $2 AND r.session_id = f.session_id AND r.status = 'running'
               AND NOT EXISTS (
                 SELECT 1 FROM runner_run_inbox x JOIN agent_inbox i ON i.id = x.inbox_id
                 WHERE x.run_id = f.id AND i.payload ? 'clarification_continuation'
               )
             RETURNING f.id",
        )
        .bind(followup_ids)
        .bind(into_run)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn request_stop(&self, run_id: Uuid, by: &str) -> Result<Option<bool>> {
        let mut tx = self.pool.begin().await?;
        let Some((on_runner, kind)) = sqlx::query_as::<_, (bool, String)>(
            "UPDATE session_runs SET stop_requested_by = $2
             WHERE id = $1 AND status = 'running'
             RETURNING lease_id IS NOT NULL, kind",
        )
        .bind(run_id)
        .bind(by)
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(None);
        };
        if !super::is_internal_check_kind(&kind) {
            crate::conditional_schedules::cancel_quest_waits_for_run_in(&mut tx, run_id, &format!("Stopped by {by}")).await?;
        }
        sqlx::query("SELECT pg_notify('session_runs', $1)")
            .bind(run_id.to_string())
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(Some(on_runner))
    }

    pub async fn stop_requested(&self, run_id: Uuid) -> Result<Option<String>> {
        Ok(sqlx::query_scalar::<_, Option<String>>("SELECT stop_requested_by FROM session_runs WHERE id = $1")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten())
    }

    pub async fn stop_runner_run(&self, run_id: Uuid, error: &str) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query_as::<_, (Option<Uuid>, String)>(
            "UPDATE session_runs SET status = 'failed', error = $2, finished_at = NOW(), waiting_for = NULL
             WHERE id = $1 AND status = 'running' AND lease_id IS NOT NULL
             RETURNING runner_id, kind",
        )
        .bind(run_id)
        .bind(error)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((runner_id, kind)) = row else {
            tx.rollback().await?;
            return Ok(false);
        };
        sqlx::query(
            "UPDATE runner_leases SET status = 'cancelled', finished_at = NOW()
             WHERE run_id = $1 AND status IN ('active', 'finishing')",
        )
        .bind(run_id)
        .execute(&mut *tx)
        .await?;
        if !super::is_internal_check_kind(&kind) {
            crate::conditional_schedules::cancel_quest_waits_for_run_in(&mut tx, run_id, error).await?;
        }
        notify_run_channels(&mut tx, run_id, runner_id).await?;
        tx.commit().await?;
        if super::is_internal_check_kind(&kind) {
            self.settle_stopped_check(run_id, &kind, &crate::cli_errors::describe(error)).await?;
        }
        Ok(true)
    }

    pub async fn request_step_stop(&self, run_id: Uuid, by: &str, text: &str) -> Result<SessionRun> {
        let mut tx = self.pool.begin().await?;
        let target = sqlx::query_as::<_, (Uuid, Uuid, Option<Uuid>, String, String, Option<Uuid>)>(
            "SELECT r.session_id, r.agent_id, r.task_id, r.kind, s.role, r.runner_id
             FROM session_runs r
             JOIN agent_sessions s ON s.id = r.session_id
             WHERE r.id = $1 AND r.status = 'running'
             FOR UPDATE OF s",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((session_id, agent_id, task_id, kind, role, runner_id)) = target else {
            anyhow::bail!("that run is no longer running");
        };
        if kind == "turn" {
            anyhow::bail!("cannot stop a main turn step");
        }
        let steer_kind = if role == "direct" { "direct" } else { "followup" };
        let existing = sqlx::query_as::<_, (Uuid, Option<Uuid>)>(
            "SELECT id, runner_id FROM session_runs
             WHERE session_id = $1 AND kind = $2 AND status = 'queued'
               AND NOT EXISTS (
                 SELECT 1 FROM runner_run_inbox x JOIN agent_inbox i ON i.id = x.inbox_id
                 WHERE x.run_id = session_runs.id AND i.payload ? 'clarification_continuation'
               )
             ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE",
        )
        .bind(session_id)
        .bind(steer_kind)
        .fetch_optional(&mut *tx)
        .await?;
        let run = if let Some((existing_id, existing_runner)) = existing {
            let run = sqlx::query_as::<_, SessionRun>(
                "UPDATE session_runs SET interrupt = TRUE
                 WHERE id = $1
                 RETURNING id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                           timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                           created_at, started_at, finished_at, request",
            )
            .bind(existing_id)
            .fetch_one(&mut *tx)
            .await?;
            notify_run_channels(&mut tx, run.id, existing_runner.or(runner_id)).await?;
            run
        } else {
            let prompt = if steer_kind == "direct" {
                text.to_string()
            } else {
                format!("[follow-up from {by}]\n{text}\n\n{FOLLOWUP_ASK}")
            };
            let run = sqlx::query_as::<_, SessionRun>(
                "INSERT INTO session_runs
                   (session_id, agent_id, task_id, kind, status, prompt, timeout_secs, interrupt, request)
                 VALUES ($1, $2, $3, $4, 'queued', $5, 3600, TRUE, $6)
                 RETURNING id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                           timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                           created_at, started_at, finished_at, request",
            )
            .bind(session_id)
            .bind(agent_id)
            .bind(task_id)
            .bind(steer_kind)
            .bind(prompt)
            .bind(crate::run_request::RunRequest::asked(by, Some(text)).value())
            .fetch_one(&mut *tx)
            .await?;
            notify_run_channels(&mut tx, run.id, runner_id).await?;
            run
        };
        tx.commit().await?;
        Ok(run)
    }

    pub async fn cancel_stale_step_stops(&self, session_id: Uuid) -> Result<u64> {
        let queued = sqlx::query_as::<_, (Uuid, String)>(
            "SELECT id, prompt FROM session_runs
             WHERE session_id = $1 AND kind IN ('followup', 'direct') AND status = 'queued'",
        )
        .bind(session_id)
        .fetch_all(&self.pool)
        .await?;
        let stale: Vec<Uuid> = queued
            .into_iter()
            .filter(|(_, prompt)| is_step_stop_prompt(prompt))
            .map(|(id, _)| id)
            .collect();
        if stale.is_empty() {
            return Ok(0);
        }
        let cancelled = sqlx::query(
            "UPDATE session_runs
             SET status = 'cancelled', finished_at = NOW(), waiting_for = NULL, error = 'Parent run ended'
             WHERE id = ANY($1) AND status = 'queued'",
        )
        .bind(&stale)
        .execute(&self.pool)
        .await?
        .rows_affected();
        Ok(cancelled)
    }

    pub async fn has_claimable_followup(&self, session_id: Uuid, after_run_id: Uuid) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM session_runs q
               JOIN agent_sessions s ON s.id = q.session_id
               JOIN session_runs p ON p.id = $2
               LEFT JOIN agent_tasks t ON t.id = COALESCE(q.task_id, s.task_id)
               WHERE q.session_id = $1
                 AND q.kind = 'followup'
                 AND q.status = 'queued'
                 AND q.id <> $2
                 AND q.created_at > p.created_at
                 AND s.status <> 'archived'
                 AND s.cli_session_id IS NOT NULL
                 AND (t.id IS NULL OR t.status NOT IN ('done', 'cancelled', 'todo'))
             )",
        )
        .bind(session_id)
        .bind(after_run_id)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn wake_queued_runs_after(&self, run_id: Uuid) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        let runner_id: Option<Uuid> = sqlx::query_scalar(
            "SELECT runner_id FROM session_runs WHERE id = $1",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten();
        notify_run_channels(&mut tx, run_id, runner_id).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn cancel_superseded_quest_runs(&self, task_id: Uuid, keep_session_id: Uuid, note: &str) -> Result<u64> {
        let mut tx = self.pool.begin().await?;
        let cancelled = sqlx::query_as::<_, (Uuid, Option<Uuid>)>(
            "UPDATE session_runs r
             SET status = 'cancelled', error = $3, finished_at = NOW(), waiting_for = NULL
             WHERE r.status = 'queued'
               AND r.session_id <> $2
               AND r.kind IN ('task', 'followup', 'review', 'publish')
               AND (r.task_id = $1 OR r.session_id IN (SELECT id FROM agent_sessions WHERE task_id = $1))
             RETURNING r.id, r.runner_id",
        )
        .bind(task_id)
        .bind(keep_session_id)
        .bind(note)
        .fetch_all(&mut *tx)
        .await?;
        let count = cancelled.len() as u64;
        if let Some((first_id, _)) = cancelled.first() {
            let runner_id = cancelled.iter().find_map(|(_, r)| *r);
            notify_run_channels(&mut tx, *first_id, runner_id).await?;
        }
        tx.commit().await?;
        Ok(count)
    }

    pub async fn retry_run(&self, id: Uuid, actor_user_id: Uuid) -> std::result::Result<RetriedRun, RetryRunError> {
        let mut tx = self.pool.begin().await?;
        let locked_task = sqlx::query_as::<_, (Uuid, String, Option<String>)>(
            "SELECT t.id, t.status, t.pr_url
             FROM agent_tasks t JOIN session_runs r ON r.task_id = t.id
             WHERE r.id = $1 FOR NO KEY UPDATE OF t",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let run = sqlx::query_as::<_, SessionRun>(
            "SELECT id, session_id, agent_id, task_id, kind, status, fork_from, prompt, output, error,
                    timeout_secs, cost_usd, input_tokens, cached_input_tokens, cache_usage_measured, cache_write_input_tokens, output_tokens, stable_head_fingerprint,
                    created_at, started_at, finished_at, request
             FROM session_runs WHERE id = $1 FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(RetryRunError::NotFound)?;
        let session = sqlx::query_as::<_, AgentSession>("SELECT * FROM agent_sessions WHERE id = $1 FOR UPDATE")
            .bind(run.session_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| RetryRunError::Conflict("session no longer exists".into()))?;
        if !matches!(run.status.as_str(), "failed" | "timed_out") {
            return Err(RetryRunError::Conflict("only failed or timed out runs can be retried".into()));
        }
        if session.status == "archived" {
            return Err(RetryRunError::Conflict("archived sessions cannot be retried".into()));
        }
        if session.working_dir.as_deref().is_none_or(|path| path.trim().is_empty()) {
            return Err(RetryRunError::Conflict("the saved quest folder is missing".into()));
        }
        let newer = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM session_runs
               WHERE session_id = $1 AND (created_at, id) > ($2, $3)
             )",
        )
        .bind(session.id)
        .bind(run.created_at)
        .bind(run.id)
        .fetch_one(&mut *tx)
        .await?;
        if newer {
            return Err(RetryRunError::Conflict("a newer run already exists for this session".into()));
        }
        let task = match (run.task_id, locked_task) {
            (Some(task_id), Some((locked_id, status, pr_url))) if task_id == locked_id => Some((status, pr_url)),
            (Some(_), _) => return Err(RetryRunError::Conflict("the linked quest no longer exists".into())),
            (None, _) => None,
        };
        let active = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM session_runs
               WHERE status IN ('queued', 'running')
                 AND (session_id = $1 OR ($2::uuid IS NOT NULL AND task_id = $2))
             )",
        )
        .bind(session.id)
        .bind(run.task_id)
        .fetch_one(&mut *tx)
        .await?;
        if active {
            return Err(RetryRunError::Conflict("this work already has an active run".into()));
        }
        if run.task_id.is_some() && matches!(session.role.as_str(), "task" | "review") {
            let obsolete = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (
                   SELECT 1 FROM agent_sessions
                   WHERE task_id = $1 AND role = $2 AND (created_at, id) > ($3, $4)
                 )",
            )
            .bind(run.task_id)
            .bind(&session.role)
            .bind(session.created_at)
            .bind(session.id)
            .fetch_one(&mut *tx)
            .await?;
            if obsolete {
                return Err(RetryRunError::Conflict("a newer attempt replaced this session".into()));
            }
        }
        let retry_mode = if session.cli_session_id.is_some() { "resume" } else { "restart" }.to_string();
        if run.kind == "turn" {
            if session.role != "main" || run.prompt.trim() == "/compact" {
                return Err(RetryRunError::Conflict("this main session run cannot be retried".into()));
            }
            let inbox_active = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (
                   SELECT 1 FROM agent_inbox
                   WHERE agent_id = $1 AND status IN ('pending', 'processing')
                 )",
            )
            .bind(run.agent_id)
            .fetch_one(&mut *tx)
            .await?;
            if inbox_active {
                return Err(RetryRunError::Conflict("this turn is already scheduled to retry".into()));
            }
            let already_requested = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (
                   SELECT 1 FROM world_events
                   WHERE run_id = $1 AND type = 'message.created' AND payload->>'retry' = 'true'
                 )",
            )
            .bind(run.id)
            .fetch_one(&mut *tx)
            .await?;
            if already_requested {
                return Err(RetryRunError::Conflict("this run has already been retried".into()));
            }
            let body = format!(
                "[retry failed turn]\nResume this failed turn from your saved conversation. Inspect current state first and do not repeat side effects that already completed.\n\nPrevious input:\n{}",
                run.prompt
            );
            let message = sqlx::query_as::<_, AgentMessage>(
                "INSERT INTO agent_messages
                   (agent_id, author_kind, author_user_id, body, session_id, run_id)
                 VALUES ($1, 'user', $2, $3, $4, $5) RETURNING *, NULL::text AS session_role",
            )
            .bind(run.agent_id)
            .bind(actor_user_id)
            .bind(&body)
            .bind(session.id)
            .bind(run.id)
            .fetch_one(&mut *tx)
            .await?;
            emit_in(
                &mut tx,
                &NewEvent::new("message.created")
                    .agent(run.agent_id)
                    .session(session.id)
                    .run(run.id)
                    .actor(Some(actor_user_id))
                    .payload(serde_json::json!({
                        "message_id": message.id,
                        "author": "user",
                        "author_kind": "user",
                        "body": body,
                        "retry": true,
                    })),
                Some((run.agent_id, "message")),
            )
            .await?;
            tx.commit().await?;
            return Ok(RetriedRun { run: None, retry_mode });
        }
        if !matches!(run.kind.as_str(), "task" | "review" | "followup" | "aside") {
            return Err(RetryRunError::Conflict("this run type cannot be retried".into()));
        }
        let manual_review = session
            .asked_by
            .as_ref()
            .and_then(|asked_by| asked_by.get("manual"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        match run.kind.as_str() {
            "task" => {
                let Some((task_status, pr_url)) = task.as_ref() else {
                    return Err(RetryRunError::Conflict("task runs need a linked quest".into()));
                };
                if session.role != "task" || session.status != "failed" || task_status != "failed" || pr_url.is_some() {
                    return Err(RetryRunError::Conflict("this task attempt is no longer retryable".into()));
                }
                sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
                    .bind(session.id)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("UPDATE agent_tasks SET status = 'in_progress', error_message = NULL WHERE id = $1")
                    .bind(run.task_id)
                    .execute(&mut *tx)
                    .await?;
            }
            "review" => {
                if session.role != "review" || session.status != "failed" {
                    return Err(RetryRunError::Conflict("this review attempt is no longer retryable".into()));
                }
                sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
                    .bind(session.id)
                    .execute(&mut *tx)
                    .await?;
                if !manual_review {
                    let Some((task_status, _)) = task.as_ref() else {
                        return Err(RetryRunError::Conflict("automatic reviews need a linked quest".into()));
                    };
                    if task_status != "failed" {
                        return Err(RetryRunError::Conflict("this review attempt is no longer retryable".into()));
                    }
                    let parent = session
                        .parent_session_id
                        .ok_or_else(|| RetryRunError::Conflict("the reviewed task session is missing".into()))?;
                    let updated = sqlx::query(
                        "UPDATE agent_sessions SET status = 'completed', updated_at = NOW()
                         WHERE id = $1 AND role = 'task'",
                    )
                    .bind(parent)
                    .execute(&mut *tx)
                    .await?;
                    if updated.rows_affected() != 1 {
                        return Err(RetryRunError::Conflict("the reviewed task session is missing".into()));
                    }
                    sqlx::query("UPDATE agent_tasks SET status = 'in_progress', error_message = NULL WHERE id = $1")
                        .bind(run.task_id)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            "followup" => {
                if !matches!(session.role.as_str(), "task" | "review") {
                    return Err(RetryRunError::Conflict("this follow-up is no longer retryable".into()));
                }
                if session.status == "failed" {
                    let Some((task_status, _)) = task.as_ref() else {
                        return Err(RetryRunError::Conflict("this follow-up is no longer retryable".into()));
                    };
                    if session.role != "task" || task_status != "failed" {
                        return Err(RetryRunError::Conflict("this follow-up is no longer retryable".into()));
                    }
                    sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
                        .bind(session.id)
                        .execute(&mut *tx)
                        .await?;
                    sqlx::query("UPDATE agent_tasks SET status = 'in_progress', error_message = NULL WHERE id = $1")
                        .bind(run.task_id)
                        .execute(&mut *tx)
                        .await?;
                } else if session.status != "completed" {
                    return Err(RetryRunError::Conflict("this follow-up is no longer retryable".into()));
                }
            }
            "aside" => {
                if session.role != "aside" || session.status != "failed" {
                    return Err(RetryRunError::Conflict("this aside is no longer retryable".into()));
                }
                sqlx::query("UPDATE agent_sessions SET status = 'active', updated_at = NOW() WHERE id = $1")
                    .bind(session.id)
                    .execute(&mut *tx)
                    .await?;
            }
            _ => unreachable!(),
        }
        let prompt = format!(
            "{}\n\n[retry]\nContinue from the saved conversation and quest folder. Inspect existing work first and do not repeat side effects that already completed.",
            run.prompt
        );
        let retried = clone_run(
            &mut tx,
            run.id,
            RunClone {
                kind: None,
                fork_from: if session.cli_session_id.is_some() { None } else { run.fork_from },
                prompt: &prompt,
                activity: None,
                retry_cause: None,
                not_before: None,
                retry: true,
            },
        )
        .await?;
        transfer_retry_clarification_resources(&mut tx, run.id, retried.id).await?;
        tx.commit().await?;
        Ok(RetriedRun { run: Some(retried), retry_mode })
    }

}
