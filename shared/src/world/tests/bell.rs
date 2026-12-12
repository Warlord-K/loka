use super::*;

#[tokio::test]
async fn bell_holds_what_needs_you_and_clears_itself() -> Result<()> {
    let Some(db) = crate::test_db::connect_isolated_db_with_max(super::tests::test_connections()).await? else {
        return Ok(());
    };
    let pool = db.pool().clone();
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, world_role) VALUES ($1, 'write') RETURNING id")
        .bind(format!("bell-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Bell', 'claude', 'haiku', $2) RETURNING id",
    )
    .bind(format!("bell-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let org: Option<Uuid> = sqlx::query_scalar("SELECT org_id FROM agent_profiles WHERE id = $1").bind(agent).fetch_one(&pool).await?;
    let ask = Uuid::new_v4();
    store
        .emit(NewEvent::new("attention.requested").agent(agent).payload(serde_json::json!({ "text": "pick", "message_id": ask })), None)
        .await?;
    store
        .emit(
            NewEvent::new("message.created").agent(agent).payload(serde_json::json!({ "author_kind": "agent", "body": "done" })),
            None,
        )
        .await?;
    store
        .emit(
            NewEvent::new("message.created").agent(agent).payload(serde_json::json!({ "author_kind": "agent", "body": "quiet", "quiet": true })),
            None,
        )
        .await?;
    store
        .emit(NewEvent::new("task.finished").agent(agent).payload(serde_json::json!({ "status": "done" })), None)
        .await?;
    store
        .emit(NewEvent::new("task.finished").agent(agent).payload(serde_json::json!({ "status": "failed", "error": "boom" })), None)
        .await?;
    let bell = store.notifications(user, org, 60, false).await?;
    let mut kinds: Vec<&str> = bell.items.iter().map(|i| i.kind.as_str()).collect();
    kinds.sort_unstable();
    assert_eq!(kinds, vec!["ask", "message", "quest"]);
    assert_eq!(bell.unread, 3);
    assert_eq!(bell.by_agent.get(&agent), Some(&2));
    assert_eq!(bell.events.len(), 3);

    sqlx::query("INSERT INTO agent_messages (agent_id, author_kind, author_user_id, body, meta) VALUES ($1, 'user', $2, 'A', $3)")
        .bind(agent)
        .bind(user)
        .bind(serde_json::json!({ "answers": ask }))
        .execute(&pool)
        .await?;
    store.mark_agent_thread_seen(user, agent).await?;
    let bell = store.notifications(user, org, 60, false).await?;
    assert_eq!(bell.items.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(), vec!["quest"]);
    assert_eq!(store.clear_notifications(user, org, BellClear::Items(vec![bell.items[0].id])).await?, 1);
    assert_eq!(store.notifications(user, org, 60, false).await?.unread, 0);
    assert_eq!(store.notifications(user, org, 60, true).await?.items.len(), 3);

    let channel = store.create_channel(org, &format!("bell-{tag}"), None, user).await?;
    store
        .emit(
            NewEvent::new("channel.message").payload(serde_json::json!({
                "channel_id": channel.id, "message_id": 7, "mentions_users": [user], "author": "Sam", "body": "hey"
            })),
            None,
        )
        .await?;
    assert_eq!(store.notifications(user, org, 60, false).await?.items[0].kind, "mention");
    store.mark_channel_read(user, channel.id, 6).await?;
    assert_eq!(store.notifications(user, org, 60, false).await?.unread, 1);
    store.mark_channel_read(user, channel.id, 7).await?;
    assert_eq!(store.notifications(user, org, 60, false).await?.unread, 0);
    sqlx::query("DELETE FROM channels WHERE id = $1").bind(channel.id).execute(&pool).await?;

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(&pool).await?;
    Ok(())
}

async fn expect_notify(listener: &mut sqlx::postgres::PgListener, channel: &str, payload: &str) -> Result<()> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        anyhow::ensure!(!left.is_zero(), "timed out waiting for {channel}:{payload}");
        let msg = tokio::time::timeout(left, listener.recv())
            .await
            .map_err(|_| anyhow::anyhow!("timed out waiting for {channel}:{payload}"))??;
        if msg.channel() == channel && msg.payload() == payload {
            return Ok(());
        }
    }
}

async fn expect_no_notify(listener: &mut sqlx::postgres::PgListener, channel: &str, payload: &str) -> Result<()> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(200);
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            return Ok(());
        }
        match tokio::time::timeout(left, listener.recv()).await {
            Err(_) => return Ok(()),
            Ok(Ok(msg)) if msg.channel() == channel && msg.payload() == payload => {
                anyhow::bail!("unexpected notification on {channel}:{payload}");
            }
            Ok(Ok(_)) => continue,
            Ok(Err(e)) => return Err(e.into()),
        }
    }
}

#[tokio::test]
async fn pg_notify_wakes_on_inbox_insert_requeue_resume_and_report_subscriptions() -> Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = super::tests::steer_db().read().await;
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Notify') RETURNING id")
        .bind(format!("notify-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name, created_by) VALUES ($1, 'Notify Org', $2) RETURNING id")
        .bind(format!("n-{}", &tag[..12]))
        .bind(owner)
        .fetch_one(&pool)
        .await?;
    sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')")
        .bind(org)
        .bind(owner)
        .execute(&pool)
        .await?;
    let runner: Uuid = sqlx::query_scalar(
        "INSERT INTO world_runners (owner_user_id, name, token_hash, status) VALUES ($1, $2, $3, 'online') RETURNING id",
    )
    .bind(owner)
    .bind(format!("runner-{tag}"))
    .bind(tag.as_bytes())
    .fetch_one(&pool)
    .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id, runner_id)
         VALUES ($1, 'Notify', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
    )
    .bind(format!("notify-{tag}"))
    .bind(owner)
    .bind(org)
    .bind(runner)
    .fetch_one(&pool)
    .await?;
    let subscriber: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id)
         VALUES ($1, 'Reader', 'claude', 'sonnet', $2, $3) RETURNING id",
    )
    .bind(format!("reader-{tag}"))
    .bind(owner)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    store.subscribe(subscriber, &["report.created"]).await?;

    let mut listener = sqlx::postgres::PgListener::connect(&url).await?;
    listener.listen_all([CHANNEL_INBOX, CHANNEL_RUNS, crate::runners::CHANNEL_RUNNER_JOBS]).await?;

    let inbox_id: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'message', '{}'::jsonb) RETURNING id",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    expect_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;

    sqlx::query("UPDATE agent_inbox SET status = 'processing', attempts = 1 WHERE id = $1")
        .bind(inbox_id)
        .execute(&pool)
        .await?;
    expect_no_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;

    store.repend_inbox(&[inbox_id]).await?;
    expect_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;

    sqlx::query("UPDATE agent_inbox SET status = 'processing', attempts = 1, retry_at = NULL WHERE id = $1")
        .bind(inbox_id)
        .execute(&pool)
        .await?;
    store.requeue_inbox(&[inbox_id], "transient failure").await?;
    expect_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;

    sqlx::query("UPDATE agent_inbox SET status = 'pending', retry_at = 'infinity' WHERE id = $1")
        .bind(inbox_id)
        .execute(&pool)
        .await?;
    expect_no_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;

    sqlx::query("UPDATE agent_inbox SET retry_at = NULL WHERE id = $1")
        .bind(inbox_id)
        .execute(&pool)
        .await?;
    expect_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;

    assert!(store.set_paused(agent, Some("break")).await?);
    assert!(store.set_paused(agent, None).await?);
    expect_notify(&mut listener, CHANNEL_INBOX, &agent.to_string()).await?;
    expect_notify(&mut listener, CHANNEL_RUNS, &agent.to_string()).await?;
    expect_notify(&mut listener, crate::runners::CHANNEL_RUNNER_JOBS, &runner.to_string()).await?;

    let report = store
        .create_report(crate::reports::NewReport {
            owner_user_id: owner,
            by: crate::reports::ReportActor::Agent(agent),
            title: format!("Wake Report {tag}"),
            body: "Testing report subscription wake delivery.".into(),
            folder: None,
            tags: Vec::new(),
            visibility: None,
            pinned: false,
            task_id: None,
        })
        .await?;
    expect_notify(&mut listener, CHANNEL_INBOX, &subscriber.to_string()).await?;
    let delivered: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'report.created' AND payload->>'report_id' = $2",
    )
    .bind(subscriber)
    .bind(report.id.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(delivered, 1);

    sqlx::query("DELETE FROM world_reports WHERE id = $1").bind(report.id).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_profiles WHERE id = ANY($1)").bind(vec![agent, subscriber]).execute(&pool).await?;
    sqlx::query("DELETE FROM world_runners WHERE id = $1").bind(runner).execute(&pool).await?;
    sqlx::query("DELETE FROM orgs WHERE id = $1").bind(org).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn sweep_stale_fails_crashed_local_turns_and_preserves_heartbeated_ones() -> Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = super::tests::steer_db().write().await;
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Sweep') RETURNING id")
        .bind(format!("sweep-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Sweep', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("sweep-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let session = store
        .create_session(NewSession {
            agent_id: agent,
            role: "main",
            parent_session_id: None,
            task_id: None,
            backend: "claude",
            model: "sonnet",
            working_dir: None,
            usage_baseline: serde_json::json!({}),
        })
        .await?;

    let fresh = store
        .create_run(NewRun {
            session_id: session.id,
            agent_id: agent,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt: "fresh turn",
            timeout_secs: 600,
            request: None,
        })
        .await?;
    let fresh_hb: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT heartbeat_at FROM session_runs WHERE id = $1")
        .bind(fresh.id)
        .fetch_one(&pool)
        .await?;
    assert!(fresh_hb.is_some(), "running local turn must initialize heartbeat_at");

    let stale = store
        .create_run(NewRun {
            session_id: session.id,
            agent_id: agent,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt: "crashed turn",
            timeout_secs: 600,
            request: None,
        })
        .await?;
    sqlx::query("UPDATE session_runs SET heartbeat_at = NOW() - INTERVAL '10 minutes' WHERE id = $1")
        .bind(stale.id)
        .execute(&pool)
        .await?;

    let legacy_null_hb = store
        .create_run(NewRun {
            session_id: session.id,
            agent_id: agent,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt: "legacy null heartbeat turn",
            timeout_secs: 600,
            request: None,
        })
        .await?;
    sqlx::query("UPDATE session_runs SET heartbeat_at = NULL, started_at = NOW() - INTERVAL '10 minutes' WHERE id = $1")
        .bind(legacy_null_hb.id)
        .execute(&pool)
        .await?;

    let lost = store.sweep_stale(600, 300).await?;
    let lost_ids: Vec<Uuid> = lost.iter().map(|r| r.id).collect();
    assert!(lost_ids.contains(&stale.id));
    assert!(lost_ids.contains(&legacy_null_hb.id));
    assert!(!lost_ids.contains(&fresh.id));

    let fresh_status: String = sqlx::query_scalar("SELECT status FROM session_runs WHERE id = $1")
        .bind(fresh.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(fresh_status, "running");

    let stale_before: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT heartbeat_at FROM session_runs WHERE id = $1")
        .bind(stale.id)
        .fetch_one(&pool)
        .await?;
    store.heartbeat_run(stale.id).await?;
    let stale_after: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT heartbeat_at FROM session_runs WHERE id = $1")
        .bind(stale.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(stale_before, stale_after, "failed run must never renew heartbeat_at");

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn unified_run_queue_steering_step_stop_wakeup_and_hygiene() -> Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = super::tests::steer_db().write().await;
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'QueueOwner') RETURNING id")
        .bind(format!("queue-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id)
         VALUES ($1, 'QueueAgent', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("queue-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, description, status, assigned_agent_id)
         VALUES ($1, 'Initial title', 'Initial desc', 'in_progress', $2) RETURNING id",
    )
    .bind(owner)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let session = store
        .create_session(NewSession {
            agent_id: agent,
            role: "task",
            backend: "claude",
            model: "sonnet",
            parent_session_id: None,
            task_id: Some(task),
            working_dir: Some(&format!("tasks/{task}/repo")),
            usage_baseline: json!({}),
        })
        .await?;
    let queued_task = store
        .create_run(NewRun {
            session_id: session.id,
            agent_id: agent,
            task_id: Some(task),
            kind: "task",
            status: "queued",
            fork_from: None,
            prompt: "[task session]\n\nTask: Initial title\nInitial desc\n\nQuest folder: tasks/x/repo",
            timeout_secs: 600,
            request: Some(crate::run_request::RunRequest::task(Some("Initial desc"), None)),
        })
        .await?;

    let steered_queued = store.start_followup(&session, "Please also add logs.", "Ana", false).await?;
    assert_eq!(steered_queued.id, queued_task.id, "steering a queued task run updates it in place");
    assert!(steered_queued.prompt.contains("Please also add logs."));
    let queued_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE session_id = $1 AND status = 'queued'")
        .bind(session.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(queued_count, 1, "no duplicate queued followup is inserted");

    let refreshed = store.sync_queued_task_prompts(task, "Updated title", Some("Updated desc")).await?;
    assert_eq!(refreshed, 1);
    let refreshed_prompt: String = sqlx::query_scalar("SELECT prompt FROM session_runs WHERE id = $1")
        .bind(queued_task.id)
        .fetch_one(&pool)
        .await?;
    assert!(refreshed_prompt.contains("Task: Updated title\nUpdated desc\n\nQuest folder:"));
    assert!(refreshed_prompt.contains("Please also add logs."));

    sqlx::query("UPDATE agent_sessions SET cli_session_id = 'cli-live' WHERE id = $1").bind(session.id).execute(&pool).await?;
    sqlx::query("UPDATE session_runs SET status = 'running', started_at = NOW(), heartbeat_at = NOW() WHERE id = $1")
        .bind(queued_task.id)
        .execute(&pool)
        .await?;

    let s1 = store.start_followup(&session, "First steer.", "Ana", false).await?;
    let s2 = store.start_followup(&session, "Second steer.", "Ana", true).await?;
    assert_eq!(s1.id, s2.id, "unfetched live steers coalesce into one queued followup");
    assert!(s2.prompt.contains("First steer.") && s2.prompt.contains("Second steer."));
    let interrupt: bool = sqlx::query_scalar("SELECT interrupt FROM session_runs WHERE id = $1").bind(s1.id).fetch_one(&pool).await?;
    assert!(interrupt, "coalesced steer keeps interrupt = true");

    let step_stop = store
        .request_step_stop(queued_task.id, "Ana", "Ana stopped the step you were running. Do not run it again the same way; carry on.")
        .await?;
    assert_eq!(step_stop.id, s1.id, "step stop upgrades existing pending steer without queueing a duplicate");

    let fetched = store.pending_steers(session.id).await?;
    assert_eq!(fetched.len(), 1);
    assert_eq!(fetched[0].id, s1.id);
    assert!(fetched[0].interrupt);
    let s3 = store.start_followup(&session, "After fetch.", "Ana", false).await?;
    assert_ne!(s3.id, s1.id, "a steer already handed out via pending_steers is not mutated in place");

    assert!(store.has_claimable_followup(session.id, queued_task.id).await?);
    assert!(store.withdraw_queued(s1.id, "Ana").await?);
    assert!(store.withdraw_queued(s3.id, "Ana").await?);

    let bare_stop = store
        .request_step_stop(queued_task.id, "Ana", "Ana stopped the step you were running. Do not run it again the same way; carry on.")
        .await?;
    let bare_stop_2 = store
        .request_step_stop(queued_task.id, "Ana", "Ana stopped the step you were running. Do not run it again the same way; carry on.")
        .await?;
    assert_eq!(bare_stop.id, bare_stop_2.id, "repeated step stop is idempotent");
    assert!(is_step_stop_prompt(&bare_stop.prompt));
    assert_eq!(store.cancel_stale_step_stops(session.id).await?, 1);

    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1")
        .bind(queued_task.id)
        .execute(&pool)
        .await?;
    let manual_review_session = store
        .create_session(NewSession {
            agent_id: agent,
            role: "review",
            backend: "claude",
            model: "sonnet",
            parent_session_id: Some(session.id),
            task_id: Some(task),
            working_dir: Some(&format!("tasks/{task}/repo")),
            usage_baseline: json!({}),
        })
        .await?;
    sqlx::query("UPDATE agent_sessions SET asked_by = '{\"manual\": true}'::jsonb WHERE id = $1")
        .bind(manual_review_session.id)
        .execute(&pool)
        .await?;
    let review_run = store
        .create_run(NewRun {
            session_id: manual_review_session.id,
            agent_id: agent,
            task_id: Some(task),
            kind: "review",
            status: "queued",
            fork_from: None,
            prompt: "Review the work.",
            timeout_secs: 600,
            request: None,
        })
        .await?;
    let steered_review = store
        .start_followup(&manual_review_session, "Check edge cases.", "Ana", false)
        .await?;
    assert_eq!(steered_review.id, review_run.id, "steering a queued manual review updates it in place");

    store
        .edit_quest(task, &QuestEdit { status: Some("todo".into()), assignee: None }, owner, "Ana")
        .await?;
    let review_status: String = sqlx::query_scalar("SELECT status FROM session_runs WHERE id = $1")
        .bind(review_run.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(review_status, "cancelled", "moving quest to todo cancels queued review");

    let auto_review_session = store
        .create_session(NewSession {
            agent_id: agent,
            role: "review",
            backend: "claude",
            model: "sonnet",
            parent_session_id: Some(session.id),
            task_id: Some(task),
            working_dir: Some(&format!("tasks/{task}/repo")),
            usage_baseline: json!({}),
        })
        .await?;
    let held_review = store
        .create_run(NewRun {
            session_id: auto_review_session.id,
            agent_id: agent,
            task_id: Some(task),
            kind: "review",
            status: "queued",
            fork_from: None,
            prompt: "Late automatic review on held quest.",
            timeout_secs: 600,
            request: None,
        })
        .await?;
    sqlx::query("UPDATE session_runs SET created_at = '2000-01-01T00:00:00Z' WHERE id = $1")
        .bind(held_review.id)
        .execute(&pool)
        .await?;
    let claimed_held = store.claim_queued_run("test-worker").await?;
    assert!(
        claimed_held.as_ref().is_none_or(|r| r.id != held_review.id),
        "automatic queued reviews never start on a todo quest"
    );

    let manual_review = store
        .create_run(NewRun {
            session_id: manual_review_session.id,
            agent_id: agent,
            task_id: Some(task),
            kind: "review",
            status: "queued",
            fork_from: None,
            prompt: "Manual review on todo quest.",
            timeout_secs: 600,
            request: None,
        })
        .await?;
    sqlx::query("UPDATE session_runs SET created_at = '2000-01-01T00:00:01Z' WHERE id = $1")
        .bind(manual_review.id)
        .execute(&pool)
        .await?;
    let claimed_manual = store.claim_queued_run("test-worker").await?;
    assert_eq!(
        claimed_manual.as_ref().map(|r| r.id),
        Some(manual_review.id),
        "manual request_review on a todo quest remains claimable"
    );
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1")
        .bind(manual_review.id)
        .execute(&pool)
        .await?;

    assert!(store.set_session_status(auto_review_session.id, "archived", None).await?);
    let archived_review_status: String = sqlx::query_scalar("SELECT status FROM session_runs WHERE id = $1")
        .bind(held_review.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(archived_review_status, "cancelled", "archiving a session cancels its queued runs");

    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}
#[tokio::test]
async fn person_task_handoff_bell_and_search() -> Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let options = url.parse::<sqlx::postgres::PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let store = WorldStore::new(pool.clone());
    let db = crate::db::Database::from_pool(pool.clone());

    let alice = Uuid::new_v4();
    let bob = Uuid::new_v4();
    let charlie = Uuid::new_v4();
    let outsider = Uuid::new_v4();
    for (uid, name, email) in [
        (alice, "Alice Tester", format!("alice-{}@example.com", alice)),
        (bob, "Bob Tester", format!("bob-{}@example.com", bob)),
        (charlie, "Charlie Tester", format!("charlie-{}@example.com", charlie)),
        (outsider, "Outsider Tester", format!("outsider-{}@example.com", outsider)),
    ] {
        sqlx::query("INSERT INTO users (id, name, email, world_role) VALUES ($1, $2, $3, 'write')")
            .bind(uid)
            .bind(name)
            .bind(email)
            .execute(&pool)
            .await?;
    }
    let org = Uuid::new_v4();
    sqlx::query("INSERT INTO orgs (id, name, slug) VALUES ($1, 'Wave2 Org', $2)")
        .bind(org)
        .bind(format!("wave2-{}", &org.to_string()[..8]))
        .execute(&pool)
        .await?;
    for (uid, role) in [(alice, "admin"), (bob, "member"), (charlie, "member")] {
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)")
            .bind(org)
            .bind(uid)
            .bind(role)
            .execute(&pool)
            .await?;
    }
    assert!(store.is_org_member(org, bob).await?);
    assert!(!store.is_org_member(org, outsider).await?);

    let agent = Uuid::new_v4();
    sqlx::query("INSERT INTO agent_profiles (id, name, slug, cli, model, owner_user_id, org_id, visibility) VALUES ($1, 'Helper', $2, 'claude', 'sonnet', $3, $4, 'private')")
        .bind(agent)
        .bind(format!("helper-{}", &agent.to_string()[..8]))
        .bind(alice)
        .bind(org)
        .execute(&pool)
        .await?;

    let t1 = db
        .create_task_full(
            alice,
            "Review deployment checklist",
            Some("Verify staging health"),
            None,
            "medium",
            None,
            None,
            Some(bob),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some("doc"),
            None,
            None,
            None,
        )
        .await?;
    sqlx::query("UPDATE agent_tasks SET org_id = $2 WHERE id = $1").bind(t1.id).bind(org).execute(&pool).await?;
    store.set_task_handoff_note(t1.id, Some("Staging zebra-token-42 is green")).await?;
    store
        .notify_person_task_assigned(t1.id, &t1.title, bob, Some(alice), None, "Alice Tester", "user", Some("Staging zebra-token-42 is green"))
        .await?;

    let bob_bells: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM world_notifications n JOIN world_events e ON e.seq = n.event_seq WHERE n.user_id = $1 AND n.kind = 'quest' AND e.task_id = $2 AND e.type = 'task.assigned'",
    )
    .bind(bob)
    .bind(t1.id)
    .fetch_one(&pool)
    .await?;
    assert_eq!(bob_bells, 1, "assigning a task to Bob rings Bob's bell");

    store
        .notify_person_task_assigned(t1.id, &t1.title, alice, Some(alice), Some(agent), "Helper", "agent", Some("Needs your approval"))
        .await?;
    let alice_agent_bells: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM world_notifications n JOIN world_events e ON e.seq = n.event_seq WHERE n.user_id = $1 AND n.kind = 'quest' AND e.task_id = $2 AND e.type = 'task.assigned'",
    )
    .bind(alice)
    .bind(t1.id)
    .fetch_one(&pool)
    .await?;
    assert_eq!(alice_agent_bells, 1, "agent assigning a task to its own owner rings the owner's bell");

    let t_self = db
        .create_task_full(alice, "Self reminder", None, None, "medium", None, None, Some(alice), None, None, None, None, None, None, None, Some("doc"), None, None, None)
        .await?;
    sqlx::query("UPDATE agent_tasks SET org_id = $2 WHERE id = $1").bind(t_self.id).bind(org).execute(&pool).await?;
    store.notify_person_task_assigned(t_self.id, &t_self.title, alice, Some(alice), None, "Alice Tester", "user", None).await?;
    let self_bells: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM world_notifications n JOIN world_events e ON e.seq = n.event_seq WHERE n.user_id = $1 AND e.task_id = $2",
    )
    .bind(alice)
    .bind(t_self.id)
    .fetch_one(&pool)
    .await?;
    assert_eq!(self_bells, 0, "assigning a task to yourself as a user does not ring your own bell");

    let t2 = db
        .create_task_full(alice, "Agent quest handed off", Some("Ship release"), None, "medium", None, None, None, Some(agent), None, None, None, None, None, None, Some("doc"), None, None, None)
        .await?;
    let edit = QuestEdit { status: None, assignee: Some(QuestAssignee::Person(bob)) };
    store.edit_quest_with(t2.id, &edit, Some(Some("Please sign off on release")), true, alice, "Helper").await?;
    let t2_row = db.get_task(t2.id).await?.expect("t2 exists");
    assert_eq!(t2_row.assigned_agent_id, None);
    assert_eq!(t2_row.assignee_user_id, Some(bob));
    assert_eq!(t2_row.handoff_note.as_deref(), Some("Please sign off on release"));
    let handoff_bells: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM world_notifications n JOIN world_events e ON e.seq = n.event_seq WHERE n.user_id = $1 AND n.kind = 'quest' AND e.task_id = $2 AND e.type = 'task.updated'",
    )
    .bind(bob)
    .bind(t2.id)
    .fetch_one(&pool)
    .await?;
    assert_eq!(handoff_bells, 1, "handing an agent quest over to Bob rings Bob's bell");

    let bob_tasks = store.person_tasks(Some(org), bob, true, 20).await?;
    assert!(bob_tasks.iter().any(|t| t.id == t1.id && t.handoff_note.as_deref() == Some("Staging zebra-token-42 is green")));
    assert!(bob_tasks.iter().any(|t| t.id == t2.id && t.handoff_note.as_deref() == Some("Please sign off on release")));

    let bob_search = store.search(bob, crate::access::Role::Write, org, "zebra-token-42", 20).await?;
    assert!(bob_search.quests.iter().any(|q| q.id == t1.id && q.assignee_user_id == Some(bob)));

    let charlie_search = store.search(charlie, crate::access::Role::Write, org, "zebra-token-42", 20).await?;
    assert!(!charlie_search.quests.iter().any(|q| q.id == t1.id), "unrelated non-admin member does not see Bob's task in search");

    let ref_key = format!("quest:{}", t1.id);
    let bob_refs = store.describe_refs(bob, org, std::slice::from_ref(&ref_key)).await?;
    assert!(bob_refs.contains_key(&ref_key), "assignee can resolve quest ref card");

    sqlx::query("DELETE FROM agent_tasks WHERE id = ANY($1)").bind(&[t1.id, t_self.id, t2.id][..]).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
    sqlx::query("DELETE FROM orgs WHERE id = $1").bind(org).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(&[alice, bob, charlie, outsider][..]).execute(&pool).await?;
    Ok(())
}

#[test]
fn rule_domain_normalization_matching_and_splitting() {
    assert_eq!(clean_rule_domain(None).unwrap(), None);
    assert_eq!(clean_rule_domain(Some("   ")).unwrap(), None);
    assert_eq!(clean_rule_domain(Some("  Ops-Fleet  ")).unwrap().as_deref(), Some("ops-fleet"));
    assert!(clean_rule_domain(Some("has spaces")).is_err());
    assert!(clean_rule_domain(Some("-leading-hyphen")).is_err());
    assert!(clean_rule_domain(Some(&"a".repeat(65))).is_err());

    let domains = active_rule_domains(&["Loka".into(), "ops-fleet".into()], "Abhi", &["Fleet Ops"], Some("acme/castle"));
    assert!(domains.contains(&"loka".to_string()));
    assert!(domains.contains(&"ops-fleet".to_string()));
    assert!(domains.contains(&"abhi".to_string()));
    assert!(domains.contains(&"fleet-ops".to_string()));
    assert!(domains.contains(&"acme".to_string()));
    assert!(domains.contains(&"castle".to_string()));

    let make = |body: &str, domain: Option<&str>| WorldRule {
        id: Uuid::new_v4(),
        user_id: None,
        scope: "all".into(),
        body: body.into(),
        enabled: true,
        position: 0,
        created_at: Utc::now(),
        updated_at: Utc::now(),
        github_repos: Vec::new(),
        agent_ids: Vec::new(),
        team_ids: Vec::new(),
        task_kinds: Vec::new(),
        default_key: None,
        stock: false,
        model: None,
        domain: domain.map(str::to_string),
    };
    let unscoped = make("Always write plainly", None);
    let loka = make("Use w-* theme tokens in Loka UI", Some("loka"));
    let fleet = make("Never run daemon-reload on fleet nodes", Some("ops-fleet"));
    let (active, other) = split_domain_rules(vec![unscoped.clone(), loka.clone(), fleet.clone()], &["loka".to_string()]);
    assert_eq!(active.len(), 2);
    assert!(active.iter().any(|r| r.id == unscoped.id));
    assert!(active.iter().any(|r| r.id == loka.id));
    assert_eq!(other.len(), 1);
    assert_eq!(other[0].id, fleet.id);
}

#[tokio::test]
async fn rule_domain_round_trips_and_clears_in_db() -> Result<()> {
    let Some(pool) = crate::test_db::connect_with_max(4).await? else {
        return Ok(());
    };
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Rule Owner', 'admin') RETURNING id")
        .bind(format!("rule-owner-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name, created_by) VALUES ($1, 'Rule Org', $2) RETURNING id")
        .bind(format!("rule-org-{}", &tag[..8]))
        .bind(owner)
        .fetch_one(&pool)
        .await?;
    sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')")
        .bind(org)
        .bind(owner)
        .execute(&pool)
        .await?;

    let created = store.create_rule(Some(owner), Some(org), "work", "Drain Nomad nodes before reboot").await?;
    assert_eq!(created.domain, None);

    let scoped = store
        .set_rule_domain(created.id, owner, None, Some("Ops-Fleet"))
        .await?
        .expect("rule updated");
    assert_eq!(scoped.domain.as_deref(), Some("ops-fleet"));

    let listed = store.list_rules(owner, Some(org)).await?;
    assert!(listed.iter().any(|r| r.id == created.id && r.domain.as_deref() == Some("ops-fleet")));

    let search = store.search(owner, crate::access::Role::Admin, org, "ops-fleet", 20).await?;
    assert!(search.rules.iter().any(|r| r.id == created.id));

    let cleared = store
        .set_rule_domain(created.id, owner, None, None)
        .await?
        .expect("rule cleared");
    assert_eq!(cleared.domain, None);

    sqlx::query("DELETE FROM world_rules WHERE id = $1").bind(created.id).execute(&pool).await?;
    sqlx::query("DELETE FROM orgs WHERE id = $1").bind(org).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}
