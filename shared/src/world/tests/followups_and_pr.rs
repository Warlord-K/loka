#[allow(unused_imports)]
use super::*;

#[tokio::test]
async fn steer_queue_delivers_direct_messages_into_running_folder_work() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Dee', 'claude', 'haiku') RETURNING id")
        .bind(format!("dee-{tag}"))
        .fetch_one(&pool)
        .await?;
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, working_dir, status, title)
         VALUES ($1, 'direct', 'claude', 'haiku', $2, 'active', 'site') RETURNING id",
    )
    .bind(agent)
    .bind(super::direct_key(Uuid::new_v4()))
    .fetch_one(&pool)
    .await?;
    let session = store.get_session(session_id).await?.expect("session");
    let first = store.start_followup(&session, "look at the header", "Ana", false).await?;
    assert_eq!(first.kind, "direct");
    sqlx::query("UPDATE session_runs SET status = 'running', started_at = NOW() WHERE id = $1")
        .bind(first.id)
        .execute(&pool)
        .await?;
    assert!(store.pending_steers(session.id).await?.iter().all(|s| s.id != first.id));
    let second = store.start_followup(&session, "make it blue too", "Ana", true).await?;
    let steers = store.pending_steers(session.id).await?;
    assert_eq!(steers.len(), 1);
    assert_eq!(steers[0].id, second.id);
    assert!(steers[0].interrupt);
    assert!(steers[0].text.starts_with("make it blue too"));
    assert!(steers[0].text.contains("arrived while you were working"));
    assert!(!steers[0].text.contains("report block"));
    assert!(store.mark_steered(second.id, first.id).await?);
    assert!(store.pending_steers(session.id).await?.is_empty());
    let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_sessions WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(sessions, 1);
    Ok(())
}

#[tokio::test]
async fn steer_queue_delivers_followups_into_running_work() -> anyhow::Result<()> {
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
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Kim', 'claude', 'haiku') RETURNING id")
        .bind(format!("kim-{tag}"))
        .fetch_one(&pool)
        .await?;
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status)
         VALUES ($1, 'task', 'claude', 'haiku', 'cli-1', 'active') RETURNING id",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let running: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, started_at)
         VALUES ($1, $2, 'task', 'running', 'do it', NOW()) RETURNING id",
    )
    .bind(session_id)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let session = store.get_session(session_id).await?.expect("session");
    let followup = store.start_followup(&session, "stop polling dcgm", "Ana", true).await?;
    let steers = store.pending_steers(session_id).await?;
    assert_eq!(steers.len(), 1);
    assert!(steers[0].interrupt);
    assert!(steers[0].text.contains("stop polling dcgm"));
    assert!(steers[0].text.contains("arrived while you were working"));
    assert!(!steers[0].text.contains(super::FOLLOWUP_ASK));
    assert!(store.mark_steered(followup.id, running).await?);
    assert!(!store.mark_steered(followup.id, running).await?);
    assert!(store.pending_steers(session_id).await?.is_empty());
    let views = store.list_runs_for_session(session_id).await?;
    let view = views.iter().find(|v| v.run.id == followup.id).expect("followup view");
    assert_eq!(view.steered_into, Some(running));
    assert_eq!(view.run.status, "completed");
    assert_eq!(store.request_stop(running, "Ana").await?, Some(false));
    assert_eq!(store.stop_requested(running).await?.as_deref(), Some("Ana"));
    assert!(!store.stop_runner_run(running, "Stopped by Ana").await?);
    assert!(store.complete_task_run(session_id, chrono::Utc::now() - chrono::Duration::hours(1)).await?);

    let message: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_user_id, body) VALUES ($1, 'user', $2, 'typo') RETURNING id",
    )
    .bind(agent)
    .bind(user)
    .fetch_one(&pool)
    .await?;
    sqlx::query("INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'message', $2)")
        .bind(agent)
        .bind(serde_json::json!({ "message_id": message, "body": "typo" }))
        .execute(&pool)
        .await?;
    let payload = serde_json::json!({ "message_id": message, "body": "fixed" });
    let meta = serde_json::json!({ "attachments": [] });
    let replaced = store.replace_pending_message(agent, message, user, "fixed", &meta, &payload).await?;
    assert_eq!(replaced.map(|m| m.body), Some("fixed".to_string()));
    let queued: serde_json::Value = sqlx::query_scalar("SELECT payload FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(queued["body"], "fixed");
    sqlx::query("UPDATE agent_inbox SET status = 'processing' WHERE agent_id = $1").bind(agent).execute(&pool).await?;
    assert!(store.replace_pending_message(agent, message, user, "again", &meta, &payload).await?.is_none());
    Ok(())
}

#[tokio::test]
async fn followups_are_refused_only_while_a_review_is_really_running() -> anyhow::Result<()> {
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
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Rev', 'codex', 'gpt') RETURNING id")
        .bind(format!("rev-{tag}"))
        .fetch_one(&pool)
        .await?;
    for (review_status, refused) in [
        ("queued", true),
        ("running", true),
        ("completed", false),
        ("failed", false),
        ("timed_out", false),
        ("cancelled", false),
    ] {
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'fix bmc', 'in_progress', $2) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        let parent = Uuid::new_v4();
        insert_session(&pool, parent, agent, "task", "completed", Some(task), None, Some("cli-task"), None, None).await?;
        let review = Uuid::new_v4();
        insert_session(&pool, review, agent, "review", "active", Some(task), Some(parent), Some("cli-review"), None, None).await?;
        insert_run(&pool, review, agent, Some(task), "review", review_status, None).await?;
        let session = store.get_session(parent).await?.expect("task session");
        let sent = store.start_followup(&session, "one more thing", "Ana", false).await;
        if refused {
            let error = sent.expect_err(review_status).to_string();
            assert!(error.contains("being reviewed") && error.contains("stop the review run"), "{review_status}: {error}");
        } else {
            let run = sent.map_err(|e| anyhow::anyhow!("{review_status}: {e}"))?;
            assert_eq!(run.kind, "followup", "{review_status}");
            assert_eq!(run.status, "queued", "{review_status}");
        }
    }
    Ok(())
}

#[tokio::test]
async fn followups_wait_for_a_publish_and_for_racing_attempts() -> anyhow::Result<()> {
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
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Pub', 'codex', 'gpt') RETURNING id")
        .bind(format!("pub-{tag}"))
        .fetch_one(&pool)
        .await?;
    for (publish_status, refused) in [("queued", true), ("running", true), ("completed", false), ("failed", false)] {
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'ship it', 'in_progress', $2) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        let parent = Uuid::new_v4();
        insert_session(&pool, parent, agent, "task", "active", Some(task), None, Some("cli-task"), None, None).await?;
        insert_run(&pool, parent, agent, Some(task), "publish", publish_status, None).await?;
        let session = store.get_session(parent).await?.expect("task session");
        let sent = store.start_followup(&session, "one more thing", "Ana", false).await;
        if refused {
            let error = sent.expect_err(publish_status).to_string();
            assert!(error.contains("being published"), "{publish_status}: {error}");
        } else {
            sent.map_err(|e| anyhow::anyhow!("{publish_status}: {e}"))?;
        }
    }
    for (sibling_state, refused) in [("running", true), ("won", false), ("lost", false), ("failed", false)] {
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'race', 'in_progress', $2) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        let finished = Uuid::new_v4();
        let sibling = Uuid::new_v4();
        insert_session(&pool, finished, agent, "task", "active", Some(task), None, Some("cli-a"), None, None).await?;
        insert_session(&pool, sibling, agent, "task", "active", Some(task), None, Some("cli-b"), None, None).await?;
        sqlx::query("UPDATE agent_sessions SET attempt = 1, attempt_state = 'finished' WHERE id = $1").bind(finished).execute(&pool).await?;
        sqlx::query("UPDATE agent_sessions SET attempt = 2, attempt_state = $2 WHERE id = $1").bind(sibling).bind(sibling_state).execute(&pool).await?;
        let session = store.get_session(finished).await?.expect("attempt session");
        let sent = store.start_followup(&session, "one more thing", "Ana", false).await;
        if refused {
            let error = sent.expect_err(sibling_state).to_string();
            assert!(error.contains("other attempts are still running"), "{sibling_state}: {error}");
        } else {
            sent.map_err(|e| anyhow::anyhow!("{sibling_state}: {e}"))?;
        }
    }
    Ok(())
}

#[tokio::test]
async fn a_cancelled_review_puts_its_quest_back_in_review() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("ana-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Cut', 'codex', 'gpt') RETURNING id")
        .bind(format!("cut-{tag}"))
        .fetch_one(&pool)
        .await?;
    let quest = |status: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'review me', $3, $2) RETURNING id",
            )
            .bind(user)
            .bind(agent)
            .bind(status)
            .fetch_one(&pool)
            .await
        }
    };
    let cases: [(&str, Option<serde_json::Value>, &str, bool); 7] = [
        ("cancelled", None, "in_progress", true),
        ("cancelled", Some(serde_json::json!({ "manual": true })), "in_progress", false),
        ("cancelled", Some(serde_json::json!({ "compare": [Uuid::new_v4()] })), "in_progress", false),
        ("failed", None, "in_progress", false),
        ("timed_out", None, "in_progress", false),
        ("cancelled", None, "done", false),
        ("cancelled", None, "cancelled", false),
    ];
    let mut expected = Vec::new();
    for (run_status, asked_by, quest_status, moves) in cases {
        let task = quest(quest_status).await?;
        let parent = Uuid::new_v4();
        let review = Uuid::new_v4();
        insert_session(&pool, parent, agent, "task", "active", Some(task), None, Some("cli-task"), None, None).await?;
        insert_session(&pool, review, agent, "review", "active", Some(task), Some(parent), Some("cli-review"), None, asked_by).await?;
        let run = insert_run(&pool, review, agent, Some(task), "review", run_status, None).await?;
        sqlx::query("UPDATE session_runs SET error = 'Organization suspended' WHERE id = $1").bind(run).execute(&pool).await?;
        expected.push((task, quest_status, moves));
    }
    let merged = quest("in_progress").await?;
    sqlx::query(
        "UPDATE agent_tasks SET pr_url = 'https://github.com/acme/app/pull/9', merged_pr_url = 'https://github.com/acme/app/pull/9' WHERE id = $1",
    )
    .bind(merged)
    .execute(&pool)
    .await?;
    sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', 'done')").bind(merged).execute(&pool).await?;
    let merged_parent = Uuid::new_v4();
    let merged_review = Uuid::new_v4();
    insert_session(&pool, merged_parent, agent, "task", "active", Some(merged), None, Some("cli-task"), None, None).await?;
    insert_session(&pool, merged_review, agent, "review", "active", Some(merged), Some(merged_parent), Some("cli-review"), None, None).await?;
    insert_run(&pool, merged_review, agent, Some(merged), "review", "cancelled", None).await?;
    expected.push((merged, "in_progress", false));
    let busy = quest("in_progress").await?;
    let busy_parent = Uuid::new_v4();
    let busy_review = Uuid::new_v4();
    insert_session(&pool, busy_parent, agent, "task", "active", Some(busy), None, Some("cli-task"), None, None).await?;
    insert_session(&pool, busy_review, agent, "review", "active", Some(busy), Some(busy_parent), Some("cli-review"), None, None).await?;
    insert_run(&pool, busy_review, agent, Some(busy), "review", "cancelled", None).await?;
    insert_run(&pool, busy_parent, agent, Some(busy), "followup", "queued", None).await?;
    expected.push((busy, "in_progress", false));

    let settled = store.settle_cancelled_reviews().await?;
    for (task, before, moves) in expected {
        let status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1").bind(task).fetch_one(&pool).await?;
        assert_eq!(status, if moves { "review" } else { before }, "{before}");
        assert_eq!(settled.contains(&task), moves, "{before}");
        let events: Vec<serde_json::Value> = sqlx::query_scalar("SELECT payload FROM world_events WHERE task_id = $1 AND type = 'review.finished'")
            .bind(task)
            .fetch_all(&pool)
            .await?;
        assert_eq!(events.len(), usize::from(moves), "{before}");
        if moves {
            assert_eq!(events[0]["cancelled"], true);
            assert_eq!(events[0]["review"]["verdict"], "review cancelled");
            assert_eq!(events[0]["review"]["summary"], "Organization suspended");
            let woken: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'review.finished' AND payload->>'task_id' = $2")
                .bind(agent)
                .bind(task.to_string())
                .fetch_one(&pool)
                .await?;
            assert_eq!(woken, 1);
        }
    }
    assert!(store.settle_cancelled_reviews().await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn quests_with_a_merged_pr_settle_as_done_unless_work_is_running() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("merged-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Mer', 'codex', 'gpt', $2) RETURNING id")
        .bind(format!("mer-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
    let cases = [
        ("review", Some("https://github.com/o/r/pull/1"), "done", None, Some("https://github.com/o/r/pull/1"), "done", true),
        ("in_progress", Some("https://github.com/o/r/pull/2"), "done", None, Some("https://github.com/o/r/pull/2"), "done", true),
        ("review", Some("https://github.com/o/r/pull/3"), "active", None, Some("https://github.com/o/r/pull/3"), "done", true),
        ("review", None, "done", None, None, "review", false),
        ("failed", Some("https://github.com/o/r/pull/5"), "done", None, Some("https://github.com/o/r/pull/5"), "done", true),
        ("cancelled", Some("https://github.com/o/r/pull/6"), "done", None, Some("https://github.com/o/r/pull/6"), "cancelled", false),
        ("in_progress", Some("https://github.com/o/r/pull/7"), "done", Some("running"), Some("https://github.com/o/r/pull/7"), "in_progress", false),
        ("review", Some("https://github.com/o/r/pull/8"), "done", Some("completed"), Some("https://github.com/o/r/pull/8"), "done", true),
        ("done", Some("https://github.com/o/r/pull/9"), "done", None, None, "done", false),
        ("failed", Some("https://github.com/o/r/pull/10"), "done", None, None, "failed", false),
        ("review", Some("https://github.com/o/r/pull/11"), "done", None, Some("https://github.com/o/r/pull/12"), "review", false),
    ];
    let mut tasks = Vec::new();
    for (status, pr, merge, run, merged_pr, expected, settles) in cases {
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url) VALUES ($1, 'ship it', $2, $3, $4) RETURNING id",
        )
        .bind(user)
        .bind(status)
        .bind(agent)
        .bind(pr)
        .fetch_one(&pool)
        .await?;
        sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(task).execute(&pool).await?;
        sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', $2)").bind(task).bind(merge).execute(&pool).await?;
        sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'tests', 'work', 'pending')").bind(task).execute(&pool).await?;
        if let Some(merged_pr) = merged_pr {
            sqlx::query("UPDATE agent_tasks SET merged_pr_url = $2 WHERE id = $1")
                .bind(task)
                .bind(merged_pr)
                .execute(&pool)
                .await?;
        }
        if let Some(run) = run {
            let session = Uuid::new_v4();
            insert_session(&pool, session, agent, "task", "active", Some(task), None, Some("cli-task"), None, None).await?;
            insert_run(&pool, session, agent, Some(task), "followup", run, None).await?;
        }
        tasks.push((task, expected, settles));
    }
    let (merged_card, merged_continuation) = insert_closure_clarification(&pool, agent, tasks[0].0).await?;
    let settled = store.settle_merged_quests().await?;
    for (task, expected, settles) in tasks {
        let status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1").bind(task).fetch_one(&pool).await?;
        assert_eq!(status, expected);
        assert_eq!(settled.contains(&task), settles);
        let open_work: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM task_milestones WHERE task_id = $1 AND kind = 'work' AND status = 'pending'")
            .bind(task)
            .fetch_one(&pool)
            .await?;
        assert_eq!(open_work, i64::from(!settles));
    }
    let merged_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(merged_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(merged_answers, 1);
    let merged_continuation_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(merged_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(merged_continuation_status, "done");
    assert!(store.settle_merged_quests().await?.iter().all(|id| !settled.contains(id)));
    let merged_answers_after_retry: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(merged_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(merged_answers_after_retry, 1);
    Ok(())
}

#[tokio::test]
async fn confirmed_pr_results_settle_every_quest_state_once() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(2).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("pr-results-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Mer', 'codex', 'gpt', $2) RETURNING id")
        .bind(format!("pr-results-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
    let mut tasks = Vec::new();
    for (index, status) in ["failed", "failed", "review"].into_iter().enumerate() {
        let pr = format!("https://github.com/o/r/pull/{}", index + 20);
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url, error_message)
             VALUES ($1, 'ship it', $2, $3, $4, 'earlier failure') RETURNING id",
        )
        .bind(user)
        .bind(status)
        .bind(agent)
        .bind(&pr)
        .fetch_one(&pool)
        .await?;
        sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(task).execute(&pool).await?;
        sqlx::query(
            "INSERT INTO task_milestones (task_id, title, kind, status)
             VALUES ($1, 'work', 'work', 'pending'), ($1, 'merge', 'merge', 'active')",
        )
        .bind(task)
        .execute(&pool)
        .await?;
        if index == 1 {
            let session = Uuid::new_v4();
            insert_session(&pool, session, agent, "task", "failed", Some(task), None, Some("cli-task"), None, None).await?;
            let run = insert_run(&pool, session, agent, Some(task), "task", "timed_out", None).await?;
            sqlx::query("UPDATE session_runs SET cause = 'timed_out' WHERE id = $1").bind(run).execute(&pool).await?;
        }
        assert!(store.settle_pr(task, &pr, true).await?);
        assert!(store.settle_pr(task, &pr, true).await?);
        assert!(!store.settle_pr(task, &pr, false).await?);
        tasks.push(task);
    }
    for task in &tasks {
        let state: (String, Option<String>, i64, i64) = sqlx::query_as(
            "SELECT t.status, t.error_message, COUNT(*) FILTER (WHERE m.status = 'done'), COUNT(*) FILTER (WHERE m.status = 'skipped')
             FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id
             WHERE t.id = $1 GROUP BY t.id",
        )
        .bind(*task)
        .fetch_one(&pool)
        .await?;
        assert_eq!((state.0.as_str(), state.1, state.2, state.3), ("done", None, 1, 1));
        let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_events WHERE task_id = $1 AND type = 'task.merged'")
            .bind(*task)
            .fetch_one(&pool)
            .await?;
        assert_eq!(events, 1);
    }

    let work_pr = "https://github.com/o/r/pull/29";
    let work_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url)
         VALUES ($1, 'work states', 'failed', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(work_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(work_task).execute(&pool).await?;
    sqlx::query(
        "INSERT INTO task_milestones (task_id, title, kind, status, detail, done_at)
         VALUES ($1, 'merge', 'merge', 'active', 'Waiting', NULL),
                ($1, 'pending work', 'work', 'pending', 'Not started', NULL),
                ($1, 'active work', 'work', 'active', 'In progress', NULL),
                ($1, 'done work', 'work', 'done', 'Passed', TIMESTAMPTZ '2024-01-01 00:00:00+00'),
                ($1, 'failed work', 'work', 'failed', 'Failed check', TIMESTAMPTZ '2024-01-02 00:00:00+00')",
    )
    .bind(work_task)
    .execute(&pool)
    .await?;
    assert!(store.settle_pr(work_task, work_pr, true).await?);
    type WorkMilestoneState = (String, String, Option<String>, Option<DateTime<Utc>>, DateTime<Utc>);
    let work_states: Vec<WorkMilestoneState> = sqlx::query_as(
        "SELECT title, status, detail, done_at, updated_at FROM task_milestones WHERE task_id = $1 ORDER BY title",
    )
    .bind(work_task)
    .fetch_all(&pool)
    .await?;
    let state = |title: &str| work_states.iter().find(|row| row.0 == title).expect("milestone");
    assert_eq!((state("merge").1.as_str(), state("merge").2.as_deref()), ("done", Some("Merged")));
    assert!(state("merge").3.is_some());
    assert_eq!((state("pending work").1.as_str(), state("pending work").2.as_deref(), state("pending work").3), ("skipped", Some("Not started"), None));
    assert_eq!((state("active work").1.as_str(), state("active work").2.as_deref(), state("active work").3), ("skipped", Some("In progress"), None));
    assert_eq!((state("done work").1.as_str(), state("done work").2.as_deref(), state("done work").3.map(|at| at.date_naive().to_string())), ("done", Some("Passed"), Some("2024-01-01".into())));
    assert_eq!((state("failed work").1.as_str(), state("failed work").2.as_deref(), state("failed work").3.map(|at| at.date_naive().to_string())), ("failed", Some("Failed check"), Some("2024-01-02".into())));
    let updated: Vec<(String, DateTime<Utc>)> = work_states.iter().map(|row| (row.0.clone(), row.4)).collect();
    assert!(store.settle_pr(work_task, work_pr, true).await?);
    let updated_again: Vec<(String, DateTime<Utc>)> =
        sqlx::query_as("SELECT title, updated_at FROM task_milestones WHERE task_id = $1 ORDER BY title")
            .bind(work_task)
            .fetch_all(&pool)
            .await?;
    assert_eq!(updated_again, updated);

    let owner_tasks = store.owner_tasks(user, None, Some(agent), false, 30).await?;
    let agent_tasks = store.agent_tasks(Some(agent), false, 30).await?;
    for task in &tasks {
        assert!(owner_tasks.iter().any(|row| row.id == *task && row.status == "done"));
        assert!(agent_tasks.iter().any(|row| row.id == *task && row.status == "done"));
        let card_status: String = sqlx::query_scalar(
            "SELECT meta->>'status' FROM agent_messages WHERE meta->>'task_id' = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(task.to_string())
        .fetch_one(&pool)
        .await?;
        assert_eq!(card_status, "done");
    }

    let webhook_pr = "https://github.com/acme/Castle/pull/34";
    let webhook_payload_pr = "https://github.com/acme/castle/pull/34";
    let webhook_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch, pr_url, pr_number, error_message)
         VALUES ($1, 'webhook merge', 'failed', $2, 'https://github.com/acme/castle.git', 'mer-34/fix', $3, 34, 'earlier failure') RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(webhook_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(webhook_task).execute(&pool).await?;
    sqlx::query(
        "INSERT INTO task_milestones (task_id, title, kind, status)
         VALUES ($1, 'work', 'work', 'pending'), ($1, 'merge', 'merge', 'active')",
    )
    .bind(webhook_task)
    .execute(&pool)
    .await?;
    assert!(store
        .settle_pr_from_webhook(webhook_task, webhook_result(webhook_payload_pr, "acme/castle", "mer-35/fix", 34, true, None))
        .await?);
    assert!(!store
        .settle_pr_from_webhook(webhook_task, webhook_result(webhook_payload_pr, "acme/castle", "mer-35/fix", 35, true, None))
        .await?);
    sqlx::query("UPDATE agent_tasks SET repo = 'acme/other', pr_number = 999 WHERE id = $1")
        .bind(webhook_task)
        .execute(&pool)
        .await?;
    let webhook_db = crate::db::Database::connect(&url).await?;
    assert_eq!(
        webhook_db
            .find_task_by_branch("acme/castle", "mer-34/fix-2", Some(webhook_payload_pr))
            .await?
            .map(|task| task.id),
        Some(webhook_task)
    );
    assert!(webhook_db
        .find_task_by_branch(
            "acme/other",
            "mer-34/fix",
            Some("https://github.com/acme/other/pull/34"),
        )
        .await?
        .is_none());
    assert_eq!(
        webhook_db
            .find_task_by_branch("acme/other", "mer-34/fix", None)
            .await?
            .map(|task| task.id),
        Some(webhook_task)
    );
    assert!(store
        .settle_pr_from_webhook(webhook_task, webhook_result(webhook_payload_pr, "acme/castle", "mer-34/fix", 34, true, None))
        .await?);
    let webhook_state: (String, Option<String>, Option<String>, Option<i32>, i64, i64) = sqlx::query_as(
        "SELECT t.status, t.error_message, t.pr_url, t.pr_number,
                COUNT(*) FILTER (WHERE m.status = 'done'), COUNT(*) FILTER (WHERE m.status = 'skipped')
         FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id
         WHERE t.id = $1 GROUP BY t.id",
    )
    .bind(webhook_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(webhook_state, ("done".into(), None, Some(webhook_pr.into()), Some(34), 1, 1));
    let webhook_card: (String, String) = sqlx::query_as(
        "SELECT meta->>'status', meta->>'pr_url' FROM agent_messages
         WHERE meta->>'task_id' = $1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(webhook_task.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(webhook_card, ("done".into(), webhook_pr.into()));

    let closed_webhook_pr = "https://github.com/acme/castle/pull/38";
    let closed_webhook: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch, error_message)
         VALUES ($1, 'webhook close', 'failed', $2, 'acme/castle', 'mer-38/fix', 'earlier failure') RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(closed_webhook).execute(&pool).await?;
    sqlx::query(
        "INSERT INTO task_milestones (task_id, title, kind, status, detail, done_at)
         VALUES ($1, 'work', 'work', 'done', 'Built', NOW()),
                ($1, 'merge', 'merge', 'skipped', 'No pull request was opened', NULL)",
    )
    .bind(closed_webhook)
    .execute(&pool)
    .await?;
    let first_closed_at = Utc::now() - Duration::minutes(5);
    assert!(!store
        .settle_pr_from_webhook(closed_webhook, webhook_result(closed_webhook_pr, "acme/castle", "mer-39/fix", 38, false, None))
        .await?);
    assert!(!store
        .settle_pr_from_webhook(closed_webhook, webhook_result(closed_webhook_pr, "acme/other", "mer-38/fix", 38, false, None))
        .await?);
    assert!(store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, Some(first_closed_at)),
        )
        .await?);
    assert!(store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, Some(first_closed_at)),
        )
        .await?);
    type ClosedWebhookState = (
        String,
        Option<String>,
        Option<String>,
        Option<i32>,
        String,
        Option<String>,
        String,
        Option<String>,
    );
    let closed_webhook_state: ClosedWebhookState = sqlx::query_as(
        "SELECT t.status, t.error_message, t.pr_url, t.pr_number,
                merge.status, merge.data->>'closed_pr_url', work.status, work.detail
         FROM agent_tasks t
         JOIN task_milestones merge ON merge.task_id = t.id AND merge.kind = 'merge'
         JOIN task_milestones work ON work.task_id = t.id AND work.kind = 'work'
         WHERE t.id = $1",
    )
    .bind(closed_webhook)
    .fetch_one(&pool)
    .await?;
    assert_eq!(
        closed_webhook_state,
        (
            "failed".into(),
            Some(super::PR_CLOSED_ERROR.into()),
            Some(closed_webhook_pr.into()),
            Some(38),
            "failed".into(),
            Some(closed_webhook_pr.into()),
            "done".into(),
            Some("Built".into()),
        )
    );
    let closed_webhook_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE task_id = $1 AND type = 'task.pr_closed' AND payload->>'pr_url' = $2",
    )
    .bind(closed_webhook)
    .bind(closed_webhook_pr)
    .fetch_one(&pool)
    .await?;
    assert_eq!(closed_webhook_events, 1);
    let milestone_store = MilestoneStore::new(pool.clone());
    let reopened_at = first_closed_at + Duration::minutes(2);
    assert!(milestone_store.rearm_open_pr(closed_webhook, closed_webhook_pr, reopened_at).await?);
    assert!(!milestone_store.rearm_open_pr(closed_webhook, closed_webhook_pr, reopened_at).await?);
    assert!(!milestone_store
        .rearm_open_pr(closed_webhook, closed_webhook_pr, reopened_at - Duration::seconds(1))
        .await?);
    assert!(!store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, Some(first_closed_at)),
        )
        .await?);
    let ordered_open_state: (String, String, f64, String) = sqlx::query_as(
        "SELECT t.status, m.status, (m.data->>'recheck_after')::double precision, m.data->>'recheck_pr_url'
         FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id AND m.kind = 'merge'
         WHERE t.id = $1",
    )
    .bind(closed_webhook)
    .fetch_one(&pool)
    .await?;
    assert_eq!((ordered_open_state.0.as_str(), ordered_open_state.1.as_str(), ordered_open_state.3.as_str()), ("failed", "active", closed_webhook_pr));
    assert!((ordered_open_state.2 - reopened_at.timestamp_micros() as f64 / 1_000_000.0).abs() <= 0.000001);
    assert!(milestone_store.retry_check_now(closed_webhook).await?);
    assert!(!store
        .settle_pr_from_webhook(closed_webhook, webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, None))
        .await?);
    assert!(!store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, Some(first_closed_at)),
        )
        .await?);
    let rechecked_state: (String, String) = sqlx::query_as(
        "SELECT t.status, m.status FROM agent_tasks t
         JOIN task_milestones m ON m.task_id = t.id AND m.kind = 'merge' WHERE t.id = $1",
    )
    .bind(closed_webhook)
    .fetch_one(&pool)
    .await?;
    assert_eq!(rechecked_state, ("failed".into(), "active".into()));
    let later_closed_at = Utc::now();
    assert!(store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(
                "https://github.com/acme/CASTLE/pull/38",
                "acme/CASTLE",
                "mer-38/fix",
                38,
                false,
                Some(later_closed_at),
            ),
        )
        .await?);
    let closed_webhook_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE task_id = $1 AND type = 'task.pr_closed' AND payload->>'pr_url' = $2",
    )
    .bind(closed_webhook)
    .bind(closed_webhook_pr)
    .fetch_one(&pool)
    .await?;
    assert_eq!(closed_webhook_events, 2);
    assert!(store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(
                "https://github.com/acme/CASTLE/pull/38",
                "acme/CASTLE",
                "mer-38/fix",
                38,
                false,
                Some(later_closed_at),
            ),
        )
        .await?);
    let replayed_close_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE task_id = $1 AND type = 'task.pr_closed' AND payload->>'pr_url' = $2",
    )
    .bind(closed_webhook)
    .bind(closed_webhook_pr)
    .fetch_one(&pool)
    .await?;
    assert_eq!(replayed_close_events, 2);
    sqlx::query("UPDATE agent_tasks SET status = 'review' WHERE id = $1")
        .bind(closed_webhook)
        .execute(&pool)
        .await?;
    assert!(!store
        .settle_pr_from_webhook(
            closed_webhook,
            webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, Some(later_closed_at)),
        )
        .await?);
    sqlx::query("UPDATE agent_tasks SET status = 'failed' WHERE id = $1")
        .bind(closed_webhook)
        .execute(&pool)
        .await?;
    let saved_closed_at: f64 = sqlx::query_scalar(
        "SELECT (data->>'closed_at')::double precision FROM task_milestones WHERE task_id = $1 AND kind = 'merge'",
    )
    .bind(closed_webhook)
    .fetch_one(&pool)
    .await?;
    assert!((saved_closed_at - later_closed_at.timestamp_millis() as f64 / 1000.0).abs() < 0.001);
    assert!(milestone_store.retry_check_now(closed_webhook).await?);
    let retry_order: (f64, f64) = sqlx::query_as(
        "SELECT (data->>'closed_at')::double precision, (data->>'recheck_after')::double precision
         FROM task_milestones WHERE task_id = $1 AND kind = 'merge'",
    )
    .bind(closed_webhook)
    .fetch_one(&pool)
    .await?;
    assert_eq!(retry_order.0, saved_closed_at);
    assert!(retry_order.1 >= retry_order.0);
    assert!(store
        .settle_pr_from_webhook(closed_webhook, webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, true, None))
        .await?);
    assert!(!store
        .settle_pr_from_webhook(closed_webhook, webhook_result(closed_webhook_pr, "acme/castle", "mer-38/fix", 38, false, None))
        .await?);
    let reopened_state: (String, Option<String>, Option<String>, String) = sqlx::query_as(
        "SELECT t.status, t.error_message, t.merged_pr_url, m.status
         FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id AND m.kind = 'merge'
         WHERE t.id = $1",
    )
    .bind(closed_webhook)
    .fetch_one(&pool)
    .await?;
    assert_eq!(reopened_state, ("done".into(), None, Some(closed_webhook_pr.into()), "done".into()));
    let terminal_close_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE task_id = $1 AND type = 'task.pr_closed' AND payload->>'pr_url' = $2",
    )
    .bind(closed_webhook)
    .bind(closed_webhook_pr)
    .fetch_one(&pool)
    .await?;
    assert_eq!(terminal_close_events, 2);

    let manual_skip_pr = "https://github.com/acme/castle/pull/40";
    let manual_skip: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch)
         VALUES ($1, 'manual skip', 'failed', $2, 'acme/castle', 'mer-40/fix') RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(manual_skip).execute(&pool).await?;
    sqlx::query(
        "INSERT INTO task_milestones (task_id, title, kind, status, detail)
         VALUES ($1, 'merge', 'merge', 'skipped', 'Not applicable')",
    )
    .bind(manual_skip)
    .execute(&pool)
    .await?;
    assert!(store
        .settle_pr_from_webhook(manual_skip, webhook_result(manual_skip_pr, "acme/castle", "mer-40/fix", 40, false, None))
        .await?);
    let manual_skip_state: (String, Option<String>, String, Option<String>) = sqlx::query_as(
        "SELECT t.status, t.error_message, m.status, m.detail
         FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id AND m.kind = 'merge'
         WHERE t.id = $1",
    )
    .bind(manual_skip)
    .fetch_one(&pool)
    .await?;
    assert_eq!(manual_skip_state, ("failed".into(), Some(super::PR_CLOSED_ERROR.into()), "skipped".into(), Some("Not applicable".into())));

    let different_pr = "https://github.com/acme/castle/pull/36";
    let different: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch, pr_url, pr_number)
         VALUES ($1, 'different PR', 'failed', $2, 'acme/castle', 'mer-35/fix', $3, 36) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(different_pr)
    .fetch_one(&pool)
    .await?;
    assert!(!store
        .settle_pr_from_webhook(
            different,
            webhook_result("https://github.com/acme/castle/pull/35", "acme/castle", "mer-35/fix", 35, true, None),
        )
        .await?);
    assert!(!store
        .settle_pr_from_webhook(
            different,
            webhook_result("https://github.com/acme/castle/pull/35", "acme/castle", "mer-35/fix", 35, false, None),
        )
        .await?);
    let different_state: (String, Option<String>, Option<i32>) =
        sqlx::query_as("SELECT status, pr_url, pr_number FROM agent_tasks WHERE id = $1")
            .bind(different)
            .fetch_one(&pool)
            .await?;
    assert_eq!(different_state, ("failed".into(), Some(different_pr.into()), Some(36)));

    let cancelled_webhook: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch)
         VALUES ($1, 'cancelled webhook', 'cancelled', $2, 'acme/castle', 'mer-37/fix') RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert!(!store
        .settle_pr_from_webhook(
            cancelled_webhook,
            webhook_result("https://github.com/acme/castle/pull/37", "acme/castle", "mer-37/fix", 37, false, None),
        )
        .await?);
    assert!(!store
        .settle_pr_from_webhook(
            cancelled_webhook,
            webhook_result("https://github.com/acme/castle/pull/37", "acme/castle", "mer-37/fix", 37, true, None),
        )
        .await?);
    let cancelled_webhook_state: (String, Option<String>, Option<i32>) =
        sqlx::query_as("SELECT status, pr_url, pr_number FROM agent_tasks WHERE id = $1")
            .bind(cancelled_webhook)
            .fetch_one(&pool)
            .await?;
    assert_eq!(cancelled_webhook_state, ("cancelled".into(), None, None));

    let done_webhook_pr = "https://github.com/acme/castle/pull/39";
    let done_webhook: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch, pr_url, pr_number)
         VALUES ($1, 'done webhook', 'done', $2, 'acme/castle', 'mer-39/fix', $3, 39) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(done_webhook_pr)
    .fetch_one(&pool)
    .await?;
    assert!(!store
        .settle_pr_from_webhook(done_webhook, webhook_result(done_webhook_pr, "acme/castle", "mer-39/fix", 39, false, None))
        .await?);
    let done_webhook_state: (String, Option<String>, Option<String>) =
        sqlx::query_as("SELECT status, error_message, merged_pr_url FROM agent_tasks WHERE id = $1")
            .bind(done_webhook)
            .fetch_one(&pool)
            .await?;
    assert_eq!(done_webhook_state, ("done".into(), None, None));

    let cancelled_pr = "https://github.com/o/r/pull/30";
    let cancelled: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url) VALUES ($1, 'cancelled', 'cancelled', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(cancelled_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(cancelled).execute(&pool).await?;
    sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', 'active')")
        .bind(cancelled)
        .execute(&pool)
        .await?;
    assert!(!store.settle_pr(cancelled, cancelled_pr, true).await?);
    let cancelled_state: (String, String) = sqlx::query_as(
        "SELECT t.status, m.status FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id WHERE t.id = $1",
    )
    .bind(cancelled)
    .fetch_one(&pool)
    .await?;
    assert_eq!(cancelled_state, ("cancelled".into(), "active".into()));

    let closed_pr = "https://github.com/o/r/pull/31";
    let closed: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url) VALUES ($1, 'closed', 'failed', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(closed_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(closed).execute(&pool).await?;
    sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', 'active')")
        .bind(closed)
        .execute(&pool)
        .await?;
    assert!(store.settle_pr(closed, closed_pr, false).await?);
    let closed_state: (String, Option<String>, String, Option<String>) = sqlx::query_as(
        "SELECT t.status, t.error_message, m.status, m.data->>'closed_pr_url'
         FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id WHERE t.id = $1",
    )
    .bind(closed)
    .fetch_one(&pool)
    .await?;
    assert_eq!(closed_state, ("failed".into(), Some(super::PR_CLOSED_ERROR.into()), "failed".into(), Some(closed_pr.into())));

    let team: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_teams (owner_user_id, name, slug, lead_agent_id) VALUES ($1, 'Merge team', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(format!("merge-team-{tag}"))
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let parent_cases = [
        ("active solo parent", None, "in_progress", None, "done", None),
        ("failed solo parent", None, "failed", Some("earlier failure"), "done", None),
        ("cancelled solo parent", None, "cancelled", Some("cancelled earlier"), "cancelled", Some("cancelled earlier")),
        ("failed team parent", Some(team), "failed", Some("earlier failure"), "done", None),
        ("cancelled team parent", Some(team), "cancelled", Some("cancelled earlier"), "cancelled", Some("cancelled earlier")),
    ];
    for (index, (title, team_id, initial_status, initial_error, expected_status, expected_error)) in parent_cases.into_iter().enumerate() {
        let parent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, error_message, assigned_agent_id, team_id)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        )
        .bind(user)
        .bind(title)
        .bind(initial_status)
        .bind(initial_error)
        .bind(agent)
        .bind(team_id)
        .fetch_one(&pool)
        .await?;
        let first: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id, team_id)
             VALUES ($1, 'first', 'in_progress', $2, $3, $4) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .bind(parent)
        .bind(team_id)
        .fetch_one(&pool)
        .await?;
        let child_pr = format!("https://github.com/o/r/pull/{}", index + 32);
        let child: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id, team_id, pr_url)
             VALUES ($1, 'last', 'failed', $2, $3, $4, $5) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .bind(parent)
        .bind(team_id)
        .bind(&child_pr)
        .fetch_one(&pool)
        .await?;
        sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(child).execute(&pool).await?;
        sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', 'active')")
            .bind(child)
            .execute(&pool)
            .await?;
        sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1").bind(first).execute(&pool).await?;
        let parent_before: (String, Option<String>) =
            sqlx::query_as("SELECT status, error_message FROM agent_tasks WHERE id = $1")
                .bind(parent)
                .fetch_one(&pool)
                .await?;
        assert_eq!(parent_before, (initial_status.into(), initial_error.map(str::to_string)), "{title}");
        assert!(store.settle_pr(child, &child_pr, true).await?);
        assert!(store.settle_pr(child, &child_pr, true).await?);
        let parent_state: (String, Option<String>) =
            sqlx::query_as("SELECT status, error_message FROM agent_tasks WHERE id = $1")
                .bind(parent)
                .fetch_one(&pool)
                .await?;
        assert_eq!(parent_state, (expected_status.into(), expected_error.map(str::to_string)), "{title}");
        let auto_closed: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM world_events
             WHERE task_id = $1 AND type = 'task.finished' AND payload->>'auto_closed' = 'true'",
        )
        .bind(parent)
        .fetch_one(&pool)
        .await?;
        assert_eq!(auto_closed, i64::from(expected_status == "done"), "{title}");
    }

    let runner_owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Device owner', 'write') RETURNING id")
        .bind(format!("pr-runner-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let runner = Uuid::new_v4();
    let token_hash = [runner.as_bytes().as_slice(), runner.as_bytes().as_slice()].concat();
    sqlx::query(
        "INSERT INTO world_runners (id, owner_user_id, name, token_hash, status) VALUES ($1, $2, 'Runner', $3, 'online')",
    )
    .bind(runner)
    .bind(runner_owner)
    .bind(token_hash)
    .execute(&pool)
    .await?;
    let runner_agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, runner_id) VALUES ($1, 'Runner agent', 'codex', 'gpt', $2, $3) RETURNING id",
    )
    .bind(format!("pr-runner-{tag}"))
    .bind(runner_owner)
    .bind(runner)
    .fetch_one(&pool)
    .await?;
    let team_pr = "https://github.com/o/r/pull/33";
    let team_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url) VALUES ($1, 'team task', 'failed', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(runner_agent)
    .bind(team_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(team_task).execute(&pool).await?;
    sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', 'active')")
        .bind(team_task)
        .execute(&pool)
        .await?;
    assert!(store.settle_pr_from_runner(team_task, team_pr, true, runner).await?);

    let stale_runner_pr = "https://github.com/o/r/pull/44";
    let stale_runner_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, pr_url)
         VALUES ($1, 'stale runner close', 'failed', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(runner_agent)
    .bind(stale_runner_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1").bind(stale_runner_task).execute(&pool).await?;
    let runner_claimed_at = Utc::now() - Duration::minutes(2);
    sqlx::query(
        "INSERT INTO task_milestones (task_id, title, kind, status, detail, data)
         VALUES ($1, 'merge', 'merge', 'active', 'Waiting for review',
           jsonb_build_object(
             'runner_pr_claimed_at', EXTRACT(EPOCH FROM $2::timestamptz),
             'runner_pr_claimed_url', $3::text
           ))",
    )
    .bind(stale_runner_task)
    .bind(runner_claimed_at)
    .bind(stale_runner_pr)
    .execute(&pool)
    .await?;
    let runner_reopened_at = runner_claimed_at + Duration::minutes(1);
    assert!(MilestoneStore::new(pool.clone())
        .rearm_open_pr(stale_runner_task, stale_runner_pr, runner_reopened_at)
        .await?);
    assert!(!store
        .settle_pr_from_runner_observed(stale_runner_task, stale_runner_pr, false, runner, Some(runner_claimed_at))
        .await?);
    let fresh_runner_claim = runner_reopened_at + Duration::minutes(1);
    sqlx::query(
        "UPDATE task_milestones
         SET data = data || jsonb_build_object(
           'runner_pr_claimed_at', EXTRACT(EPOCH FROM $2::timestamptz),
           'runner_pr_claimed_url', $3::text
         )
         WHERE task_id = $1 AND kind = 'merge'",
    )
    .bind(stale_runner_task)
    .bind(fresh_runner_claim)
    .bind("https://github.com/other/r/pull/44")
    .execute(&pool)
    .await?;
    assert!(!store
        .settle_pr_from_runner_observed(stale_runner_task, stale_runner_pr, false, runner, Some(fresh_runner_claim))
        .await?);
    sqlx::query(
        "UPDATE task_milestones SET data = jsonb_set(data, '{runner_pr_claimed_url}', to_jsonb($2::text))
         WHERE task_id = $1 AND kind = 'merge'",
    )
    .bind(stale_runner_task)
    .bind(stale_runner_pr)
    .execute(&pool)
    .await?;
    assert!(store
        .settle_pr_from_runner_observed(stale_runner_task, stale_runner_pr, false, runner, Some(fresh_runner_claim))
        .await?);
    assert!(store
        .settle_pr_from_runner_observed(stale_runner_task, stale_runner_pr, false, runner, Some(fresh_runner_claim))
        .await?);
    Ok(())
}

#[tokio::test]
async fn a_quest_counts_as_merged_only_with_evidence_for_its_recorded_pr() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("ana-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let pr = "https://github.com/acme/app/pull/7";
    let cases = [
        ("done quest with no evidence", "done", Some(pr), None, None, false),
        ("done milestone with no evidence", "review", Some(pr), Some("done"), None, false),
        ("matching merge evidence", "review", Some(pr), Some("done"), Some(pr), true),
        ("merge evidence for an old PR", "done", Some(pr), Some("done"), Some("https://github.com/acme/app/pull/6"), false),
        ("done without a pr", "done", None, None, Some(pr), false),
        ("cancelled quest", "cancelled", Some(pr), Some("done"), Some(pr), false),
    ];
    for (name, status, pr_url, milestone, merged_pr, merged) in cases {
        let task: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, status, pr_url) VALUES ($1, 'quest', $2, $3) RETURNING id")
            .bind(user)
            .bind(status)
            .bind(pr_url)
            .fetch_one(&pool)
            .await?;
        if let Some(milestone) = milestone {
            sqlx::query("INSERT INTO task_milestones (task_id, title, kind, status) VALUES ($1, 'merge', 'merge', $2)")
                .bind(task)
                .bind(milestone)
                .execute(&pool)
                .await?;
        }
        if let Some(merged_pr) = merged_pr {
            sqlx::query("UPDATE agent_tasks SET merged_pr_url = $2 WHERE id = $1")
                .bind(task)
                .bind(merged_pr)
                .execute(&pool)
                .await?;
        }
        let found = store.quest_merged_pr(task).await?;
        assert_eq!(found.is_some(), merged, "{name}");
        if merged {
            assert_eq!(found.as_deref(), Some(pr), "{name}");
        }
    }
    let unassigned: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, pr_url) VALUES ($1, 'unassigned', 'failed', $2) RETURNING id",
    )
    .bind(user)
    .bind(pr)
    .fetch_one(&pool)
    .await?;
    assert!(store.settle_pr(unassigned, pr, true).await?);
    let merge_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE task_id = $1 AND type = 'task.merged'",
    )
    .bind(unassigned)
    .fetch_one(&pool)
    .await?;
    assert_eq!(merge_events, 0);
    sqlx::query("DELETE FROM world_events WHERE task_id = $1")
        .bind(unassigned)
        .execute(&pool)
        .await?;
    assert_eq!(store.quest_merged_pr(unassigned).await?.as_deref(), Some(pr));
    sqlx::query("UPDATE agent_tasks SET status = 'failed', error_message = 'late failure' WHERE id = $1")
        .bind(unassigned)
        .execute(&pool)
        .await?;
    assert!(!store.settle_pr(unassigned, pr, false).await?);
    let recorded: (String, Option<String>) = sqlx::query_as("SELECT status, error_message FROM agent_tasks WHERE id = $1")
        .bind(unassigned)
        .fetch_one(&pool)
        .await?;
    assert_eq!(recorded, ("failed".into(), Some("late failure".into())));
    assert_eq!(store.quest_merged_pr(unassigned).await?.as_deref(), Some(pr));
    Ok(())
}

#[tokio::test]
async fn pr_replacement_and_scoped_terminal_updates_are_atomic() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(2).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let database = crate::db::Database::from_pool(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar(
        "INSERT INTO users (email, name, world_role) VALUES ($1, 'Atomic', 'write') RETURNING id",
    )
    .bind(format!("atomic-pr-{tag}@test.dev"))
    .fetch_one(&pool)
    .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id)
         VALUES ($1, 'Atomic', 'codex', 'gpt', $2) RETURNING id",
    )
    .bind(format!("atomic-pr-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;

    let old_pr = "https://github.com/Acme/App/pull/41";
    let new_pr = "https://github.com/acme/app/pull/42";
    let replacement_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks
           (user_id, title, status, error_message, assigned_agent_id, repo, branch, pr_url, pr_number)
         VALUES ($1, 'replace', 'failed', 'old error', $2, 'https://github.com/Acme/App.git', 'world/replace', $3, NULL)
         RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(old_pr)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM task_milestones WHERE task_id = $1")
        .bind(replacement_task)
        .execute(&pool)
        .await?;
    sqlx::query(
        "INSERT INTO task_milestones (task_id, title, kind, status, detail)
         VALUES ($1, 'merge', 'merge', 'failed', 'Closed without merging')",
    )
    .bind(replacement_task)
    .execute(&pool)
    .await?;
    assert!(database.replace_current_pr(replacement_task, old_pr, 41, new_pr, 42).await?);
    let replacement: (String, Option<String>, Option<String>, Option<i32>, Value, String) = sqlx::query_as(
        "SELECT t.status, t.error_message, t.pr_url, t.pr_number, t.past_prs, m.status
         FROM agent_tasks t JOIN task_milestones m ON m.task_id = t.id AND m.kind = 'merge'
         WHERE t.id = $1",
    )
    .bind(replacement_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!((replacement.0.as_str(), replacement.1, replacement.2.as_deref(), replacement.3, replacement.5.as_str()), ("review", None, Some(new_pr), Some(42), "active"));
    assert_eq!(replacement.4[0]["url"], old_pr);
    assert!(!database.replace_current_pr(replacement_task, old_pr, 41, "https://github.com/acme/app/pull/43", 43).await?);
    sqlx::query("UPDATE agent_tasks SET repo = 'Acme/Other' WHERE id = $1")
        .bind(replacement_task)
        .execute(&pool)
        .await?;
    assert!(!database.replace_current_pr(replacement_task, new_pr, 42, "https://github.com/acme/app/pull/43", 43).await?);

    let merged_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, repo, branch, pr_url, pr_number)
         VALUES ($1, 'settle follow-up', 'review', $2, 'Acme/App', 'world/settle', $3, 51) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind("https://github.com/acme/app/pull/51")
    .fetch_one(&pool)
    .await?;
    let merged_session = Uuid::new_v4();
    insert_session(&pool, merged_session, agent, "task", "active", Some(merged_task), None, Some("merge-session"), None, None).await?;
    let queued = insert_run(&pool, merged_session, agent, Some(merged_task), "followup", "queued", None).await?;
    let running = insert_run(&pool, merged_session, agent, Some(merged_task), "followup", "running", None).await?;
    let completed = insert_run(&pool, merged_session, agent, Some(merged_task), "followup", "completed", None).await?;
    assert!(store.settle_merged_followup(merged_task, merged_session, "https://github.com/acme/app/pull/51").await?);
    let statuses: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, status FROM session_runs WHERE id = ANY($1) ORDER BY id",
    )
    .bind(vec![queued, running, completed])
    .fetch_all(&pool)
    .await?;
    let status = |id| statuses.iter().find(|row| row.0 == id).map(|row| row.1.as_str());
    assert_eq!((status(queued), status(running), status(completed)), (Some("cancelled"), Some("running"), Some("completed")));
    let settled: (String, String) = sqlx::query_as(
        "SELECT t.status, s.status FROM agent_tasks t JOIN agent_sessions s ON s.task_id = t.id WHERE t.id = $1",
    )
    .bind(merged_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(settled, ("done".into(), "completed".into()));

    let failed_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id)
         VALUES ($1, 'fail follow-ups', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let failed_session = Uuid::new_v4();
    insert_session(&pool, failed_session, agent, "task", "active", Some(failed_task), None, Some("fail-session"), None, None).await?;
    let failed_queued = insert_run(&pool, failed_session, agent, Some(failed_task), "followup", "queued", None).await?;
    let failed_running = insert_run(&pool, failed_session, agent, Some(failed_task), "followup", "running", None).await?;
    assert!(store.fail_task_session(failed_task, failed_session, failed_running, "terminal failure").await?);
    let failure: (String, Option<String>, String, String, String) = sqlx::query_as(
        "SELECT t.status, t.error_message, s.status, q.status, r.status
         FROM agent_tasks t
         JOIN agent_sessions s ON s.id = $2
         JOIN session_runs q ON q.id = $3
         JOIN session_runs r ON r.id = $4
         WHERE t.id = $1",
    )
    .bind(failed_task)
    .bind(failed_session)
    .bind(failed_queued)
    .bind(failed_running)
    .fetch_one(&pool)
    .await?;
    assert_eq!(failure, ("failed".into(), Some("terminal failure".into()), "failed".into(), "failed".into(), "running".into()));
    sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1")
        .bind(failed_task)
        .execute(&pool)
        .await?;
    assert!(!store.fail_task_session(failed_task, failed_session, failed_running, "late failure").await?);
    Ok(())
}
