#[allow(unused_imports)]
use super::*;

#[tokio::test]
async fn message_pages_and_channel_scope_match_the_full_queries() -> anyhow::Result<()> {
    use super::WorldEvent;
    use serde_json::json;
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("pages-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let mut agents = Vec::new();
    for name in ["a", "b"] {
        agents.push(
            sqlx::query_scalar::<_, Uuid>("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, $2, 'claude', 'sonnet', $3) RETURNING id")
                .bind(format!("pages-{name}-{tag}"))
                .bind(name)
                .bind(owner)
                .fetch_one(&pool)
                .await?,
        );
    }
    let (a, b) = (agents[0], agents[1]);
    let rows: [(Uuid, &str, Option<Uuid>, i32); 9] = [
        (a, "user", None, 1),
        (a, "agent", Some(a), 2),
        (b, "agent", Some(a), 3),
        (b, "agent", Some(b), 4),
        (a, "user", None, 5),
        (b, "user", None, 6),
        (b, "agent", Some(a), 7),
        (a, "agent", Some(b), 8),
        (a, "user", None, 9),
    ];
    for (agent_id, kind, author, minute) in rows {
        sqlx::query(
            "INSERT INTO agent_messages (agent_id, author_kind, author_user_id, author_agent_id, body, created_at)
             VALUES ($1, $2, $3, $4, $5, NOW() - make_interval(mins => 100 - $6))",
        )
        .bind(agent_id)
        .bind(kind)
        .bind((kind == "user").then_some(owner))
        .bind(author)
        .bind(format!("m{minute}"))
        .bind(minute)
        .execute(&pool)
        .await?;
    }
    let mid: DateTime<Utc> = sqlx::query_scalar("SELECT created_at FROM agent_messages WHERE agent_id = $1 AND body = 'm5'")
        .bind(a)
        .fetch_one(&pool)
        .await?;
    for (limit, after, before) in [(3, None, None), (10, None, None), (2, None, Some(mid)), (10, Some(mid), None), (2, Some(mid), None)] {
        let order = if after.is_some() { "ASC" } else { "DESC" };
        let mut expected: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT m.body FROM agent_messages m
             WHERE (m.agent_id = $1 OR (m.author_kind = 'agent' AND m.author_agent_id = $1 AND m.agent_id <> $1))
               AND ($3::timestamptz IS NULL OR m.created_at >= $3 OR m.edited_at >= $3)
               AND ($4::timestamptz IS NULL OR m.created_at < $4)
             ORDER BY m.created_at {order} LIMIT $2"
        ))
        .bind(a)
        .bind(limit)
        .bind(after)
        .bind(before)
        .fetch_all(&pool)
        .await?;
        if after.is_none() {
            expected.reverse();
        }
        let page = store.list_messages_page(a, owner, limit, after, before).await?;
        assert_eq!(page.iter().map(|m| m.body.clone()).collect::<Vec<_>>(), expected, "limit {limit} after {after:?} before {before:?}");
    }
    assert_eq!(
        store.list_messages(a, owner, 10).await?.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(),
        ["m1", "m2", "m3", "m5", "m7", "m8", "m9"]
    );

    let org: Uuid = sqlx::query_scalar("SELECT org_id FROM agent_profiles WHERE id = $1").bind(a).fetch_one(&pool).await?;
    let mut channels = Vec::new();
    for kind in ["channel", "dm", "dm"] {
        channels.push(
            sqlx::query_scalar::<_, Uuid>("INSERT INTO channels (name, kind, org_id) VALUES ($1, $2, $3) RETURNING id")
                .bind(format!("{kind}-{}", Uuid::new_v4().simple()))
                .bind(kind)
                .bind(org)
                .fetch_one(&pool)
                .await?,
        );
    }
    sqlx::query("INSERT INTO channel_members (channel_id, member_kind, member_id) VALUES ($1, 'user', $2)")
        .bind(channels[1])
        .bind(owner)
        .execute(&pool)
        .await?;
    let event = |channel: Option<Uuid>| WorldEvent {
        seq: 0,
        event_type: "channel.message".into(),
        agent_id: None,
        session_id: None,
        run_id: None,
        task_id: None,
        actor_user_id: None,
        payload: channel.map_or(json!({}), |id| json!({ "channel_id": id })),
        created_at: Utc::now(),
        org_id: None,
        quest_scope: None,
    };
    let events: Vec<WorldEvent> = vec![event(Some(channels[0])), event(Some(channels[1])), event(Some(channels[2])), event(None)];
    let full = store.hidden_channels(Some(owner), None).await?;
    let scoped = store.hidden_channels_among(Some(owner), None, &events).await?;
    assert_eq!(scoped, [channels[2]].into_iter().collect());
    assert!(events.iter().all(|e| e.in_channel(&full) == e.in_channel(&scoped)));
    assert!(store.hidden_channels_among(Some(owner), None, &[event(None)]).await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn owner_asked_now_needs_the_owner_speaking() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("owner-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Ask', 'claude', 'sonnet', $2) RETURNING id")
        .bind(format!("ask-{tag}"))
        .bind(owner)
        .fetch_one(&pool)
        .await?;
    for kind in ["slack.notification", "task.assigned"] {
        let seq: i64 = sqlx::query_scalar("INSERT INTO world_events (type, agent_id, actor_user_id, payload) VALUES ($1, $2, $3, '{}') RETURNING seq")
            .bind(kind)
            .bind(agent)
            .bind(owner)
            .fetch_one(&pool)
            .await?;
        sqlx::query("INSERT INTO agent_inbox (agent_id, kind, event_seq, payload, status) VALUES ($1, $2, $3, '{}', 'processing')")
            .bind(agent)
            .bind(kind)
            .bind(seq)
            .execute(&pool)
            .await?;
    }
    let stamped: i64 = sqlx::query_scalar("SELECT count(*) FROM agent_inbox WHERE agent_id = $1 AND payload->>'from_owner' = 'true'")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(stamped, 2);
    assert!(!store.owner_asked_now(agent).await?);
    let seq: i64 = sqlx::query_scalar("INSERT INTO world_events (type, agent_id, actor_user_id, payload) VALUES ('message.created', $1, $2, '{}') RETURNING seq")
        .bind(agent)
        .bind(owner)
        .fetch_one(&pool)
        .await?;
    sqlx::query("INSERT INTO agent_inbox (agent_id, kind, event_seq, payload, status) VALUES ($1, 'message', $2, '{}', 'processing')")
        .bind(agent)
        .bind(seq)
        .execute(&pool)
        .await?;
    assert!(!store.owner_asked_now(agent).await?, "outside content in the same turn keeps the owner gate shut");
    assert!(store.outside_led_now(agent).await?);
    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1 AND kind = 'slack.notification'").bind(agent).execute(&pool).await?;
    assert!(store.owner_asked_now(agent).await?);
    assert!(!store.outside_led_now(agent).await?);
    sqlx::query("UPDATE agent_inbox SET payload = payload || '{\"shell_share\": true}' WHERE agent_id = $1 AND kind = 'message'").bind(agent).execute(&pool).await?;
    assert!(!store.owner_asked_now(agent).await?, "command output shared back is not the owner asking");

    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1").bind(agent).execute(&pool).await?;
    let pending = |kind: &'static str, by_owner: bool| {
        let pool = pool.clone();
        async move {
            let seq: i64 = sqlx::query_scalar("INSERT INTO world_events (type, agent_id, actor_user_id, payload) VALUES ($1, $2, $3, '{}') RETURNING seq")
                .bind(kind)
                .bind(agent)
                .bind(by_owner.then_some(owner))
                .fetch_one(&pool)
                .await?;
            sqlx::query("INSERT INTO agent_inbox (agent_id, kind, event_seq, payload) VALUES ($1, $2, $3, '{}')").bind(agent).bind(kind).bind(seq).execute(&pool).await?;
            anyhow::Ok(())
        }
    };
    pending("feed.item", false).await?;
    pending("task.finished", false).await?;
    pending("message", true).await?;
    pending("github.comment", true).await?;
    let first: Vec<String> = store.take_pending_inbox(agent, 20).await?.into_iter().map(|i| i.kind).collect();
    assert_eq!(first, vec!["task.finished", "message"], "outside content waits while the owner is speaking");
    assert!(store.owner_asked_now(agent).await?);
    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1 AND status = 'processing'").bind(agent).execute(&pool).await?;
    let second: Vec<String> = store.take_pending_inbox(agent, 20).await?.into_iter().map(|i| i.kind).collect();
    assert_eq!(second, vec!["feed.item", "github.comment"], "and gets a turn of its own right after");
    assert!(store.outside_led_now(agent).await? && !store.owner_asked_now(agent).await?);
    Ok(())
}

#[tokio::test]
async fn tidy_drops_only_empty_failed_turns_and_runs_page() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Fea', 'codex', 'gpt') RETURNING id")
        .bind(format!("fea-{tag}"))
        .fetch_one(&pool)
        .await?;
    let mode: String = sqlx::query_scalar("SELECT approval_mode FROM agent_profiles WHERE id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(mode, "auto");
    let main: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status) VALUES ($1, 'main', 'codex', 'gpt', 'active') RETURNING id",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    for i in 0..70 {
        sqlx::query(
            "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, error, created_at)
             VALUES ($1, $2, 'turn', 'failed', '[event] run.failed', 'Failed to spawn codex', NOW() - make_interval(mins => 200 - $3))",
        )
        .bind(main)
        .bind(agent)
        .bind(i)
        .execute(&pool)
        .await?;
    }
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, error, input_tokens, created_at)
         VALUES ($1, $2, 'turn', 'failed', 'real try', 'boom', 500, NOW() - INTERVAL '100 minutes')",
    )
    .bind(main)
    .bind(agent)
    .execute(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, output, created_at)
         VALUES ($1, $2, 'turn', 'completed', 'hello', 'hi', NOW() - INTERVAL '1 minute')",
    )
    .bind(main)
    .bind(agent)
    .execute(&pool)
    .await?;
    let page = store.list_runs_page(main, None, 60, false).await?;
    assert_eq!(page.len(), 60);
    assert_eq!(page.last().expect("newest").run.prompt, "hello");
    let earlier = store.list_runs_page(main, Some(page[0].run.created_at), 60, false).await?;
    assert_eq!(earlier.len(), 12);
    assert!(earlier.last().expect("run").run.created_at < page[0].run.created_at);
    assert_eq!(store.tidy_failed_turns(Some(agent), 24).await?, 0);
    assert_eq!(store.tidy_failed_turns(Some(agent), 0).await?, 70);
    let left: Vec<String> = sqlx::query_scalar("SELECT prompt FROM session_runs WHERE session_id = $1 ORDER BY created_at")
        .bind(main)
        .fetch_all(&pool)
        .await?;
    assert_eq!(left, vec!["real try".to_string(), "hello".to_string()]);
    Ok(())
}

#[tokio::test]
async fn a_new_request_in_a_completed_quest_can_ask_without_reopening_it() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("completed-context-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Guide', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("completed-context-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Completed context', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1")
        .bind(task)
        .execute(&pool)
        .await?;
    let message_id = Uuid::new_v4();
    let seq = store
        .emit(
            NewEvent::new("message.created")
                .agent(agent)
                .actor(Some(user))
                .task(Some(task))
                .payload(json!({
                    "message_id": message_id,
                    "body": "Build the matching export",
                    "from_owner": true,
                    "task_id": task,
                })),
            Some((agent, "message")),
        )
        .await?;
    let source: i64 = sqlx::query_scalar("SELECT id FROM agent_inbox WHERE event_seq = $1")
        .bind(seq)
        .fetch_one(&pool)
        .await?;
    let private_question = format!("Which format should the export use? PRIVATE_{}", Uuid::new_v4());
    let origin = json!({
        "request": "Build the matching export",
        "message_id": message_id,
        "context_task_id": task,
        "source_inbox_id": source,
    });
    let ask = || NewMessage {
        agent_id: agent,
        author_kind: "agent",
        author_user_id: None,
        author_agent_id: Some(agent),
        body: &private_question,
        session_id: None,
        run_id: None,
        meta: json!({ "kind": "ask", "choices": ["CSV"], "clarify_request": origin }),
    };
    assert_eq!(
        store.post_main_request_clarification("Guide", &["CSV".into()], ask()).await?,
        MainClarificationPost::Posted
    );
    let card = sqlx::query_as::<_, AgentMessage>(
        "SELECT * FROM agent_messages
         WHERE agent_id = $1 AND author_kind = 'agent' AND meta->>'kind' = 'ask'
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert_eq!(card.body, private_question);
    assert_eq!(card.meta["clarify_request"]["context_task_id"], task.to_string());
    assert!(card.meta["clarify_request"].get("task_id").is_none_or(Value::is_null));
    let profile: (String, Option<String>) = sqlx::query_as("SELECT status, status_detail FROM agent_profiles WHERE id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(profile, ("waiting".into(), Some(crate::quests::CLARIFICATION_WAITING_DETAIL.into())));
    let status_event: Value = sqlx::query_scalar(
        "SELECT payload FROM world_events WHERE type = 'agent.status' AND agent_id = $1 ORDER BY seq DESC LIMIT 1",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert_eq!(status_event["detail"], crate::quests::CLARIFICATION_WAITING_DETAIL);
    assert!(!status_event.to_string().contains(&private_question));
    assert_eq!(
        store.post_main_request_clarification("Guide", &["CSV".into()], ask()).await?,
        MainClarificationPost::AlreadyHandled
    );
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(runs, 0);
    let status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1")
        .bind(task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(status, "done");
    assert_eq!(
        store.contextual_quest_clarification(task, agent, user).await?.map(|message| message.id),
        Some(card.id)
    );
    store
        .edit_quest(task, &QuestEdit { status: Some("in_progress".into()), assignee: None }, user, "Ana")
        .await?;
    assert!(store.contextual_quest_clarification(task, agent, user).await?.is_none());
    let settled: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE agent_id = $1 AND meta->>'answers' = $2 AND meta->>'auto' = 'true'",
    )
    .bind(agent)
    .bind(card.id.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(settled, 1);

    let stale_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Stale context', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let stale_seq = store
        .emit(
            NewEvent::new("message.created")
                .agent(agent)
                .actor(Some(user))
                .task(Some(stale_task))
                .payload(json!({
                    "message_id": Uuid::new_v4(),
                    "body": "Old request",
                    "from_owner": true,
                    "task_id": stale_task,
                })),
            Some((agent, "message")),
        )
        .await?;
    let stale_source: i64 = sqlx::query_scalar("SELECT id FROM agent_inbox WHERE event_seq = $1")
        .bind(stale_seq)
        .fetch_one(&pool)
        .await?;
    sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1")
        .bind(stale_task)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_tasks SET completed_at = NOW() + INTERVAL '1 second' WHERE id = $1")
    .bind(stale_task)
    .execute(&pool)
    .await?;
    let stale = NewMessage {
        agent_id: agent,
        author_kind: "agent",
        author_user_id: None,
        author_agent_id: Some(agent),
        body: "Which one?",
        session_id: None,
        run_id: None,
        meta: json!({
            "kind": "ask",
            "clarify_request": {
                "request": "Old request",
                "context_task_id": stale_task,
                "source_inbox_id": stale_source,
            }
        }),
    };
    assert_eq!(
        store.post_main_request_clarification("Guide", &[], stale).await?,
        MainClarificationPost::Refused
    );
    Ok(())
}

#[tokio::test]
async fn an_unbound_clarification_binds_once_to_the_selected_open_quest() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("unbound-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Guide', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("unbound-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Selected quest', 'todo', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status, task_id) VALUES ($1, 'task', 'claude', 'sonnet', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    let upload = Uuid::new_v4();
    let payload = json!({
        "task_id": null,
        "from_owner": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_handoff": {
            "request": "Prepare the import",
            "question": "Which format?",
            "answer": "CSV"
        },
        "attachments": [{ "id": upload, "name": "rows.csv", "mime": "text/csv" }]
    });
    let seq = store
        .emit(
            NewEvent::new("message.created").agent(agent).actor(Some(user)).payload(payload),
            Some((agent, "message")),
        )
        .await?;
    let item = sqlx::query_as::<_, InboxItem>(
        "UPDATE agent_inbox SET status = 'processing' WHERE event_seq = $1 AND agent_id = $2 AND kind = 'message'
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(seq)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert!(super::clarification_continuation_unbound(&item));
    assert!(store.clarification_continuation_open(&item).await?);
    let first = store
        .create_clarification_run(
            &item,
            NewRun {
                session_id: session,
                agent_id: agent,
                task_id: Some(task),
                kind: "task",
                status: "queued",
                fork_from: None,
                prompt: "use the accepted exchange",
                timeout_secs: 3600,
                request: None,
            },
        )
        .await?
        .expect("first binding");
    let duplicate_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status, task_id) VALUES ($1, 'task', 'claude', 'sonnet', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    assert!(store
        .create_clarification_run(
            &item,
            NewRun {
                session_id: duplicate_session,
                agent_id: agent,
                task_id: Some(task),
                kind: "task",
                status: "queued",
                fork_from: None,
                prompt: "duplicate",
                timeout_secs: 3600,
                request: None,
            },
        )
        .await?
        .is_none());
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(runs, 1);
    let links: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM runner_run_inbox WHERE run_id = $1 AND inbox_id = $2")
        .bind(first.id)
        .bind(item.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(links, 1);
    assert!(store.run_answer_payloads(first.id).await?.iter().any(|value| value.to_string().contains(&upload.to_string())));
    let item_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(item.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(item_status, "done");

    let resume_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Resume quest', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let resume_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
         VALUES ($1, 'task', 'claude', 'sonnet', 'resume-cli', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(resume_task)
    .fetch_one(&pool)
    .await?;
    let resume_payload = json!({
        "task_id": null,
        "from_owner": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_handoff": { "request": "Resume it", "question": "Which path?", "answer": "The safe one" }
    });
    let resume_seq = store
        .emit(
            NewEvent::new("message.created").agent(agent).actor(Some(user)).payload(resume_payload),
            Some((agent, "message")),
        )
        .await?;
    let resume_item = sqlx::query_as::<_, InboxItem>(
        "UPDATE agent_inbox SET status = 'processing' WHERE event_seq = $1 AND agent_id = $2 AND kind = 'message'
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(resume_seq)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let TaskResume::Resumed { session_id, run_id } = store
        .resume_clarification_task_session(agent, resume_task, "Fea", Some("continue with the answer"), &resume_item)
        .await?
    else {
        panic!("unbound answer did not resume")
    };
    assert_eq!(session_id, resume_session);
    assert!(store
        .resume_clarification_task_session(agent, resume_task, "Fea", Some("duplicate"), &resume_item)
        .await
        .is_err());
    let resumed_runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(resume_task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(resumed_runs, 1);
    let resume_links: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM runner_run_inbox WHERE run_id = $1 AND inbox_id = $2")
        .bind(run_id)
        .bind(resume_item.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(resume_links, 1);

    let guarded_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Guarded quest', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let guarded_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
         VALUES ($1, 'task', 'claude', 'sonnet', 'guarded-cli', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(guarded_task)
    .fetch_one(&pool)
    .await?;
    let bound_item: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, status, payload) VALUES ($1, 'task.assigned', 'pending', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({
        "task_id": guarded_task,
        "resume": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_status": "in_progress",
        "clarification_resume": false
    }))
    .fetch_one(&pool)
    .await?;
    let guarded_payload = json!({
        "task_id": null,
        "from_owner": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_handoff": { "request": "A regular reply", "question": "Continue?", "answer": "Yes" }
    });
    let guarded_seq = store
        .emit(
            NewEvent::new("message.created").agent(agent).actor(Some(user)).payload(guarded_payload),
            Some((agent, "message")),
        )
        .await?;
    let guarded_item = sqlx::query_as::<_, InboxItem>(
        "UPDATE agent_inbox SET status = 'processing' WHERE event_seq = $1 AND agent_id = $2 AND kind = 'message'
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(guarded_seq)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let error = store
        .resume_clarification_task_session(agent, guarded_task, "Fea", Some("ordinary reply"), &guarded_item)
        .await
        .expect_err("a bound clarification should win");
    assert_eq!(error.to_string(), crate::quests::CLARIFICATION_CONTINUING);
    let fresh_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status, task_id) VALUES ($1, 'task', 'claude', 'sonnet', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(guarded_task)
    .fetch_one(&pool)
    .await?;
    assert!(store
        .create_clarification_run(
            &guarded_item,
            NewRun {
                session_id: fresh_session,
                agent_id: agent,
                task_id: Some(guarded_task),
                kind: "task",
                status: "queued",
                fork_from: None,
                prompt: "ordinary reply",
                timeout_secs: 3600,
                request: None,
            },
        )
        .await?
        .is_none());
    let guarded_statuses: (String, String) = sqlx::query_as(
        "SELECT (SELECT status FROM agent_inbox WHERE id = $1), (SELECT status FROM agent_inbox WHERE id = $2)",
    )
    .bind(guarded_item.id)
    .bind(bound_item)
    .fetch_one(&pool)
    .await?;
    assert_eq!(guarded_statuses, ("processing".into(), "pending".into()));
    let guarded_runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(guarded_task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(guarded_runs, 0);
    let current_session_status: String = sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = $1")
        .bind(guarded_session)
        .fetch_one(&pool)
        .await?;
    assert_eq!(current_session_status, "active");

    let closed_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Closed quest', 'done', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let closed_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status, task_id) VALUES ($1, 'task', 'claude', 'sonnet', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(closed_task)
    .fetch_one(&pool)
    .await?;
    let closed_payload = json!({
        "task_id": null,
        "from_owner": true,
        "clarification_continuation": Uuid::new_v4(),
        "clarification_handoff": { "request": "Other work", "question": "Where?", "answer": "Here" }
    });
    let closed_seq = store
        .emit(
            NewEvent::new("message.created").agent(agent).actor(Some(user)).payload(closed_payload),
            Some((agent, "message")),
        )
        .await?;
    let closed_item = sqlx::query_as::<_, InboxItem>(
        "UPDATE agent_inbox SET status = 'processing' WHERE event_seq = $1 AND agent_id = $2 AND kind = 'message'
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(closed_seq)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert!(store
        .create_clarification_run(
            &closed_item,
            NewRun {
                session_id: closed_session,
                agent_id: agent,
                task_id: Some(closed_task),
                kind: "task",
                status: "queued",
                fork_from: None,
                prompt: "stale selection",
                timeout_secs: 3600,
                request: None,
            },
        )
        .await?
        .is_none());
    let closed_item_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(closed_item.id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(closed_item_status, "processing");
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id IN ($1, $2)")
        .bind(first.id)
        .bind(run_id)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_inbox SET status = 'done', done_at = NOW() WHERE id = $1")
        .bind(closed_item.id)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_inbox SET status = 'done', done_at = NOW() WHERE id = ANY($1)")
        .bind(vec![guarded_item.id, bound_item])
        .execute(&pool)
        .await?;
    Ok(())
}

#[tokio::test]
async fn clarification_answers_join_followups_in_both_orders() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(2).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("followup-clarification-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Kim', 'claude', 'haiku', $2) RETURNING id",
    )
    .bind(format!("followup-clarification-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'keep the answer', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
         VALUES ($1, 'task', 'claude', 'haiku', 'clarification-cli', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    let session = store.get_session(session_id).await?.expect("task session");
    let save_answer = |answer: &'static str, accepted_status: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2) RETURNING id",
            )
            .bind(agent)
            .bind(json!({
                "task_id": task,
                "resume": true,
                "brief": format!("Original request:\nKeep it private\n\nQuestion:\nWhich account?\n\nTheir answer:\n{answer}"),
                "clarification_continuation": Uuid::new_v4(),
                "clarification_status": accepted_status,
                "clarification_resume": accepted_status == "failed",
                "attachments": [{ "id": Uuid::new_v4(), "name": "private.bin" }],
            }))
            .fetch_one(&pool)
            .await
        }
    };

    let answer_first = save_answer("Team", "in_progress").await?;
    let first = store.start_followup(&session, "also keep the ordinary follow-up", "Ana", false).await?;
    let first_prompt: String = sqlx::query_scalar("SELECT prompt FROM session_runs WHERE id = $1")
        .bind(first.id)
        .fetch_one(&pool)
        .await?;
    assert!(first_prompt.contains("also keep the ordinary follow-up"));
    assert!(first_prompt.contains("Their answer:\nTeam"));
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM runner_run_inbox WHERE run_id = $1 AND inbox_id = $2")
            .bind(first.id)
            .bind(answer_first)
            .fetch_one(&pool)
            .await?,
        1
    );
    assert!(store.pending_steers(session.id).await?.iter().all(|steer| steer.id != first.id));
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1")
        .bind(first.id)
        .execute(&pool)
        .await?;

    let followup_first = store.start_followup(&session, "the queued request", "Ana", false).await?;
    let second_answer = save_answer("Personal", "in_progress").await?;
    let mut tx = pool.begin().await?;
    assert_eq!(
        adopt_saved_clarifications_into_queued_run(&mut tx, agent, task).await?,
        Some(followup_first.id)
    );
    assert_eq!(adopt_saved_clarifications_into_queued_run(&mut tx, agent, task).await?, None);
    tx.commit().await?;
    let second_prompt: String = sqlx::query_scalar("SELECT prompt FROM session_runs WHERE id = $1")
        .bind(followup_first.id)
        .fetch_one(&pool)
        .await?;
    assert!(second_prompt.contains("Their answer:\nPersonal"));
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM runner_run_inbox WHERE run_id = $1 AND inbox_id = $2")
            .bind(followup_first.id)
            .bind(second_answer)
            .fetch_one(&pool)
            .await?,
        1
    );

    sqlx::query("UPDATE session_runs SET status = 'running', started_at = NOW() WHERE id = $1")
        .bind(followup_first.id)
        .execute(&pool)
        .await?;
    let during_run = save_answer("Shared", "in_progress").await?;
    let item = sqlx::query_as::<_, InboxItem>(
        "UPDATE agent_inbox SET status = 'processing' WHERE id = $1
         RETURNING id, agent_id, kind, event_seq, payload, status, attempts, created_at",
    )
    .bind(during_run)
    .fetch_one(&pool)
    .await?;
    let TaskResume::Resumed { session_id, run_id } = store
        .resume_clarification_task_session(agent, task, "Kim", Some("continue"), &item)
        .await?
    else {
        panic!("the accepted answer should wait behind the running work")
    };
    assert_eq!(session_id, session.id);
    assert_ne!(run_id, followup_first.id);
    assert!(store.pending_steers(session.id).await?.iter().all(|steer| steer.id != run_id));
    assert!(!store.mark_steered(run_id, followup_first.id).await?);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM runner_run_inbox WHERE run_id = $1 AND inbox_id = $2")
            .bind(run_id)
            .bind(during_run)
            .fetch_one(&pool)
            .await?,
        1
    );
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id IN ($1, $2)")
        .bind(followup_first.id)
        .bind(run_id)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_tasks SET status = 'failed' WHERE id = $1")
        .bind(task)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_sessions SET status = 'failed' WHERE id = $1")
        .bind(session.id)
        .execute(&pool)
        .await?;
    let failed_answer = save_answer("Retry", "failed").await?;
    let failed_followup = store.start_followup(&session, "try the failed quest again", "Ana", false).await?;
    let failed_prompt: String = sqlx::query_scalar("SELECT prompt FROM session_runs WHERE id = $1")
        .bind(failed_followup.id)
        .fetch_one(&pool)
        .await?;
    assert!(failed_prompt.contains("Their answer:\nRetry"));
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT status FROM agent_inbox WHERE id = $1")
            .bind(failed_answer)
            .fetch_one(&pool)
            .await?,
        "done"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT status FROM agent_tasks WHERE id = $1")
            .bind(task)
            .fetch_one(&pool)
            .await?,
        "in_progress"
    );
    Ok(())
}

#[tokio::test]
async fn automatic_terminal_status_settles_clarifications_once() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let options = url.parse::<PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let store = WorldStore::new(pool.clone());
    let db = crate::db::Database::from_pool(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("terminal-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, status, status_detail)
         VALUES ($1, 'Ter', 'codex', 'gpt', $2, 'waiting', 'Waiting for answers') RETURNING id",
    )
    .bind(format!("ter-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let unrelated_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'unrelated', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;

    let done_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'finish', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let (done_card, done_continuation) = insert_closure_clarification(&pool, agent, done_task).await?;
    let done_inbox_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert!(db.update_status(done_task, "done").await?);
    assert!(db.update_status(done_task, "done").await?);
    let done_inbox_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(done_inbox_after, done_inbox_before);

    let failed_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'fail', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let (failed_card, failed_continuation) = insert_closure_clarification(&pool, agent, failed_task).await?;
    let failed_inbox_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    db.set_error(failed_task, "failed once").await?;
    let failed_inbox_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(failed_inbox_after, failed_inbox_before);
    let (resumed_card, resumed_continuation) = insert_closure_clarification(&pool, agent, failed_task).await?;
    let retry_inbox_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    db.set_error(failed_task, "failed again").await?;
    let retry_inbox_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(retry_inbox_after, retry_inbox_before);

    for (card, answers) in [(done_card, 1_i64), (failed_card, 1), (resumed_card, 0)] {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
            .bind(card.to_string())
            .fetch_one(&pool)
            .await?;
        assert_eq!(count, answers);
    }
    for (continuation, expected) in [
        (done_continuation, "done"),
        (failed_continuation, "done"),
        (resumed_continuation, "pending"),
    ] {
        let status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
            .bind(continuation)
            .fetch_one(&pool)
            .await?;
        assert_eq!(status, expected);
    }
    let quiet_answers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events
         WHERE type = 'message.created' AND payload->>'answer_card' IN ($1, $2) AND payload->>'quiet' = 'true'",
    )
    .bind(done_card.to_string())
    .bind(failed_card.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(quiet_answers, 2);
    let answered_agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, status, status_detail)
         VALUES ($1, 'Ans', 'codex', 'gpt', $2, 'waiting', 'Waiting for work') RETURNING id",
    )
    .bind(format!("ans-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let answered_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'answered', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(answered_agent)
    .fetch_one(&pool)
    .await?;
    let (answered_card, answered_continuation) = insert_closure_clarification(&pool, answered_agent, answered_task).await?;
    sqlx::query(
        "INSERT INTO agent_messages (agent_id, author_kind, author_user_id, body, meta)
         VALUES ($1, 'user', $2, 'Use the default', $3)",
    )
    .bind(answered_agent)
    .bind(user)
    .bind(json!({ "answers": answered_card }))
    .execute(&pool)
    .await?;
    assert!(db.update_status(answered_task, "done").await?);
    let answered_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(answered_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(answered_count, 1);
    let answered_continuation_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(answered_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(answered_continuation_status, "done");
    assert_eq!(store.get_agent(answered_agent).await?.expect("answered agent").status, "idle");
    let unrelated_status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1")
        .bind(unrelated_task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(unrelated_status, "in_progress");
    assert_eq!(store.get_agent(agent).await?.expect("agent").status, "idle");
    Ok(())
}

#[tokio::test]
async fn child_completion_settles_only_newly_closed_parent_clarifications() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let options = url.parse::<PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let db = crate::db::Database::from_pool(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("parent-close-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Par', 'codex', 'gpt', $2) RETURNING id",
    )
    .bind(format!("par-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let parent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'parent', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let child: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id)
         VALUES ($1, 'child', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(parent)
    .fetch_one(&pool)
    .await?;
    let (parent_card, parent_continuation) = insert_closure_clarification(&pool, agent, parent).await?;
    assert!(db.update_status(child, "done").await?);
    let parent_status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1")
        .bind(parent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(parent_status, "done");
    let parent_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(parent_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(parent_answers, 1);
    let parent_continuation_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(parent_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(parent_continuation_status, "done");

    let old_parent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, completed_at)
         VALUES ($1, 'old parent', 'done', $2, NOW() - INTERVAL '1 minute') RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let old_child: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id)
         VALUES ($1, 'old child', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(old_parent)
    .fetch_one(&pool)
    .await?;
    let (old_card, old_continuation) = insert_closure_clarification(&pool, agent, old_parent).await?;
    assert!(db.update_status(old_child, "done").await?);
    let old_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
        .bind(old_card.to_string())
        .fetch_one(&pool)
        .await?;
    assert_eq!(old_answers, 0);
    let old_continuation_status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
        .bind(old_continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(old_continuation_status, "pending");
    Ok(())
}

#[tokio::test]
async fn legacy_delete_settles_clarifications_before_cascading() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let options = url.parse::<PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let store = WorldStore::new(pool.clone());
    let db = crate::db::Database::from_pool(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Owner', 'write') RETURNING id")
        .bind(format!("delete-owner-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let other: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Other', 'write') RETURNING id")
        .bind(format!("delete-other-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, status, status_detail)
         VALUES ($1, 'Del', 'codex', 'gpt', $2, 'waiting', 'Waiting for answers') RETURNING id",
    )
    .bind(format!("delete-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let parent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'parent', 'in_progress', $2) RETURNING id",
    )
    .bind(owner)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let child: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, parent_task_id)
         VALUES ($1, 'child', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(owner)
    .bind(agent)
    .bind(parent)
    .fetch_one(&pool)
    .await?;
    let (parent_card, parent_continuation) = insert_closure_clarification(&pool, agent, parent).await?;
    let (child_card, child_continuation) = insert_closure_clarification(&pool, agent, child).await?;
    let contextual_card: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta)
         VALUES ($1, 'agent', $1, 'Which child detail?', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "kind": "ask", "clarify_request": { "context_task_id": child } }))
    .fetch_one(&pool)
    .await?;
    let inbox_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;

    assert_eq!(db.delete_task(parent, other).await?, 0);
    let untouched: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_tasks WHERE id IN ($1, $2)")
        .bind(parent)
        .bind(child)
        .fetch_one(&pool)
        .await?;
    assert_eq!(untouched, 2);
    let unauthorized_answers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' IN ($1, $2)",
    )
    .bind(parent_card.to_string())
    .bind(child_card.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(unauthorized_answers, 0);
    let unauthorized_contextual_answers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1",
    )
    .bind(contextual_card.to_string())
    .fetch_one(&pool)
    .await?;
    assert_eq!(unauthorized_contextual_answers, 0);
    for continuation in [parent_continuation, child_continuation] {
        let status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
            .bind(continuation)
            .fetch_one(&pool)
            .await?;
        assert_eq!(status, "pending");
    }
    assert_eq!(store.get_agent(agent).await?.expect("agent").status, "waiting");

    assert_eq!(db.delete_task(parent, owner).await?, 1);
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_tasks WHERE id IN ($1, $2)")
        .bind(parent)
        .bind(child)
        .fetch_one(&pool)
        .await?;
    assert_eq!(remaining, 0);
    for card in [parent_card, child_card, contextual_card] {
        let answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE meta->>'answers' = $1")
            .bind(card.to_string())
            .fetch_one(&pool)
            .await?;
        assert_eq!(answers, 1);
    }
    for continuation in [parent_continuation, child_continuation] {
        let status: String = sqlx::query_scalar("SELECT status FROM agent_inbox WHERE id = $1")
            .bind(continuation)
            .fetch_one(&pool)
            .await?;
        assert_eq!(status, "done");
    }
    let inbox_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    assert_eq!(inbox_after, inbox_before);
    assert_eq!(store.get_agent(agent).await?.expect("agent").status, "idle");
    Ok(())
}
