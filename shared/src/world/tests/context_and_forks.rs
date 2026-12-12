#[allow(unused_imports)]
use super::*;

#[test]
fn converts_github_urls_to_raw() {
    assert_eq!(
        raw_skill_url("https://github.com/a/b/tree/main/skills/deploy"),
        "https://raw.githubusercontent.com/a/b/main/skills/deploy/SKILL.md"
    );
    assert_eq!(
        raw_skill_url("https://github.com/a/b/blob/main/x/SKILL.md"),
        "https://raw.githubusercontent.com/a/b/main/x/SKILL.md"
    );
}

#[test]
fn parses_frontmatter() {
    let source = "---\nname: deploy\ndescription: \"Ship it\"\nmetadata:\n  owner: infra\n---\n# Steps\nrun";
    let (name, desc, body) = parse_skill_markdown(source);
    assert_eq!(name.as_deref(), Some("deploy"));
    assert_eq!(desc.as_deref(), Some("Ship it"));
    assert_eq!(body, source);
    let (n, d, b) = parse_skill_markdown("plain");
    assert!(n.is_none() && d.is_none());
    assert_eq!(b, "plain");
}

#[test]
fn rejects_empty_skill_body() {
    let (name, desc, body) = parse_skill_markdown("---\nname: deploy\ndescription: Ship it\n---\n  \n");
    assert_eq!(name.as_deref(), Some("deploy"));
    assert_eq!(desc.as_deref(), Some("Ship it"));
    assert!(body.is_empty());
}

#[tokio::test]
async fn retry_lifecycle_is_atomic() -> anyhow::Result<()> {
    let Some(database_url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(8).connect(&database_url).await?;
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("retry-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Retry', 'codex', 'test', $2) RETURNING id",
    )
    .bind(format!("retry-{tag}"))
    .bind(user)
    .fetch_one(&pool)
    .await?;
    let workspace = std::env::temp_dir().join(format!("world-retry-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&workspace)?;
    let workspace = workspace.to_string_lossy().to_string();
    let store = WorldStore::new(pool.clone());
    let main_session = Uuid::new_v4();
    insert_session(&pool, main_session, agent, "main", "active", None, None, Some("main"), Some(&workspace), None).await?;

    let failed_task = Uuid::new_v4();
    let task_session = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO agent_tasks (id, user_id, title, status, error_message)
         VALUES ($1, $2, 'failed retry', 'failed', 'boom')",
    )
    .bind(failed_task)
    .bind(user)
    .execute(&pool)
    .await?;
    insert_session(&pool, task_session, agent, "task", "failed", Some(failed_task), None, Some("saved"), Some(&workspace), None).await?;
    sqlx::query("UPDATE agent_sessions SET usage_baseline = '{\"input_tokens\":12}' WHERE id = $1")
        .bind(task_session)
        .execute(&pool)
        .await?;
    store.set_session_cli_id(task_session, "checkpoint").await?;
    let checkpoint: (Option<String>, serde_json::Value, String) = sqlx::query_as(
        "SELECT cli_session_id, usage_baseline, status FROM agent_sessions WHERE id = $1",
    )
    .bind(task_session)
    .fetch_one(&pool)
    .await?;
    assert_eq!(checkpoint, (Some("checkpoint".into()), serde_json::json!({ "input_tokens": 12 }), "failed".into()));
    let task_run = insert_run(&pool, task_session, agent, Some(failed_task), "task", "failed", Some(main_session)).await?;
    let retried = store.retry_run(task_run, user).await?;
    assert_eq!(retried.retry_mode, "resume");
    let retried_run = retried.run.unwrap();
    assert_eq!(retried_run.kind, "task");
    assert!(retried_run.fork_from.is_none());
    assert_eq!(retried_run.request, Some(serde_json::json!({ "retry": 1 })));
    let recovered: (String, Option<String>, String) = sqlx::query_as(
        "SELECT t.status, t.error_message, s.status FROM agent_tasks t JOIN agent_sessions s ON s.task_id = t.id WHERE t.id = $1",
    )
    .bind(failed_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(recovered, ("in_progress".into(), None, "active".into()));

    let review_task = Uuid::new_v4();
    let parent = Uuid::new_v4();
    let review = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO agent_tasks (id, user_id, title, status, error_message)
         VALUES ($1, $2, 'review retry', 'failed', 'review failed')",
    )
    .bind(review_task)
    .bind(user)
    .execute(&pool)
    .await?;
    insert_session(&pool, parent, agent, "task", "failed", Some(review_task), None, Some("executor"), Some(&workspace), None).await?;
    insert_session(&pool, review, agent, "review", "failed", Some(review_task), Some(parent), None, Some(&workspace), None).await?;
    let review_run = insert_run(&pool, review, agent, Some(review_task), "review", "timed_out", None).await?;
    store.retry_run(review_run, user).await?;
    let review_state: (String, String, String) = sqlx::query_as(
        "SELECT r.status, p.status, t.status FROM agent_sessions r JOIN agent_sessions p ON p.id = r.parent_session_id JOIN agent_tasks t ON t.id = r.task_id WHERE r.id = $1",
    )
    .bind(review)
    .fetch_one(&pool)
    .await?;
    assert_eq!(review_state, ("active".into(), "completed".into(), "in_progress".into()));

    let manual_task = Uuid::new_v4();
    let manual_review = Uuid::new_v4();
    sqlx::query("INSERT INTO agent_tasks (id, user_id, title, status) VALUES ($1, $2, 'manual review retry', 'done')")
        .bind(manual_task)
        .bind(user)
        .execute(&pool)
        .await?;
    insert_session(&pool, manual_review, agent, "review", "failed", Some(manual_task), Some(parent), None, Some(&workspace), Some(serde_json::json!({ "manual": true }))).await?;
    let manual_run = insert_run(&pool, manual_review, agent, Some(manual_task), "review", "failed", None).await?;
    store.retry_run(manual_run, user).await?;
    let manual_status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1")
        .bind(manual_task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(manual_status, "done");

    let missing_task = Uuid::new_v4();
    let missing_session = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO agent_tasks (id, user_id, title, status, error_message)
         VALUES ($1, $2, 'missing workspace retry', 'failed', 'boom')",
    )
    .bind(missing_task)
    .bind(user)
    .execute(&pool)
    .await?;
    insert_session(&pool, missing_session, agent, "task", "failed", Some(missing_task), None, None, None, None).await?;
    let missing_run = insert_run(&pool, missing_session, agent, Some(missing_task), "task", "failed", None).await?;
    assert!(matches!(store.retry_run(missing_run, user).await, Err(RetryRunError::Conflict(_))));
    sqlx::query("UPDATE agent_sessions SET working_dir = ' ' WHERE id = $1")
        .bind(missing_session)
        .execute(&pool)
        .await?;
    assert!(matches!(store.retry_run(missing_run, user).await, Err(RetryRunError::Conflict(_))));

    let worker_only_task = Uuid::new_v4();
    let worker_only_session = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO agent_tasks (id, user_id, title, status, error_message)
         VALUES ($1, $2, 'worker workspace retry', 'failed', 'boom')",
    )
    .bind(worker_only_task)
    .bind(user)
    .execute(&pool)
    .await?;
    insert_session(
        &pool,
        worker_only_session,
        agent,
        "task",
        "failed",
        Some(worker_only_task),
        None,
        None,
        Some("/worker-only/not-mounted-in-api"),
        None,
    )
    .await?;
    let worker_only_run = insert_run(
        &pool,
        worker_only_session,
        agent,
        Some(worker_only_task),
        "task",
        "failed",
        None,
    )
    .await?;
    let visible = store.list_runs_for_session(worker_only_session).await?;
    assert!(visible[0].retryable);
    assert!(store.retry_run(worker_only_run, user).await?.run.is_some());

    let stale_session = Uuid::new_v4();
    insert_session(&pool, stale_session, agent, "aside", "failed", None, None, None, Some(&workspace), None).await?;
    let stale_run = insert_run(&pool, stale_session, agent, None, "aside", "failed", None).await?;
    let newer_run = insert_run(&pool, stale_session, agent, None, "aside", "completed", None).await?;
    sqlx::query(
        "UPDATE session_runs SET created_at = CASE id
           WHEN $1 THEN TIMESTAMPTZ '2025-01-01 00:00:00+00'
           ELSE TIMESTAMPTZ '2025-01-01 00:00:01+00'
         END WHERE id IN ($1, $2)",
    )
    .bind(stale_run)
    .bind(newer_run)
    .execute(&pool)
    .await?;
    let ordered: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM session_runs WHERE session_id = $1 ORDER BY created_at, id")
        .bind(stale_session)
        .fetch_all(&pool)
        .await?;
    assert_eq!(ordered, vec![stale_run, newer_run]);
    assert!(matches!(store.retry_run(stale_run, user).await, Err(RetryRunError::Conflict(_))));

    let turn_run = insert_run(&pool, main_session, agent, None, "turn", "failed", None).await?;
    let turn_retry = store.retry_run(turn_run, user).await?;
    assert!(turn_retry.run.is_none());
    assert_eq!(turn_retry.retry_mode, "resume");
    let turn_counts: (i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND status = 'pending'),
           (SELECT COUNT(*) FROM session_runs WHERE session_id = $2 AND status = 'queued')",
    )
    .bind(agent)
    .bind(main_session)
    .fetch_one(&pool)
    .await?;
    assert_eq!(turn_counts, (1, 0));
    assert!(matches!(store.retry_run(turn_run, user).await, Err(RetryRunError::Conflict(_))));

    let shared_task = Uuid::new_v4();
    let completed_session = Uuid::new_v4();
    let failed_review = Uuid::new_v4();
    sqlx::query("INSERT INTO agent_tasks (id, user_id, title, status) VALUES ($1, $2, 'simultaneous retry', 'done')")
        .bind(shared_task)
        .bind(user)
        .execute(&pool)
        .await?;
    insert_session(&pool, completed_session, agent, "task", "completed", Some(shared_task), None, Some("task"), Some(&workspace), None).await?;
    insert_session(&pool, failed_review, agent, "review", "failed", Some(shared_task), Some(completed_session), Some("review"), Some(&workspace), Some(serde_json::json!({ "manual": true }))).await?;
    let followup_run = insert_run(&pool, completed_session, agent, Some(shared_task), "followup", "failed", None).await?;
    let concurrent_review = insert_run(&pool, failed_review, agent, Some(shared_task), "review", "failed", None).await?;
    let left = tokio::spawn({
        let store = store.clone();
        async move { store.retry_run(followup_run, user).await }
    });
    let right = tokio::spawn({
        let store = store.clone();
        async move { store.retry_run(concurrent_review, user).await }
    });
    let results = [left.await?, right.await?];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(results.iter().filter(|result| matches!(result, Err(RetryRunError::Conflict(_)))).count(), 1);

    sqlx::query("DELETE FROM world_events WHERE agent_id = $1 OR actor_user_id = $2")
        .bind(agent)
        .bind(user)
        .execute(&pool)
        .await?;
    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(&pool).await?;
    pool.close().await;
    std::fs::remove_dir_all(&workspace)?;
    Ok(())
}

#[tokio::test]
async fn finished_reports_dedupe_against_the_latest_one() -> anyhow::Result<()> {
    let Some(database_url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let admin = PgPoolOptions::new().max_connections(1).connect(&database_url).await?;
    let schema = format!("world_finished_test_{}", Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {schema}")).execute(&admin).await?;
    let options = PgConnectOptions::from_str(&database_url)?.options([("search_path", schema.as_str())]);
    let pool = PgPoolOptions::new().max_connections(2).connect_with(options).await?;
    sqlx::raw_sql(
        "CREATE TABLE world_events (
           seq BIGSERIAL PRIMARY KEY, type TEXT NOT NULL, agent_id UUID, session_id UUID, run_id UUID,
           task_id UUID, actor_user_id UUID, payload JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT NOW()
         );
         CREATE TABLE agent_tasks (id UUID PRIMARY KEY, status TEXT NOT NULL);
         CREATE TABLE agent_sessions (id UUID PRIMARY KEY, task_id UUID);",
    )
    .execute(&pool)
    .await?;
    let store = WorldStore::new(pool.clone());
    let session = Uuid::new_v4();
    let quest = Uuid::new_v4();
    sqlx::query("INSERT INTO agent_tasks (id, status) VALUES ($1, 'failed')").bind(quest).execute(&pool).await?;
    sqlx::query("INSERT INTO agent_sessions (id, task_id) VALUES ($1, $2)").bind(session).bind(quest).execute(&pool).await?;
    let report = serde_json::json!({ "summary": "shipped the fix" });
    let insert = |payload: serde_json::Value| {
        let pool = pool.clone();
        async move {
            sqlx::query("INSERT INTO world_events (type, session_id, payload) VALUES ('task.finished', $1, $2)")
                .bind(session)
                .bind(payload)
                .execute(&pool)
                .await
        }
    };
    assert!(!store.finished_report_unchanged(session, &report, Some("https://example/pr/1"), None).await?);
    insert(serde_json::json!({ "report": report, "pr_url": "https://example/pr/1", "error": null })).await?;
    assert!(store.finished_report_unchanged(session, &report, Some("https://example/pr/1"), None).await?);
    assert!(!store.finished_report_unchanged(session, &report, Some("https://example/pr/2"), None).await?);
    assert!(!store.finished_report_unchanged(session, &report, Some("https://example/pr/1"), Some("boom")).await?);
    assert!(!store.finished_report_unchanged(session, &serde_json::json!({ "summary": "new work" }), Some("https://example/pr/1"), None).await?);
    insert(serde_json::json!({ "report": report, "pr_url": "https://example/pr/1", "error": "boom" })).await?;
    assert!(store.finished_report_unchanged(session, &report, Some("https://example/pr/1"), Some("boom")).await?);
    assert!(!store.finished_report_unchanged(session, &report, Some("https://example/pr/1"), None).await?);
    sqlx::query("UPDATE agent_tasks SET status = 'in_progress' WHERE id = $1").bind(quest).execute(&pool).await?;
    assert!(
        !store.finished_report_unchanged(session, &report, Some("https://example/pr/1"), Some("boom")).await?,
        "a failure is announced again once the quest was reopened"
    );
    let other_session = Uuid::new_v4();
    assert!(!store.finished_report_unchanged(other_session, &report, Some("https://example/pr/1"), Some("boom")).await?);
    pool.close().await;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE")).execute(&admin).await?;
    Ok(())
}

#[tokio::test]
async fn agent_cost_totals_follow_every_run_change() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let mut agents = Vec::new();
    for name in ["a", "b"] {
        agents.push(
            sqlx::query_scalar::<_, Uuid>("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, $2, 'claude', 'sonnet') RETURNING id")
                .bind(format!("usage-{name}-{tag}"))
                .bind(name)
                .fetch_one(&pool)
                .await?,
        );
    }
    let session: Uuid = sqlx::query_scalar("INSERT INTO agent_sessions (agent_id, role, backend, model) VALUES ($1, 'main', 'claude', 'sonnet') RETURNING id")
        .bind(agents[0])
        .fetch_one(&pool)
        .await?;
    let mut runs = Vec::new();
    for i in 0..6 {
        runs.push(
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, cost_usd, input_tokens, cached_input_tokens, output_tokens, cache_usage_measured)
                 VALUES ($1, $2, 'turn', 'completed', 'x', $3, $4, 5, 7, $5) RETURNING id",
            )
            .bind(session)
            .bind(agents[0])
            .bind(0.1 * f64::from(i) + 0.013)
            .bind(i64::from(i) * 100)
            .bind(i % 2 == 0)
            .fetch_one(&pool)
            .await?,
        );
    }
    sqlx::query("UPDATE session_runs SET cost_usd = cost_usd + 0.25, output_tokens = output_tokens + 11 WHERE id = ANY($1)")
        .bind(&runs[..3])
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE session_runs SET input_tokens = input_tokens - 10, cached_input_tokens = cached_input_tokens - 2 WHERE id = $1")
        .bind(runs[2])
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE session_runs SET agent_id = $2 WHERE id = $1").bind(runs[3]).bind(agents[1]).execute(&pool).await?;
    sqlx::query("DELETE FROM session_runs WHERE id = $1").bind(runs[4]).execute(&pool).await?;
    let expected: Vec<(Uuid, f64, i64, i64, i64)> = sqlx::query_as(
        "SELECT agent_id, SUM(cost_usd)::float8, SUM(input_tokens + cached_input_tokens + output_tokens)::int8,
                COALESCE(SUM(input_tokens) FILTER (WHERE cache_usage_measured), 0)::int8,
                COALESCE(SUM(cached_input_tokens) FILTER (WHERE cache_usage_measured), 0)::int8
         FROM session_runs WHERE agent_id = ANY($1) GROUP BY agent_id",
    )
    .bind(&agents)
    .fetch_all(&pool)
    .await?;
    let totals = store.agent_costs(&agents).await?;
    assert_eq!(totals.len(), expected.len());
    for (agent, cost, tokens, input, cached) in expected {
        let (got_cost, got_tokens, got_input, got_cached) = totals[&agent];
        assert!((got_cost - cost).abs() < 1e-9, "{got_cost} vs {cost}");
        assert_eq!(got_tokens, tokens);
        assert_eq!((got_input, got_cached), (Some(input), Some(cached)));
        assert_eq!(store.agent_cost(agent).await?, (got_cost, got_tokens, got_input, got_cached));
    }
    let retained = store.agent_cost(agents[0]).await?;
    sqlx::query("UPDATE agent_usage_totals SET cost_usd = cost_usd + 10, tokens = tokens + 1000 WHERE agent_id = $1")
        .bind(agents[0])
        .execute(&pool)
        .await?;
    let before_cleanup = store.agent_cost(agents[0]).await?;
    assert_eq!((before_cleanup.2, before_cleanup.3), (retained.2, retained.3));
    assert!((before_cleanup.0 - retained.0 - 10.0).abs() < 1e-9, "older pruned cost history stays in the lifetime total");
    assert_eq!(before_cleanup.1, retained.1 + 1000, "older pruned token history stays in the lifetime total");
    let mut cleanup = pool.begin().await?;
    sqlx::query("SET LOCAL loka.cleanup = 'on'").execute(&mut *cleanup).await?;
    sqlx::query("DELETE FROM session_runs WHERE id = $1").bind(runs[5]).execute(&mut *cleanup).await?;
    cleanup.commit().await?;
    assert_eq!(store.agent_cost(agents[0]).await?, before_cleanup, "cleanup keeps lifetime usage from pruned runs");
    sqlx::query("DELETE FROM agent_profiles WHERE id = ANY($1)").bind(&agents).execute(&pool).await?;
    assert!(store.agent_costs(&agents).await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn compaction_that_cannot_help_waits_for_growth() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'c', 'claude', 'sonnet') RETURNING id")
        .bind(format!("compact-{tag}"))
        .fetch_one(&pool)
        .await?;
    let session: Uuid = sqlx::query_scalar("INSERT INTO agent_sessions (agent_id, role, backend, model) VALUES ($1, 'main', 'claude', 'sonnet') RETURNING id")
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    let run = |prompt: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, created_at)
                 VALUES ($1, $2, 'turn', 'completed', $3, clock_timestamp()) RETURNING id",
            )
            .bind(session)
            .bind(agent)
            .bind(prompt)
            .fetch_one(&pool)
            .await
        }
    };
    let limit = 120_000;
    let first = run("hello").await?;
    assert!(store.should_compact(session, first, 130_000, limit).await?);
    run(super::COMPACT_PROMPT).await?;
    let after = run("next").await?;
    assert!(!store.should_compact(session, after, 133_000, limit).await?);
    let later = run("later").await?;
    assert!(!store.should_compact(session, later, 140_000, limit).await?);
    assert!(store.should_compact(session, later, 170_000, limit).await?);
    run(super::COMPACT_PROMPT).await?;
    let fixed = run("after a good compaction").await?;
    assert!(!store.should_compact(session, fixed, 40_000, limit).await?);
    let grown = run("grown").await?;
    assert!(store.should_compact(session, grown, 121_000, limit).await?);
    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn auto_context_limit_saves_queues_once_and_falls_back_to_reset() -> anyhow::Result<()> {
    use crate::context::{
        AutoAction, AutoUpdate, AUTO_ACTION_INVALID, AUTO_FELL_BACK, AUTO_NOTHING_SENT, AUTO_TOKENS_INVALID,
        AUTO_TOKENS_OVER_MAX, COMPACT_INBOX_KIND,
    };
    use serde_json::{json, Value};
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let mut people = Vec::new();
    for who in ["owner", "other"] {
        people.push(
            sqlx::query_scalar::<_, Uuid>("INSERT INTO users (email) VALUES ($1) RETURNING id")
                .bind(format!("auto-{who}-{tag}@example.test"))
                .fetch_one(&pool)
                .await?,
        );
    }
    let (owner, other) = (people[0], people[1]);
    let agent_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'a', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("auto-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, context_tokens)
         VALUES ($1, 'main', 'claude', 'sonnet', $2, 140000) RETURNING id",
    )
    .bind(agent_id)
    .bind(format!("cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    let agent = store.get_agent(agent_id).await?.expect("agent");
    let events = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>(
                "SELECT payload FROM world_events WHERE agent_id = $1 AND type = 'agent.context' ORDER BY seq",
            )
            .bind(agent_id)
            .fetch_all(&pool)
            .await
        }
    };
    let run = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, created_at)
                 VALUES ($1, $2, 'turn', 'completed', 'hello', clock_timestamp()) RETURNING id",
            )
            .bind(session)
            .bind(agent_id)
            .fetch_one(&pool)
            .await
        }
    };
    let inbox = |kind: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>(
                "SELECT payload FROM agent_inbox WHERE agent_id = $1 AND kind = $2 AND status = 'pending' ORDER BY id",
            )
            .bind(agent_id)
            .bind(kind)
            .fetch_all(&pool)
            .await
        }
    };

    let view = store.context_view(&agent).await?;
    assert_eq!(view.auto_context_tokens, None);
    assert_eq!(view.auto_context_action, "compact");
    assert_eq!(view.max_tokens, Some(200_000));

    let set = json!({ "auto_context_tokens": 150_000 });
    assert!(matches!(store.update_auto_context(&agent, other, &set).await?, AutoUpdate::NotOwner));
    for (body, reason) in [
        (json!({}), AUTO_NOTHING_SENT),
        (json!({ "auto_context_tokens": 9_999 }), AUTO_TOKENS_INVALID),
        (json!({ "auto_context_tokens": 200_000 }), AUTO_TOKENS_OVER_MAX),
        (json!({ "auto_context_action": null }), AUTO_ACTION_INVALID),
        (json!({ "auto_context_action": "clear" }), AUTO_ACTION_INVALID),
    ] {
        match store.update_auto_context(&agent, owner, &body).await? {
            AutoUpdate::Invalid(got) => assert_eq!(got, reason, "{body}"),
            other => panic!("{body} should be refused, got {other:?}"),
        }
    }
    assert!(events().await?.is_empty());
    assert_eq!(store.auto_context(agent_id).await?.tokens, None);

    match store.update_auto_context(&agent, owner, &set).await? {
        AutoUpdate::Saved { view, changed } => {
            assert!(changed);
            assert_eq!(view.auto_context_tokens, Some(150_000));
            assert_eq!(view.auto_context_action, "compact");
        }
        other => panic!("expected a save, got {other:?}"),
    }
    let announced = events().await?;
    assert_eq!(announced.len(), 1);
    assert_eq!(announced[0]["auto_context_tokens"], 150_000);
    assert_eq!(announced[0]["quiet"], true);
    assert!(matches!(
        store.update_auto_context(&agent, owner, &set).await?,
        AutoUpdate::Saved { changed: false, .. }
    ));
    assert_eq!(events().await?.len(), 1);

    let refused = sqlx::query("UPDATE agent_profiles SET auto_context_tokens = 9999 WHERE id = $1")
        .bind(agent_id)
        .execute(&pool)
        .await;
    assert!(refused.is_err(), "the database must refuse limits under 10000");

    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, None);
    sqlx::query("UPDATE agent_sessions SET context_tokens = 160000 WHERE id = $1").bind(session).execute(&pool).await?;
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, Some(AutoAction::Compact));
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, None);
    let compacts = inbox(COMPACT_INBOX_KIND).await?;
    assert_eq!(compacts.len(), 1, "one crossing queues one compaction");
    assert_eq!(compacts[0]["origin"], "auto");
    assert_eq!(compacts[0]["requested_action"], "compact");
    assert_eq!(compacts[0]["action"], "compact");
    assert_eq!(compacts[0]["fallback_reason"], Value::Null);
    let latest = events().await?.pop().expect("event");
    assert_eq!(latest["pending"], "compact");
    assert_eq!(latest["auto"]["action"], "compact");
    let floors: (Option<i32>, Option<i32>) =
        sqlx::query_as("SELECT compact_floor, auto_compact_floor FROM agent_sessions WHERE id = $1")
            .bind(session)
            .fetch_one(&pool)
            .await?;
    assert_eq!(floors.0, None, "the per-agent limit never moves the global compaction floor");

    let auto_floor = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<i32>>("SELECT auto_compact_floor FROM agent_sessions WHERE id = $1")
                .bind(session)
                .fetch_one(&pool)
                .await
        }
    };
    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, created_at)
         VALUES ($1, $2, 'turn', 'completed', $3, clock_timestamp())",
    )
    .bind(session)
    .bind(agent_id)
    .bind(super::COMPACT_PROMPT)
    .execute(&pool)
    .await?;
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, None, "a stuck compaction waits");
    assert_eq!(auto_floor().await?, Some(160_000));
    sqlx::query("UPDATE agent_sessions SET context_tokens = 140000 WHERE id = $1").bind(session).execute(&pool).await?;
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, None);
    assert_eq!(auto_floor().await?, None, "dropping under the limit clears the floor");
    sqlx::query("UPDATE agent_sessions SET context_tokens = 150000 WHERE id = $1").bind(session).execute(&pool).await?;
    assert_eq!(
        store.auto_context_cleanup(agent_id, run().await?).await?,
        Some(AutoAction::Compact),
        "the next crossing fires at the configured limit again"
    );
    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("UPDATE agent_sessions SET auto_compact_floor = 160000 WHERE id = $1").bind(session).execute(&pool).await?;
    assert!(matches!(
        store.update_auto_context(&agent, owner, &json!({ "auto_context_tokens": 155_000 })).await?,
        AutoUpdate::Saved { changed: true, .. }
    ));
    assert_eq!(auto_floor().await?, None, "a new limit clears the floor");
    assert!(matches!(
        store.update_auto_context(&agent, owner, &set).await?,
        AutoUpdate::Saved { changed: true, .. }
    ));
    sqlx::query("UPDATE agent_sessions SET context_tokens = 160000 WHERE id = $1").bind(session).execute(&pool).await?;

    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("UPDATE agent_profiles SET cli = 'cursor', model = 'composer-2.5' WHERE id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("UPDATE agent_sessions SET backend = 'cursor', model = 'composer-2.5' WHERE id = $1").bind(session).execute(&pool).await?;
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, Some(AutoAction::Reset));
    let resets = inbox(super::RESET_INBOX_KIND).await?;
    assert_eq!(resets.len(), 1);
    assert_eq!(resets[0]["requested_action"], "compact");
    assert_eq!(resets[0]["action"], "reset");
    assert_eq!(resets[0]["fallback_reason"], AUTO_FELL_BACK);
    let latest = events().await?.pop().expect("event");
    assert_eq!(latest["pending"], "reset");
    assert_eq!(latest["auto"]["fallback_reason"], AUTO_FELL_BACK);
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, None);
    assert_eq!(inbox(super::RESET_INBOX_KIND).await?.len(), 1);

    sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("UPDATE agent_profiles SET paused_reason = 'test' WHERE id = $1").bind(agent_id).execute(&pool).await?;
    assert_eq!(store.auto_context_cleanup(agent_id, run().await?).await?, None);

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(&people).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn oversized_main_sessions_start_quests_fresh_once() -> anyhow::Result<()> {
    use crate::context::{ForkChoice, COMPACT_INBOX_KIND};
    use crate::context_budget::RECOVERY_CAUSE;
    use crate::run_causes::{diagnose, RunEnd};
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("fork-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Fork', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("fork-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let main_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, context_tokens)
         VALUES ($1, 'main', 'claude', 'sonnet', $2, 1000) RETURNING id",
    )
    .bind(agent_id)
    .bind(format!("cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    store
        .save_own_notes(agent_id, Some(owner), None, &format!("fork-{tag}-notes"), "notes", "Remember the blue widget.")
        .await?;
    let agent = store.get_agent(agent_id).await?.expect("agent");
    let main = store.get_session(main_id).await?.expect("main");
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fork));
    use crate::context::QuestContext;
    assert_eq!(agent.quest_context, "lean", "new and existing agents start lean");
    let level = QuestContext::resolve(None, &agent.quest_context);
    assert_eq!(store.fork_choice(&agent, &main, level).await?, ForkChoice::Lean { used: 1000, level: QuestContext::Lean });
    assert_eq!(store.fork_choice(&agent, &main, QuestContext::Auto).await?, ForkChoice::Fork);
    assert_eq!(
        store.fork_choice(&agent, &main, QuestContext::resolve(Some("full"), &agent.quest_context)).await?,
        ForkChoice::Fork,
        "a quest override wins over the agent setting"
    );
    let updated = store
        .update_agent(agent_id, &AgentUpdate { quest_context: Some("auto".into()), ..Default::default() })
        .await?
        .expect("agent");
    assert_eq!(updated.quest_context, "auto");
    let refused = sqlx::query("UPDATE agent_profiles SET quest_context = 'huge' WHERE id = $1").bind(agent_id).execute(&pool).await;
    assert!(refused.is_err(), "the check constraint refuses unknown levels");

    sqlx::query("UPDATE agent_sessions SET context_tokens = 120000 WHERE id = $1").bind(main_id).execute(&pool).await?;
    let main = store.get_session(main_id).await?.expect("main");
    assert_eq!(
        store.fork_choice(&agent, &main, QuestContext::Auto).await?,
        ForkChoice::Lean { used: 120_000, level: QuestContext::Auto },
        "auto stops forking past half of the 200k window"
    );

    sqlx::query("UPDATE agent_sessions SET context_tokens = 150000 WHERE id = $1").bind(main_id).execute(&pool).await?;
    let main = store.get_session(main_id).await?.expect("main");
    match store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await? {
        ForkChoice::Fresh { used, limit, compacting } => {
            assert_eq!((used, limit), (150_000, 140_000));
            assert!(compacting);
        }
        other => panic!("an oversized main session must not fork: {other:?}"),
    }
    let compacts: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = $2 AND status = 'pending'",
    )
    .bind(agent_id)
    .bind(COMPACT_INBOX_KIND)
    .fetch_one(&pool)
    .await?;
    assert_eq!(compacts, 1);

    let task_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status) VALUES ($1, 'fork', 'in_progress') RETURNING id",
    )
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let task_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id, task_id, cli_session_id)
         VALUES ($1, 'task', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
    )
    .bind(agent_id)
    .bind(main_id)
    .bind(task_id)
    .bind(format!("fork-cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    let failed: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, error)
         VALUES ($1, $2, $3, 'task', 'failed', $4, 'Build the blue widget brief.', 'Prompt is too long') RETURNING id",
    )
    .bind(task_session)
    .bind(agent_id)
    .bind(task_id)
    .bind(main_id)
    .fetch_one(&pool)
    .await?;
    let inbox_upload = Uuid::new_v4();
    let answer_upload = Uuid::new_v4();
    let continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, status, payload)
         VALUES ($1, 'task.assigned', 'done', $2) RETURNING id",
    )
    .bind(agent_id)
    .bind(json!({
        "task_id": task_id,
        "clarification_continuation": Uuid::new_v4(),
        "attachments": [{ "id": inbox_upload, "name": "inbox.bin", "mime": "application/octet-stream" }],
    }))
    .fetch_one(&pool)
    .await?;
    sqlx::query("INSERT INTO runner_run_inbox (run_id, inbox_id) VALUES ($1, $2)")
        .bind(failed)
        .bind(continuation)
        .execute(&pool)
        .await?;
    let card: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, body, meta)
         VALUES ($1, 'agent', 'Which file?', $2) RETURNING id",
    )
    .bind(agent_id)
    .bind(json!({ "clarification": { "task_id": task_id, "session_id": task_session } }))
    .fetch_one(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO agent_messages (agent_id, author_kind, body, run_id, meta)
         VALUES ($1, 'user', 'This one', $2, $3)",
    )
    .bind(agent_id)
    .bind(failed)
    .bind(json!({
        "answers": card,
        "attachments": [{ "id": answer_upload, "name": "answer.bin", "mime": "application/octet-stream" }],
    }))
    .execute(&pool)
    .await?;
    let end = RunEnd { kind: "task", error: Some("Prompt is too long"), output: "", turns: 0, timed_out: false };
    let diagnosis = diagnose(&end);
    let retry = store.recover_overflow(failed, diagnosis.overflowed()).await?.expect("one fresh retry");
    let retry_payloads = store.run_answer_payloads(retry).await?;
    let retry_attachments = retry_payloads
        .iter()
        .filter_map(|payload| payload.get("attachments").and_then(Value::as_array))
        .flatten()
        .filter_map(|attachment| attachment.get("id").and_then(Value::as_str).and_then(|id| id.parse::<Uuid>().ok()))
        .collect::<Vec<_>>();
    assert!(retry_attachments.contains(&inbox_upload));
    assert!(retry_attachments.contains(&answer_upload));
    let (fork_from, prompt, cause, status): (Option<Uuid>, String, Option<String>, String) =
        sqlx::query_as("SELECT fork_from, prompt, retry_cause, status FROM session_runs WHERE id = $1")
            .bind(retry)
            .fetch_one(&pool)
            .await?;
    assert_eq!(fork_from, None);
    assert_eq!(cause.as_deref(), Some(RECOVERY_CAUSE));
    assert_eq!(status, "queued");
    assert!(prompt.contains("Build the blue widget brief."));
    assert!(prompt.contains("Remember the blue widget."));
    let cli: Option<String> = sqlx::query_scalar("SELECT cli_session_id FROM agent_sessions WHERE id = $1")
        .bind(task_session)
        .fetch_one(&pool)
        .await?;
    assert_eq!(cli, None);

    sqlx::query("UPDATE session_runs SET status = 'failed', error = 'Prompt is too long' WHERE id = $1")
        .bind(retry)
        .execute(&pool)
        .await?;
    assert_eq!(store.recover_overflow(retry, diagnosis.overflowed()).await?, None);
    assert_eq!(store.recover_overflow(failed, diagnosis.overflowed()).await?, None);
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(task_id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(runs, 2);

    sqlx::query("UPDATE session_runs SET status = 'completed' WHERE id = $1").bind(retry).execute(&pool).await?;
    sqlx::query("UPDATE agent_sessions SET cli_session_id = $2, context_tokens = 190000 WHERE id = $1")
        .bind(task_session)
        .bind(format!("fresh-cli-{tag}"))
        .execute(&pool)
        .await?;
    let followup: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, error)
         VALUES ($1, $2, $3, 'followup', 'failed', '[follow-up from owner]\nFix the red review comment.', 'Prompt is too long')
         RETURNING id",
    )
    .bind(task_session)
    .bind(agent_id)
    .bind(task_id)
    .fetch_one(&pool)
    .await?;
    let end = RunEnd { kind: "followup", error: Some("Prompt is too long"), output: "", turns: 0, timed_out: false };
    let diagnosis = diagnose(&end);
    let resumed = store.auto_retry(followup, &diagnosis).await?.expect("one fresh resume");
    let (kind, fork_from, prompt, cause): (String, Option<Uuid>, String, Option<String>) =
        sqlx::query_as("SELECT kind, fork_from, prompt, retry_cause FROM session_runs WHERE id = $1")
            .bind(resumed)
            .fetch_one(&pool)
            .await?;
    assert_eq!((kind.as_str(), fork_from, cause.as_deref()), ("task", None, Some(RECOVERY_CAUSE)));
    assert!(prompt.contains("git log"));
    assert!(prompt.contains("Remember the blue widget."));
    assert!(prompt.contains("Build the blue widget brief."));
    assert!(prompt.contains(crate::context::LATEST_FOLLOWUP));
    assert!(prompt.contains("Fix the red review comment."));
    let cli: Option<String> = sqlx::query_scalar("SELECT cli_session_id FROM agent_sessions WHERE id = $1")
        .bind(task_session)
        .fetch_one(&pool)
        .await?;
    assert_eq!(cli, None);
    sqlx::query("UPDATE session_runs SET status = 'failed', error = 'Prompt is too long' WHERE id = $1")
        .bind(resumed)
        .execute(&pool)
        .await?;
    assert_eq!(store.auto_retry(resumed, &diagnosis).await?, None);
    assert_eq!(store.auto_retry(followup, &diagnosis).await?, None);
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(task_id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(runs, 4);

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task_id).execute(&pool).await?;
    sqlx::query("DELETE FROM world_skills WHERE name = $1").bind(format!("fork-{tag}-notes")).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn a_cli_session_that_was_never_saved_starts_over_from_notes() -> anyhow::Result<()> {
    use crate::context::StartOver;
    use crate::run_causes::LOST_SESSION_CAUSE;
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(1).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("lost-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Neon', 'omp', 'openrouter/google/gemini-4-neon', $2) RETURNING id",
    )
    .bind(format!("lost-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    store
        .save_own_notes(agent_id, Some(owner), None, &format!("lost-{tag}-notes"), "notes", "Paint the sky in neon.")
        .await?;
    let lost_id = "01a21d98-c1f1-7311-ba20-3dde5fef60fa";
    let main_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, rules_hash, context_tokens)
         VALUES ($1, 'main', 'omp', 'gemini', $2, 'old-rules', 900) RETURNING id",
    )
    .bind(agent_id)
    .bind(lost_id)
    .fetch_one(&pool)
    .await?;
    let session = |role: &'static str, cli: Option<String>, task: Option<Uuid>| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id, task_id, cli_session_id)
                 VALUES ($1, $2, 'omp', 'gemini', $3, $4, $5) RETURNING id",
            )
            .bind(agent_id)
            .bind(role)
            .bind(main_id)
            .bind(task)
            .bind(cli)
            .fetch_one(&pool)
            .await
        }
    };
    let run = |session: Uuid, kind: &'static str, fork_from: Option<Uuid>, task: Option<Uuid>, status: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt)
                 VALUES ($1, $2, $3, $4, $5, $6, 'Draw the neon gate.') RETURNING id",
            )
            .bind(session)
            .bind(agent_id)
            .bind(task)
            .bind(kind)
            .bind(status)
            .bind(fork_from)
            .fetch_one(&pool)
            .await
        }
    };
    let fail = |run: Uuid, error: String| {
        let pool = pool.clone();
        async move {
            sqlx::query("UPDATE session_runs SET status = 'failed', error = $2, finished_at = NOW() - INTERVAL '30 seconds' WHERE id = $1")
                .bind(run)
                .bind(error)
                .execute(&pool)
                .await
                .map(|_| run)
        }
    };
    let omp_error = format!("Error: Session \"{lost_id}\" not found.\nRun `omp --resume` without an argument to pick from recent sessions, or `omp` to start a new one.: omp exited before it was ready");
    let main_cli = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>("SELECT cli_session_id FROM agent_sessions WHERE id = $1")
                .bind(main_id)
                .fetch_one(&pool)
                .await
        }
    };

    let other = fail(run(main_id, "turn", None, None, "running").await?, omp_error.replace(lost_id, "01a21d98-0000-7000-8000-000000000000")).await?;
    assert_eq!(store.start_over_lost_session(other).await?, StartOver::Kept, "a different lost id never drops this session");
    let hiccup = fail(run(main_id, "turn", None, None, "running").await?, "stream disconnected before completion".to_string()).await?;
    assert_eq!(store.start_over_lost_session(hiccup).await?, StartOver::Kept);
    let unknown = fail(run(main_id, "turn", None, None, "queued").await?, "NotFoundError: Resource not found: /data/storage/session/info/ses_1.json".to_string()).await?;
    assert_eq!(store.start_over_lost_session(unknown).await?, StartOver::Kept, "without the id the run resumed nothing is dropped");
    assert_eq!(main_cli().await?.as_deref(), Some(lost_id));

    let task_id: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, status) VALUES ($1, 'gate', 'todo') RETURNING id")
        .bind(owner)
        .fetch_one(&pool)
        .await?;
    let fork_session = session("task", None, Some(task_id)).await?;
    let queued_fork = run(fork_session, "task", Some(main_id), Some(task_id), "queued").await?;
    let aside_session = session("aside", None, None).await?;
    let queued_aside = run(aside_session, "aside", Some(main_id), None, "queued").await?;
    let waiting_quick = session("quick", None, None).await?;
    let queued_quick = run(waiting_quick, "quick", None, None, "queued").await?;

    let turn = fail(run(main_id, "turn", None, None, "running").await?, omp_error.clone()).await?;
    assert_eq!(store.start_over_lost_session(turn).await?, StartOver::Forgotten);
    let main = store.get_session(main_id).await?.expect("main");
    assert_eq!(main.cli_session_id, None);
    assert_eq!(main.rules_hash, None, "the fresh turn gets rules, teams and skills again");
    assert_eq!(main.context_tokens, 0);
    let memory = main.summary.unwrap_or_default();
    assert!(memory.contains("could not be found on this device") && memory.contains("Paint the sky in neon."), "{memory}");
    for queued in [queued_fork, queued_aside, queued_quick] {
        let (fork_from, prompt): (Option<Uuid>, String) = sqlx::query_as("SELECT fork_from, prompt FROM session_runs WHERE id = $1")
            .bind(queued)
            .fetch_one(&pool)
            .await?;
        assert_eq!(fork_from, None, "work waiting to fork the lost session starts fresh");
        assert!(prompt.contains("Paint the sky in neon.") && prompt.ends_with("Draw the neon gate."), "{prompt}");
    }
    assert_eq!(store.start_over_lost_session(turn).await?, StartOver::Kept, "nothing is forgotten twice");

    sqlx::query("UPDATE agent_tasks SET status = 'in_progress' WHERE id = $1").bind(task_id).execute(&pool).await?;
    let quest_session = session("task", Some(format!("quest-{tag}")), Some(task_id)).await?;
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, created_at)
         VALUES ($1, $2, $3, 'task', 'completed', 'intro [task session] Build the neon gate.', NOW() - INTERVAL '1 hour')",
    )
    .bind(quest_session)
    .bind(agent_id)
    .bind(task_id)
    .execute(&pool)
    .await?;
    let claude_error = format!("Claude Code exited with code 1: No conversation found with session ID: quest-{tag}");
    let followup = fail(run(quest_session, "followup", None, Some(task_id), "running").await?, claude_error.clone()).await?;
    let diagnosis = store.record_run_end(followup, "followup", Some(&claude_error), "", false).await?;
    assert!(diagnosis.lost_session());
    let retry = store.auto_retry(followup, &diagnosis).await?.expect("a lost quest session starts over");
    let (kind, fork_from, prompt, cause): (String, Option<Uuid>, String, Option<String>) =
        sqlx::query_as("SELECT kind, fork_from, prompt, retry_cause FROM session_runs WHERE id = $1")
            .bind(retry)
            .fetch_one(&pool)
            .await?;
    assert_eq!((kind.as_str(), fork_from, cause.as_deref()), ("task", None, Some(LOST_SESSION_CAUSE)));
    assert!(prompt.contains("git status") && prompt.contains("Paint the sky in neon."), "{prompt}");
    assert!(prompt.contains("could not be found on this device"), "{prompt}");
    assert!(prompt.contains("[task session] Build the neon gate.") && prompt.contains("Draw the neon gate."), "{prompt}");
    let (handed, reason): (Option<Uuid>, Option<String>) =
        sqlx::query_as("SELECT retried_as, diagnosis->>'reason' FROM session_runs WHERE id = $1").bind(followup).fetch_one(&pool).await?;
    assert_eq!(handed, Some(retry));
    assert_eq!(reason.as_deref(), Some(crate::cli_errors::LOST_SESSION_RESTARTED), "the failed run says what really happened");
    let retrying: Value = sqlx::query_scalar("SELECT payload FROM world_events WHERE type = 'run.retrying' AND run_id = $1")
        .bind(retry)
        .fetch_one(&pool)
        .await?;
    assert_eq!(retrying["cause"], "cli_error", "{retrying}");
    assert_eq!(retrying["reason"], crate::cli_errors::LOST_SESSION_RESTARTED, "the quest room shows why it started over");
    assert_eq!((retrying["failed_run_id"].as_str(), retrying["quiet"].as_bool()), (Some(followup.to_string().as_str()), Some(true)));
    let (cli, status): (Option<String>, String) = sqlx::query_as("SELECT cli_session_id, status FROM agent_sessions WHERE id = $1")
        .bind(quest_session)
        .fetch_one(&pool)
        .await?;
    assert_eq!((cli, status.as_str()), (None, "active"));
    fail(retry, claude_error.clone()).await?;
    assert_eq!(store.start_over_lost_session(retry).await?, StartOver::Kept, "a fresh start is never started over again");

    sqlx::query("UPDATE agent_sessions SET cli_session_id = $2 WHERE id = $1").bind(quest_session).bind(format!("review-{tag}")).execute(&pool).await?;
    let review = fail(run(quest_session, "review", None, Some(task_id), "running").await?, claude_error.replace("quest-", "review-")).await?;
    let StartOver::Retried(fresh_review) = store.start_over_lost_session(review).await? else {
        panic!("a review whose session is gone continues fresh like any other run");
    };
    let review_kind: String = sqlx::query_scalar("SELECT kind FROM session_runs WHERE id = $1").bind(fresh_review).fetch_one(&pool).await?;
    assert_eq!(review_kind, "review");
    let cancelled: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, status) VALUES ($1, 'gone', 'cancelled') RETURNING id")
        .bind(owner)
        .fetch_one(&pool)
        .await?;
    let closed_session = session("task", Some(format!("closed-{tag}")), Some(cancelled)).await?;
    let closed = fail(
        run(closed_session, "task", None, Some(cancelled), "running").await?,
        format!("Claude Code exited with code 1: No conversation found with session ID: closed-{tag}"),
    )
    .await?;
    assert_eq!(store.start_over_lost_session(closed).await?, StartOver::Kept, "a cancelled quest never restarts");
    assert_eq!(store.get_session(closed_session).await?.expect("closed").cli_session_id, Some(format!("closed-{tag}")));

    sqlx::query("UPDATE agent_sessions SET cli_session_id = $2 WHERE id = $1").bind(main_id).bind(lost_id).execute(&pool).await?;
    let late_fork_session = session("task", None, Some(task_id)).await?;
    let late_fork = run(late_fork_session, "task", Some(main_id), Some(task_id), "running").await?;
    sqlx::query("UPDATE agent_sessions SET cli_session_id = 'moved-on' WHERE id = $1").bind(main_id).execute(&pool).await?;
    fail(late_fork, omp_error.clone()).await?;
    let StartOver::Retried(unforked) = store.start_over_lost_session(late_fork).await? else {
        panic!("a fork whose parent moved on still starts fresh");
    };
    let fork_from: Option<Uuid> = sqlx::query_scalar("SELECT fork_from FROM session_runs WHERE id = $1").bind(unforked).fetch_one(&pool).await?;
    assert_eq!(fork_from, None);
    assert_eq!(main_cli().await?.as_deref(), Some("moved-on"), "the parent that moved on is left alone");

    sqlx::query("UPDATE agent_sessions SET cli_session_id = $2 WHERE id = $1").bind(main_id).bind(lost_id).execute(&pool).await?;
    let quick_session = session("quick", None, None).await?;
    let quick = fail(run(quick_session, "quick", None, None, "running").await?, omp_error.clone()).await?;
    let StartOver::Retried(again) = store.start_over_lost_session(quick).await? else {
        panic!("a quick chat that forks a lost main session starts over");
    };
    let (kind, prompt): (String, String) = sqlx::query_as("SELECT kind, prompt FROM session_runs WHERE id = $1")
        .bind(again)
        .fetch_one(&pool)
        .await?;
    assert_eq!(kind, "quick");
    assert!(prompt.contains("Paint the sky in neon.") && prompt.contains("Draw the neon gate."), "{prompt}");
    assert_eq!(main_cli().await?, None, "the lost main session is dropped too");
    assert!(
        store.quick_runs_without_reply(Some(quick_session), 0).await?.is_empty(),
        "a quick run handed to its retry never gets an I could not answer that bubble"
    );

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = ANY($1)").bind(vec![task_id, cancelled]).execute(&pool).await?;
    sqlx::query("DELETE FROM world_skills WHERE name = $1").bind(format!("lost-{tag}-notes")).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn auto_quests_that_fork_and_fail_turn_one_retry_fresh_once() -> anyhow::Result<()> {
    use crate::context::{ForkChoice, QuestContext};
    use crate::context_budget::RECOVERY_CAUSE;
    use crate::run_causes::{diagnose, RunEnd};
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("auto-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, quest_context)
         VALUES ($1, 'Auto', 'claude', 'sonnet', $2, 'auto') RETURNING id",
    )
    .bind(format!("auto-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let main_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, context_tokens)
         VALUES ($1, 'main', 'claude', 'sonnet', $2, 60000) RETURNING id",
    )
    .bind(agent_id)
    .bind(format!("cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    store
        .save_own_notes(agent_id, Some(owner), None, &format!("auto-{tag}-notes"), "notes", "Remember the green gear.")
        .await?;
    let agent = store.get_agent(agent_id).await?.expect("agent");
    let main = store.get_session(main_id).await?.expect("main");
    let level = QuestContext::resolve(None, &agent.quest_context);
    assert_eq!(level, QuestContext::Auto);
    assert_eq!(store.fork_choice(&agent, &main, level).await?, ForkChoice::Fork, "auto forks under half the window");

    let task_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status) VALUES ($1, 'auto', 'in_progress') RETURNING id",
    )
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let task_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id, task_id, cli_session_id)
         VALUES ($1, 'task', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
    )
    .bind(agent_id)
    .bind(main_id)
    .bind(task_id)
    .bind(format!("auto-cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    let end = RunEnd { kind: "task", error: Some("Prompt is too long"), output: "", turns: 1, timed_out: false };
    let diagnosis = diagnose(&end);
    assert!(diagnosis.overflowed());
    let failed: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, error, cause, diagnosis)
         VALUES ($1, $2, $3, 'task', 'failed', $4, 'Fit the green gear brief.', 'Prompt is too long', 'cli_error', $5)
         RETURNING id",
    )
    .bind(task_session)
    .bind(agent_id)
    .bind(task_id)
    .bind(main_id)
    .bind(serde_json::to_value(&diagnosis)?)
    .fetch_one(&pool)
    .await?;

    let retry = store.recover_overflow(failed, diagnosis.overflowed()).await?.expect("one fresh retry");
    let (fork_from, prompt, cause): (Option<Uuid>, String, Option<String>) =
        sqlx::query_as("SELECT fork_from, prompt, retry_cause FROM session_runs WHERE id = $1")
            .bind(retry)
            .fetch_one(&pool)
            .await?;
    assert_eq!(fork_from, None, "the retry never forks the main session again");
    assert_eq!(cause.as_deref(), Some(RECOVERY_CAUSE));
    assert!(prompt.contains("Fit the green gear brief."));
    assert!(prompt.contains("Remember the green gear."));
    assert_eq!(store.recover_overflow(failed, diagnosis.overflowed()).await?, None);
    sqlx::query("UPDATE session_runs SET status = 'failed', error = 'Prompt is too long' WHERE id = $1")
        .bind(retry)
        .execute(&pool)
        .await?;
    assert_eq!(store.recover_overflow(retry, diagnosis.overflowed()).await?, None, "a fresh retry is never retried again");

    assert!(
        !matches!(store.fork_choice(&agent, &main, level).await?, ForkChoice::Fork),
        "after a failed fork, the next auto quest starts without the main conversation"
    );
    assert!(matches!(store.fork_choice(&agent, &main, QuestContext::Lean).await?, ForkChoice::Lean { .. }));

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task_id).execute(&pool).await?;
    sqlx::query("DELETE FROM world_skills WHERE name = $1").bind(format!("auto-{tag}-notes")).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn forks_count_their_overhead_learn_from_failures_and_survive_resets() -> anyhow::Result<()> {
    use crate::context::ForkChoice;
    use crate::context_budget::RECOVERY_CAUSE;
    use crate::world::COMPACT_PROMPT;
    use serde_json::json;
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
        .bind(format!("overhead-{tag}@example.test"))
        .fetch_one(&pool)
        .await?;
    let agent_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Tara', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(format!("overhead-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let main_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, context_tokens)
         VALUES ($1, 'main', 'claude', 'sonnet', $2, 105000) RETURNING id",
    )
    .bind(agent_id)
    .bind(format!("cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    store
        .save_own_notes(agent_id, Some(owner), None, &format!("overhead-{tag}-notes"), "notes", "Keep the green ledger.")
        .await?;
    let agent = store.get_agent(agent_id).await?.expect("agent");
    let clear_compacts = || async {
        sqlx::query("DELETE FROM agent_inbox WHERE agent_id = $1").bind(agent_id).execute(&pool).await
    };
    let queued_compacts = || async {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'context.compact'")
            .bind(agent_id)
            .fetch_one(&pool)
            .await
    };

    let main = store.get_session(main_id).await?.expect("main");
    match store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await? {
        ForkChoice::Fresh { used, limit, compacting } => {
            assert_eq!((used, limit), (105_000, 140_000));
            assert!(!compacting, "only the fork overhead crosses the line, so the main session is not compacted");
        }
        other => panic!("a fork adds its own overhead, so 105k of main context must start fresh: {other:?}"),
    }
    assert_eq!(queued_compacts().await?, 0);

    sqlx::query("UPDATE agent_sessions SET context_tokens = 150000 WHERE id = $1").bind(main_id).execute(&pool).await?;
    let main = store.get_session(main_id).await?.expect("main");
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fresh { compacting: true, .. }));
    assert_eq!(queued_compacts().await?, 1);
    clear_compacts().await?;
    sqlx::query("UPDATE agent_sessions SET compact_floor = 150000 WHERE id = $1").bind(main_id).execute(&pool).await?;
    let main = store.get_session(main_id).await?.expect("main");
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fresh { compacting: false, .. }));
    assert_eq!(queued_compacts().await?, 0);
    sqlx::query("UPDATE agent_sessions SET compact_floor = NULL WHERE id = $1").bind(main_id).execute(&pool).await?;
    clear_compacts().await?;
    sqlx::query("UPDATE agent_sessions SET context_tokens = 60000 WHERE id = $1").bind(main_id).execute(&pool).await?;
    let main = store.get_session(main_id).await?.expect("main");
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fork));

    let task_id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status) VALUES ($1, 'ledger', 'in_progress') RETURNING id",
    )
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let task_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id, task_id, cli_session_id)
         VALUES ($1, 'task', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
    )
    .bind(agent_id)
    .bind(main_id)
    .bind(task_id)
    .bind(format!("fork-cli-{tag}"))
    .fetch_one(&pool)
    .await?;
    let failed: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, error, started_at, finished_at)
         VALUES ($1, $2, $3, 'task', 'failed', $4, 'Balance the green ledger.', 'Prompt is too long', NOW(), NOW()) RETURNING id",
    )
    .bind(task_session)
    .bind(agent_id)
    .bind(task_id)
    .bind(main_id)
    .fetch_one(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO session_run_events (run_id, kind, body) VALUES ($1, 'text', $2), ($1, 'text', 'Prompt is too long')",
    )
    .bind(failed)
    .bind(format!("Session started: fork-cli-{tag}"))
    .execute(&pool)
    .await?;
    let diagnosis = store.record_run_end(failed, "task", Some("Prompt is too long"), "", false).await?;
    assert_eq!(diagnosis.turns, 1);
    assert!(diagnosis.overflowed());
    let retry = store.auto_retry(failed, &diagnosis).await?.expect("one fresh retry for a runner run");
    let cause: Option<String> = sqlx::query_scalar("SELECT retry_cause FROM session_runs WHERE id = $1")
        .bind(retry)
        .fetch_one(&pool)
        .await?;
    assert_eq!(cause.as_deref(), Some(RECOVERY_CAUSE));
    let retrying: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM world_events WHERE type = 'run.retrying' AND task_id = $1 AND payload->>'fresh' = 'true'",
    )
    .bind(task_id)
    .fetch_one(&pool)
    .await?;
    assert_eq!(retrying, 1);
    assert_eq!(store.auto_retry(failed, &diagnosis).await?, None);
    sqlx::query("UPDATE session_runs SET status = 'failed', error = 'Prompt is too long' WHERE id = $1")
        .bind(retry)
        .execute(&pool)
        .await?;
    let again = store.record_run_end(retry, "task", Some("Prompt is too long"), "", false).await?;
    assert_eq!(store.auto_retry(retry, &again).await?, None);
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_runs WHERE task_id = $1")
        .bind(task_id)
        .fetch_one(&pool)
        .await?;
    assert_eq!(runs, 2);

    let main = store.get_session(main_id).await?.expect("main");
    assert!(store.fork_failed_since_compact(&main).await?);
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fresh { used: 60_000, .. }));
    clear_compacts().await?;
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, error, created_at)
         VALUES ($1, $2, 'turn', 'failed', $3, 'Prompt is too long', NOW() + INTERVAL '500 milliseconds')",
    )
    .bind(main_id)
    .bind(agent_id)
    .bind(COMPACT_PROMPT)
    .execute(&pool)
    .await?;
    assert!(store.fork_failed_since_compact(&main).await?, "a failed /compact keeps the failed fork in mind");
    clear_compacts().await?;
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, created_at)
         VALUES ($1, $2, 'turn', 'completed', $3, NOW() + INTERVAL '1 second')",
    )
    .bind(main_id)
    .bind(agent_id)
    .bind(COMPACT_PROMPT)
    .execute(&pool)
    .await?;
    assert!(!store.fork_failed_since_compact(&main).await?);
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fork));
    sqlx::query(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, cause, diagnosis, created_at)
         VALUES ($1, $2, $3, 'task', 'failed', $4, 'Grow the green ledger.', 'cli_error',
                 '{\"failure\": \"context_too_long\", \"turns\": 5}'::jsonb, NOW() + INTERVAL '2 seconds')",
    )
    .bind(task_session)
    .bind(agent_id)
    .bind(task_id)
    .bind(main_id)
    .execute(&pool)
    .await?;
    assert!(!store.fork_failed_since_compact(&main).await?, "a quest that outgrew the window later says nothing about the fork");
    assert!(matches!(store.fork_choice(&agent, &main, crate::context::QuestContext::Full).await?, ForkChoice::Fork));

    let queued_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id, task_id, usage_baseline)
         VALUES ($1, 'task', 'claude', 'sonnet', $2, $3, '{\"cost_usd\": 4}'::jsonb) RETURNING id",
    )
    .bind(agent_id)
    .bind(main_id)
    .bind(task_id)
    .fetch_one(&pool)
    .await?;
    let queued: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, not_before)
         VALUES ($1, $2, $3, 'task', 'queued', $4, 'Audit the green ledger.', NOW() + INTERVAL '1 day') RETURNING id",
    )
    .bind(queued_session)
    .bind(agent_id)
    .bind(task_id)
    .bind(main_id)
    .fetch_one(&pool)
    .await?;
    let codex_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id, task_id)
         VALUES ($1, 'task', 'codex', 'gpt-5.5', $2, $3) RETURNING id",
    )
    .bind(agent_id)
    .bind(main_id)
    .bind(task_id)
    .fetch_one(&pool)
    .await?;
    let codex_run: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, not_before)
         VALUES ($1, $2, $3, 'task', 'queued', $4, 'Port the green ledger.', NOW() + INTERVAL '1 day') RETURNING id",
    )
    .bind(codex_session)
    .bind(agent_id)
    .bind(task_id)
    .bind(main_id)
    .fetch_one(&pool)
    .await?;
    let aside_session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, parent_session_id)
         VALUES ($1, 'aside', 'claude', 'sonnet', $2) RETURNING id",
    )
    .bind(agent_id)
    .bind(main_id)
    .fetch_one(&pool)
    .await?;
    let aside_run: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, fork_from, prompt, not_before)
         VALUES ($1, $2, 'aside', 'queued', $3, 'Which ledger is green?', NOW() + INTERVAL '1 day') RETURNING id",
    )
    .bind(aside_session)
    .bind(agent_id)
    .bind(main_id)
    .fetch_one(&pool)
    .await?;
    let fresh = store.restart_main_session(agent_id, "claude", "sonnet", "Keep the green ledger.").await?;
    assert_ne!(fresh.id, main_id);
    let (fork_from, prompt): (Option<Uuid>, String) =
        sqlx::query_as("SELECT fork_from, prompt FROM session_runs WHERE id = $1").bind(queued).fetch_one(&pool).await?;
    assert_eq!(fork_from, None);
    assert!(prompt.starts_with("[fresh session] You are Tara."));
    assert!(prompt.contains("Keep the green ledger."));
    assert!(prompt.ends_with("Audit the green ledger."));
    assert!(prompt.contains("fresh claude session"));
    let (fork_from, prompt): (Option<Uuid>, String) =
        sqlx::query_as("SELECT fork_from, prompt FROM session_runs WHERE id = $1").bind(codex_run).fetch_one(&pool).await?;
    assert_eq!(fork_from, None);
    assert!(prompt.contains("fresh codex session"), "the intro names the quest's own CLI");
    assert!(prompt.ends_with("Port the green ledger."));
    let (fork_from, prompt): (Option<Uuid>, String) =
        sqlx::query_as("SELECT fork_from, prompt FROM session_runs WHERE id = $1").bind(aside_run).fetch_one(&pool).await?;
    assert_eq!(fork_from, Some(main_id), "asides keep forking the old main conversation");
    assert_eq!(prompt, "Which ledger is green?");
    let baseline: Value = sqlx::query_scalar("SELECT usage_baseline FROM agent_sessions WHERE id = $1")
        .bind(queued_session)
        .fetch_one(&pool)
        .await?;
    assert_eq!(baseline, json!({}));

    sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent_id).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task_id).execute(&pool).await?;
    sqlx::query("DELETE FROM world_skills WHERE name = $1").bind(format!("overhead-{tag}-notes")).execute(&pool).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
    Ok(())
}
