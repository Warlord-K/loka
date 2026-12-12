#[allow(unused_imports)]
use super::*;

#[tokio::test]
async fn cancel_task_and_delete_task_clean_up_quests() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("ana-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, status, status_detail) VALUES ($1, 'Pri', 'claude', 'haiku', $2, 'waiting', 'Waiting for answers') RETURNING id")
        .bind(format!("pri-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
    let org: Uuid = sqlx::query_scalar("SELECT org_id FROM agent_profiles WHERE id = $1").bind(agent).fetch_one(&pool).await?;
    sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
        .bind(org)
        .bind(user)
        .execute(&pool)
        .await?;
    let subscriber: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, 'Watcher', 'claude', 'haiku', $2, $3) RETURNING id",
    )
    .bind(format!("watch-{tag}"))
    .bind(user)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let peer_user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Peer', 'write') RETURNING id")
        .bind(format!("peer-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let assignee_user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Assignee', 'write') RETURNING id")
        .bind(format!("assignee-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    sqlx::query(
        "INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'member')",
    )
    .bind(org)
    .bind(peer_user)
    .bind(assignee_user)
    .execute(&pool)
    .await?;
    let peer_subscriber: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, 'Peer watcher', 'claude', 'haiku', $2, $3) RETURNING id",
    )
    .bind(format!("peer-watch-{tag}"))
    .bind(peer_user)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let assignee_subscriber: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, 'Assignee watcher', 'claude', 'haiku', $2, $3) RETURNING id",
    )
    .bind(format!("assignee-watch-{tag}"))
    .bind(assignee_user)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    store.subscribe(subscriber, &["task.deleted"]).await?;
    store.subscribe(peer_subscriber, &["task.deleted"]).await?;
    store.subscribe(assignee_subscriber, &["task.deleted"]).await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'slack triage', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    sqlx::query("INSERT INTO task_milestones (task_id, position, title, kind, status) VALUES ($1, 0, 'merge', 'merge', 'active')")
        .bind(task)
        .execute(&pool)
        .await?;
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id, plan_state)
         VALUES ($1, 'task', 'claude', 'haiku', 'cli-1', 'active', $2, 'clarifying') RETURNING id",
    )
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    let clarification: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta)
         VALUES ($1, 'agent', $1, 'Which account?', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "clarification": { "task_id": task, "session_id": session } }))
    .fetch_one(&pool)
    .await?;
    let main_clarification: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, session_id, meta)
         VALUES ($1, 'agent', $1, 'Which workspace?', $2, $3) RETURNING id",
    )
    .bind(agent)
    .bind(session)
    .bind(json!({ "kind": "ask", "clarify_request": { "task_id": task, "kind": "task.assigned" } }))
    .fetch_one(&pool)
    .await?;
    store
        .emit(
            NewEvent::new("attention.requested")
                .agent(agent)
                .session(session)
                .task(Some(task))
                .payload(json!({ "text": "Which account?", "message_id": clarification, "clarification": true })),
            None,
        )
        .await?;
    store
        .emit(
            NewEvent::new("attention.requested")
                .agent(agent)
                .session(session)
                .task(Some(task))
                .payload(json!({ "text": "Which workspace?", "message_id": main_clarification, "clarification": true })),
            None,
        )
        .await?;
    let running: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, started_at)
         VALUES ($1, $2, $3, 'task', 'running', 'do it', NOW()) RETURNING id",
    )
    .bind(session)
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    let queued: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt)
         VALUES ($1, $2, 'followup', 'queued', 'more') RETURNING id",
    )
    .bind(session)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let prefix = &task.to_string()[..8];
    let found = store.find_tasks_by_prefix(prefix).await?;
    assert!(found.iter().any(|t| t.id == task));

    let cancelled = store.cancel_task(task, "Pri", Some("stuck")).await?;
    assert!(cancelled.was_open);
    assert_eq!(cancelled.dropped, 1);
    assert_eq!(cancelled.running, vec![running]);
    assert_eq!(cancelled.archived, 1);
    let status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1").bind(task).fetch_one(&pool).await?;
    assert_eq!(status, "cancelled");
    assert_eq!(store.get_run(queued).await?.expect("queued").status, "cancelled");
    let closed = store.get_session(session).await?.expect("session");
    assert_eq!(closed.status, "archived");
    assert_eq!(closed.plan_state, None);
    let settled: (Value, Option<Uuid>) = sqlx::query_as(
        "SELECT meta, author_user_id FROM agent_messages WHERE agent_id = $1 AND meta->>'answers' = $2",
    )
    .bind(agent)
    .bind(clarification.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(settled.0["auto"], json!(true));
    assert_eq!(settled.1, Some(user));
    let main_settled: (Value, Option<Uuid>) = sqlx::query_as(
        "SELECT meta, author_user_id FROM agent_messages WHERE agent_id = $1 AND meta->>'answers' = $2",
    )
    .bind(agent)
    .bind(main_clarification.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(main_settled.0["auto"], json!(true));
    assert_eq!(main_settled.1, Some(user));
    let close_event: Value = sqlx::query_scalar(
        "SELECT payload FROM world_events WHERE type = 'message.created' AND payload->>'answer_card' = $1",
    )
    .bind(clarification.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(close_event["quiet"], json!(true));
    assert_eq!(store.get_agent(agent).await?.expect("agent").status, "idle");
    let open_ask: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_notifications WHERE kind = 'ask' AND ref IN ($1, $2) AND cleared_at IS NULL")
        .bind(clarification.to_string())
        .bind(main_clarification.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(open_ask, 0);
    let milestone: String = sqlx::query_scalar("SELECT status FROM task_milestones WHERE task_id = $1").bind(task).fetch_one(&pool).await?;
    assert_eq!(milestone, "skipped");
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.assigned' AND status = 'pending'",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert_eq!(pending, 0);
    let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_events WHERE type = 'task.cancelled' AND task_id = $1")
        .bind(task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(events, 1);
    assert_eq!(store.request_stop(running, "Pri").await?, Some(false));

    let again = store.cancel_task(task, "Pri", None).await?;
    assert!(!again.was_open);
    assert_eq!(again.dropped, 0);
    let main_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(main_clarification.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(main_answers, 1);

    let late_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'late question', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let main_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status) VALUES ($1, 'main', 'claude', 'haiku', 'active') RETURNING id",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let turn_run: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, created_at)
         VALUES ($1, $2, 'turn', 'completed', 'decide', NOW() - INTERVAL '2 minutes') RETURNING id",
    )
    .bind(main_session)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let late_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
         VALUES ($1, 'task', 'claude', 'haiku', 'late-cli', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(late_task)
    .fetch_one(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, created_at)
         VALUES ($1, $2, $3, 'task', 'completed', 'build', NOW() - INTERVAL '1 minute')",
    )
    .bind(late_session)
    .bind(agent)
    .bind(late_task)
    .execute(&pool)
    .await?;
    let late_message = |body: &'static str| NewMessage {
        agent_id: agent,
        author_kind: "agent",
        author_user_id: None,
        author_agent_id: Some(agent),
        body,
        session_id: Some(main_session),
        run_id: Some(turn_run),
        meta: json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": late_task, "kind": "task.assigned" } }),
    };
    assert!(store.post_main_clarification(late_task, "Pri", &[], late_message("Too late?")).await?.is_none());
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt)
         VALUES ($1, $2, $3, 'followup', 'queued', 'continue')",
    )
    .bind(late_session)
    .bind(agent)
    .bind(late_task)
    .execute(&pool)
    .await?;
    let active_message = NewMessage { run_id: None, ..late_message("While active?") };
    assert!(store.post_main_clarification(late_task, "Pri", &[], active_message).await?.is_none());
    sqlx::query("UPDATE session_runs SET status = 'completed' WHERE task_id = $1 AND status = 'queued'")
        .bind(late_task)
        .execute(&pool)
        .await?;
    let late_cards: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE agent_id = $1 AND body IN ('Too late?', 'While active?')")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(late_cards, 0);

    let legacy_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'old question', 'failed', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta)
         VALUES ($1, 'agent', $1, 'Old question?', $2)",
    )
    .bind(agent)
    .bind(json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": legacy_task, "kind": "task.assigned" } }))
    .execute(&pool)
    .await?;
    assert_eq!(store.resume_preview(agent, legacy_task).await?, crate::quests::ResumePlan::Fresh);

    let failed_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'fail cleanly', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let failed_card = store
        .post_main_clarification(
            failed_task,
            "Pri",
            &[],
            NewMessage {
                agent_id: agent,
                author_kind: "agent",
                author_user_id: None,
                author_agent_id: Some(agent),
                body: "Which failure?",
                session_id: Some(main_session),
                run_id: None,
                meta: json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": failed_task, "kind": "task.assigned" } }),
            },
        )
        .await?
        .expect("failed quest clarification")
        .id;
    let duplicate_main = store
        .post_main_clarification(
            failed_task,
            "Pri",
            &[],
            NewMessage {
                agent_id: agent,
                author_kind: "agent",
                author_user_id: None,
                author_agent_id: Some(agent),
                body: "Which duplicate failure?",
                session_id: Some(main_session),
                run_id: None,
                meta: json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": failed_task, "kind": "task.assigned" } }),
            },
        )
        .await?;
    assert!(duplicate_main.is_none());
    let failed_cards: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE agent_id = $1 AND meta->'clarify_request'->>'task_id' = $2",
    )
    .bind(agent)
    .bind(failed_task.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(failed_cards, 1);
    assert_eq!(store.resume_preview(agent, failed_task).await?, crate::quests::ResumePlan::AwaitingClarification);
    let failed_org: Uuid = sqlx::query_scalar("SELECT org_id FROM world_notifications WHERE kind = 'ask' AND ref = $1")
        .bind(failed_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert!(store.clear_notifications(user, Some(failed_org), super::BellClear::All).await? > 0);
    assert_eq!(store.resume_preview(agent, failed_task).await?, crate::quests::ResumePlan::AwaitingClarification);
    store
        .edit_quest(
            failed_task,
            &QuestEdit { status: Some("failed".into()), assignee: None },
            user,
            "Ana",
        )
        .await?;
    let failed_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(failed_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(failed_answers, 1);
    let failed_asks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_notifications WHERE kind = 'ask' AND ref = $1 AND cleared_at IS NULL")
        .bind(failed_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(failed_asks, 0);
    assert_eq!(store.resume_preview(agent, failed_task).await?, crate::quests::ResumePlan::Fresh);
    assert_eq!(store.get_agent(agent).await?.expect("agent").status, "idle");

    let next_agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Sol', 'claude', 'haiku', $2) RETURNING id",
    )
    .bind(format!("sol-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let handoff: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'handoff', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let choices = vec!["world".to_string(), "loka".to_string()];
    let handoff_card = store
        .post_main_clarification(
            handoff,
            "Pri",
            &choices,
            NewMessage {
                agent_id: agent,
                author_kind: "agent",
                author_user_id: None,
                author_agent_id: Some(agent),
                body: "Which repo?",
                session_id: None,
                run_id: None,
                meta: json!({ "kind": "ask", "choices": choices.clone(), "clarify_request": { "task_id": handoff, "kind": "task.assigned" } }),
            },
        )
        .await?
        .expect("live todo clarification")
        .id;
    let reassigned_continuations: Vec<i64> = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload, status) VALUES
           ($1, 'task.assigned', $2, 'pending'),
           ($1, 'task.assigned', $2, 'processing')
         RETURNING id",
    )
    .bind(agent)
    .bind(json!({
        "task_id": handoff,
        "resume": true,
        "clarification_continuation": handoff_card,
        "clarification_status": "todo",
        "clarification_resume": false,
    }))
    .fetch_all(&pool)
    .await?;
    store
        .edit_quest(
            handoff,
            &QuestEdit { status: None, assignee: Some(QuestAssignee::Agent(next_agent)) },
            user,
            "Ana",
        )
        .await?;
    let handoff_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(handoff_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(handoff_answers, 1);
    assert_eq!(store.get_agent(agent).await?.expect("old agent").status, "idle");
    let reassigned_statuses: Vec<String> = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = ANY($1)")
        .bind(&reassigned_continuations)
        .fetch_all(&pool)
        .await?;
    assert!(reassigned_statuses.iter().all(|status| status == "done"));
    let late = store
        .post_main_clarification(
            handoff,
            "Pri",
            &[],
            NewMessage {
                agent_id: agent,
                author_kind: "agent",
                author_user_id: None,
                author_agent_id: Some(agent),
                body: "Which branch?",
                session_id: None,
                run_id: None,
                meta: json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": handoff, "kind": "task.assigned" } }),
            },
        )
        .await?;
    assert!(late.is_none());
    let done_continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2) RETURNING id",
    )
    .bind(next_agent)
    .bind(json!({
        "task_id": handoff,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "todo",
        "clarification_resume": false,
    }))
    .fetch_one(&pool)
    .await?;
    store
        .edit_quest(
            handoff,
            &QuestEdit { status: Some("done".into()), assignee: None },
            user,
            "Ana",
        )
        .await?;
    let done_continuation_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(done_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(done_continuation_status, "done");
    let ordinary_done = store
        .post_main_clarification(
            handoff,
            "Sol",
            &[],
            NewMessage {
                agent_id: next_agent,
                author_kind: "agent",
                author_user_id: None,
                author_agent_id: Some(next_agent),
                body: "Which branch?",
                session_id: None,
                run_id: None,
                meta: json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": handoff, "kind": "task.assigned" } }),
            },
        )
        .await?;
    assert!(ordinary_done.is_none());
    let resumed_card = store
        .post_main_clarification(
            handoff,
            "Sol",
            &[],
            NewMessage {
                agent_id: next_agent,
                author_kind: "agent",
                author_user_id: None,
                author_agent_id: Some(next_agent),
                body: "Which branch?",
                session_id: None,
                run_id: None,
                meta: json!({ "kind": "ask", "choices": [], "clarify_request": { "task_id": handoff, "kind": "task.assigned", "resume": true } }),
            },
        )
        .await?
        .expect("an explicit resume stays answerable")
        .id;
    let resumed_done_item = sqlx::query_as::<_, InboxItem>(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2)
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(next_agent)
    .bind(json!({
        "task_id": handoff,
        "resume": true,
        "clarification_continuation": resumed_card,
        "clarification_status": "done",
        "clarification_resume": true,
    }))
    .fetch_one(&pool)
    .await?;
    assert!(store.clarification_continuation_open(&resumed_done_item).await?);
    sqlx::query("UPDATE agent_profiles SET paused_reason = 'Paused by Ana' WHERE id = $1")
        .bind(next_agent)
        .execute(&pool)
        .await?;
    assert_eq!(
        store.resume_preview(next_agent, handoff).await?,
        crate::quests::ResumePlan::Refused("your answer is saved, and the agent will continue when it is ready".into())
    );
    let pending_continuations: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox
         WHERE agent_id = $1 AND status IN ('pending', 'processing') AND payload ? 'clarification_continuation'",
    )
    .bind(next_agent)
    .fetch_one(&pool)
    .await?;
    assert_eq!(pending_continuations, 1);
    sqlx::query("UPDATE agent_profiles SET paused_reason = NULL WHERE id = $1")
        .bind(next_agent)
        .execute(&pool)
        .await?;
    store.cancel_task(handoff, "Sol", None).await?;
    let resumed_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(resumed_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(resumed_answers, 1);

    let resumed_failed: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'resume failed', 'failed', $2) RETURNING id",
    )
    .bind(user)
    .bind(next_agent)
    .fetch_one(&pool)
    .await?;
    let resumed_failed_item = sqlx::query_as::<_, InboxItem>(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2)
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(next_agent)
    .bind(json!({
        "task_id": resumed_failed,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "failed",
        "clarification_resume": true,
    }))
    .fetch_one(&pool)
    .await?;
    assert!(store.clarification_continuation_open(&resumed_failed_item).await?);
    store
        .edit_quest(
            resumed_failed,
            &QuestEdit { status: Some("todo".into()), assignee: None },
            user,
            "Ana",
        )
        .await?;
    let resumed_failed_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(resumed_failed_item.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(resumed_failed_status, "done");

    let terminal_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'terminal continuation', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let terminal_continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload, status) VALUES ($1, 'task.assigned', $2, 'processing') RETURNING id",
    )
    .bind(agent)
    .bind(json!({
        "task_id": terminal_task,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "todo",
        "clarification_resume": false,
    }))
    .fetch_one(&pool)
    .await?;
    store
        .edit_quest(
            terminal_task,
            &QuestEdit { status: Some("done".into()), assignee: None },
            user,
            "Ana",
        )
        .await?;
    store.requeue_inbox(&[terminal_continuation], "failed turn").await?;
    store
        .edit_quest(
            terminal_task,
            &QuestEdit { status: Some("todo".into()), assignee: None },
            user,
            "Ana",
        )
        .await?;
    let terminal_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(terminal_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(terminal_status, "done");

    let race_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'answer race', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let mut answer_tx = pool.begin().await?;
    sqlx::query("SELECT id FROM agent_tasks WHERE id = $1 FOR UPDATE")
        .bind(race_task)
        .execute(&mut *answer_tx)
        .await?;
    let race_continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({
        "task_id": race_task,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "todo",
        "clarification_resume": false,
    }))
    .fetch_one(&mut *answer_tx)
    .await?;
    let closing_store = store.clone();
    let closing = tokio::spawn(async move {
        closing_store
            .edit_quest(
                race_task,
                &QuestEdit { status: Some("done".into()), assignee: None },
                user,
                "Ana",
            )
            .await
    });
    tokio::task::yield_now().await;
    answer_tx.commit().await?;
    closing.await??;
    let race_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(race_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(race_status, "done");

    let pickup_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'pickup race', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let pickup_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status, task_id)
         VALUES ($1, 'task', 'claude', 'haiku', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(pickup_task)
    .fetch_one(&pool)
    .await?;
    let pickup_item = sqlx::query_as::<_, InboxItem>(
        "INSERT INTO agent_inbox (agent_id, kind, payload, status) VALUES ($1, 'task.assigned', $2, 'processing')
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(agent)
    .bind(json!({
        "task_id": pickup_task,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "todo",
        "clarification_resume": false,
    }))
    .fetch_one(&pool)
    .await?;
    let mut close_tx = pool.begin().await?;
    sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1")
        .bind(pickup_task)
        .execute(&mut *close_tx)
        .await?;
    let pickup_store = store.clone();
    let pickup = tokio::spawn(async move {
        pickup_store
            .create_clarification_run(
                &pickup_item,
                NewRun {
                    session_id: pickup_session,
                    agent_id: agent,
                    task_id: Some(pickup_task),
                    kind: "task",
                    status: "queued",
                    fork_from: None,
                    prompt: "use the saved answer",
                    timeout_secs: 3600,
                    request: None,
                },
            )
            .await
    });
    tokio::task::yield_now().await;
    close_tx.commit().await?;
    assert!(pickup.await??.is_none());
    let pickup_runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(pickup_task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(pickup_runs, 0);

    let stale_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'stale continuation', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let stale_continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({
        "task_id": stale_task,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "todo",
        "clarification_resume": false,
    }))
    .fetch_one(&pool)
    .await?;
    sqlx::query("UPDATE agent_tasks SET status = 'failed' WHERE id = $1")
        .bind(stale_task)
        .execute(&pool)
        .await?;
    let taken = store.take_pending_inbox(agent, 20).await?;
    assert!(!taken.iter().any(|item| item.id == stale_continuation));
    let stale_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(stale_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(stale_status, "done");

    let child: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id) VALUES ($1, 'child', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    let child_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
         VALUES ($1, 'task', 'claude', 'haiku', 'cli-2', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(child)
    .fetch_one(&pool)
    .await?;
    let child_queued: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt) VALUES ($1, $2, $3, 'task', 'queued', 'go') RETURNING id",
    )
    .bind(child_session)
    .bind(agent)
    .bind(child)
    .fetch_one(&pool)
    .await?;
    sqlx::query("UPDATE agent_sessions SET plan_state = 'clarifying' WHERE id = $1")
        .bind(child_session)
        .execute(&pool)
        .await?;
    let child_clarification: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta)
         VALUES ($1, 'agent', $1, 'Which region?', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "clarification": { "task_id": child, "session_id": child_session } }))
    .fetch_one(&pool)
    .await?;
    let refused = store.delete_task(task, "Pri", None).await.expect_err("open subtask");
    assert!(refused.to_string().contains("open subtasks"));
    assert_eq!(store.get_run(child_queued).await?.expect("still queued").status, "queued");
    let moved = store
        .edit_quest(child, &QuestEdit { status: Some("review".into()), assignee: None }, user, "Ana")
        .await?;
    assert_eq!(moved.status, "review");
    assert_eq!(store.get_session(child_session).await?.expect("child session").plan_state, None);
    let child_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(child_clarification.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(child_answers, 1);
    sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1").bind(child).execute(&pool).await?;

    let grandchild: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id)
         VALUES ($1, 'grandchild', 'done', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(child)
    .fetch_one(&pool)
    .await?;
    let contextual_card: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta)
         VALUES ($1, 'agent', $1, 'Which archived detail?', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "kind": "ask", "clarify_request": { "context_task_id": grandchild } }))
    .fetch_one(&pool)
    .await?;

    let deleted = store.delete_task(task, "Pri", Some("clutter")).await?;
    assert_eq!(deleted.subtasks, 1);
    assert_eq!(deleted.dropped, 1);
    assert_eq!(deleted.running, vec![running]);
    assert_eq!(deleted.archived, 1);
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_tasks WHERE id = ANY($1)")
        .bind([task, child, grandchild])
        .fetch_one(&pool)
        .await?;
    assert_eq!(left, 0);
    let contextual_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(contextual_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(contextual_answers, 1);
    let milestones: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM task_milestones WHERE task_id = $1").bind(task).fetch_one(&pool).await?;
    assert_eq!(milestones, 0);
    for id in [session, child_session] {
        let s = store.get_session(id).await?.expect("session kept");
        assert_eq!(s.status, "archived");
        assert_eq!(s.task_id, None);
    }
    let child_run = store.get_run(child_queued).await?.expect("run kept");
    assert_eq!(child_run.status, "cancelled");
    assert_eq!(child_run.task_id, None);
    let dangling: i64 = sqlx::query_scalar(
        "SELECT (SELECT COUNT(*) FROM agent_sessions WHERE task_id IN ($1, $2))
              + (SELECT COUNT(*) FROM session_runs WHERE task_id IN ($1, $2))
              + (SELECT COUNT(*) FROM world_events WHERE task_id IN ($1, $2))",
    )
    .bind(task)
    .bind(child)
    .fetch_one(&pool)
    .await?;
    assert_eq!(dangling, 0);
    let deleted_events = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events
         WHERE type = 'task.deleted' AND payload->>'task_id' IN ($1::text, $2::text) ORDER BY seq",
    )
    .bind(task)
    .bind(child)
    .fetch_all(&pool)
    .await?;
    assert_eq!(deleted_events.len(), 2, "the parent and cascading subtask each invalidate open quest views once");
    let parent_event = deleted_events.iter().find(|event| event.payload["task_id"] == json!(task)).expect("parent delete event");
    assert_eq!((parent_event.task_id, parent_event.agent_id, parent_event.org_id), (None, Some(agent), Some(org)));
    assert_eq!(parent_event.payload["title"], json!("slack triage"));
    let child_event = deleted_events.iter().find(|event| event.payload["task_id"] == json!(child)).expect("child delete event");
    assert_eq!((child_event.task_id, child_event.agent_id, child_event.org_id), (None, Some(agent), Some(org)));
    assert_eq!(child_event.payload, json!({ "task_id": child }));
    let direct_inbox: Value = sqlx::query_scalar(
        "SELECT payload FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(subscriber)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(direct_inbox["task_id"], json!(task));
    let peer_direct: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(peer_subscriber)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(peer_direct, 0);

    let legacy: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'legacy card', 'done', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert_eq!(crate::db::Database::from_pool(pool.clone()).delete_task(legacy, user).await?, 1);
    let legacy_event = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE type = 'task.deleted' AND payload->>'task_id' = $1::text",
    )
    .bind(legacy)
    .fetch_one(&pool)
    .await?;
    let legacy_event_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE type = 'task.deleted' AND payload->>'task_id' = $1::text",
    )
    .bind(legacy)
    .fetch_one(&pool)
    .await?;
    assert_eq!(legacy_event_count, 1);
    assert_eq!((legacy_event.task_id, legacy_event.org_id), (None, Some(org)));
    assert_eq!(legacy_event.payload, json!({ "task_id": legacy }));
    assert!(legacy_event.quest_scope.is_some());
    let legacy_inbox: Value = sqlx::query_scalar(
        "SELECT payload FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(subscriber)
    .bind(legacy)
    .fetch_one(&pool)
    .await?;
    assert_eq!(legacy_inbox["task_id"], json!(legacy));
    let peer_legacy: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(peer_subscriber)
    .bind(legacy)
    .fetch_one(&pool)
    .await?;
    assert_eq!(peer_legacy, 0);
    let private_legacy: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, assignee_user_id, title, status, org_id) VALUES ($1, $2, 'private legacy card', 'done', $3) RETURNING id",
    )
    .bind(user)
    .bind(assignee_user)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    assert_eq!(crate::db::Database::from_pool(pool.clone()).delete_task(private_legacy, user).await?, 1);
    let private_event = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE type = 'task.deleted' AND payload->>'task_id' = $1::text",
    )
    .bind(private_legacy)
    .fetch_one(&pool)
    .await?;
    assert_eq!(private_event.agent_id, None);
    assert_eq!(private_event.payload, json!({ "task_id": private_legacy }));
    assert!(crate::event_scope::quest_scope_allows(&private_event, user));
    assert!(crate::event_scope::quest_scope_allows(&private_event, assignee_user));
    assert!(!crate::event_scope::quest_scope_allows(&private_event, peer_user));
    assert!(serde_json::to_value(&private_event)?.get("quest_scope").is_none());
    for watcher in [subscriber, assignee_subscriber] {
        let delivered: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
        )
        .bind(watcher)
        .bind(private_legacy)
        .fetch_one(&pool)
        .await?;
        assert_eq!(delivered, 1);
    }
    let leaked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(peer_subscriber)
    .bind(private_legacy)
    .fetch_one(&pool)
    .await?;
    assert_eq!(leaked, 0);
    assert!(store.delete_task(task, "Pri", None).await.is_err());
    Ok(())
}

#[tokio::test]
async fn legacy_task_delete_waits_behind_organization_delete() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let tag = Uuid::new_v4().simple().to_string();
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Deletion lock') RETURNING id")
        .bind(format!("deletion-lock-{}", &tag[..16]))
        .fetch_one(&pool)
        .await?;
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Deletion owner', 'write') RETURNING id")
        .bind(format!("deletion-owner-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, org_id) VALUES ($1, 'Deletion race', 'done', $2) RETURNING id",
    )
    .bind(user)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let mut deleting_org = pool.begin().await?;
    crate::orgs::lock_org(&mut deleting_org, org).await?;
    sqlx::query("SELECT id FROM orgs WHERE id = $1 FOR UPDATE").bind(org).execute(&mut *deleting_org).await?;

    let application_name = format!("legacy-delete-{tag}");
    let options = PgConnectOptions::from_str(&url)?.application_name(&application_name);
    let legacy_pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let deleting_task = tokio::spawn(async move { crate::db::Database::from_pool(legacy_pool).delete_task(task, user).await });
    let mut waiting = false;
    for _ in 0..100 {
        waiting = sqlx::query_scalar(
            "SELECT EXISTS (
               SELECT 1 FROM pg_stat_activity
               WHERE datname = current_database() AND application_name = $1
                 AND wait_event_type = 'Lock' AND cardinality(pg_blocking_pids(pid)) > 0)",
        )
        .bind(&application_name)
        .fetch_one(&pool)
        .await?;
        if waiting {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(waiting, "the legacy delete reaches the organization lock barrier");
    sqlx::query("SELECT id FROM agent_tasks WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(task)
        .execute(&mut *deleting_org)
        .await?;
    sqlx::query("DELETE FROM orgs WHERE id = $1").bind(org).execute(&mut *deleting_org).await?;
    deleting_org.commit().await?;
    assert_eq!(tokio::time::timeout(std::time::Duration::from_secs(2), deleting_task).await???, 0);
    sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(&pool).await?;
    Ok(())
}
