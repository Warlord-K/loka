#[allow(unused_imports)]
use super::*;

#[tokio::test]
async fn limit_errors_defer_turns_without_burning_attempts() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Lim', 'claude', 'sonnet') RETURNING id")
        .bind(format!("lim-{tag}"))
        .fetch_one(&pool)
        .await?;
    let mut ids = Vec::new();
    for _ in 0..2 {
        ids.push(
            sqlx::query_scalar::<_, i64>("INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'message', '{}') RETURNING id")
                .bind(agent)
                .fetch_one(&pool)
                .await?,
        );
    }
    let processing = "UPDATE agent_inbox SET status = 'processing', attempts = 3 WHERE id = ANY($1)";
    sqlx::query(processing).bind(&ids).execute(&pool).await?;
    let reset = Utc::now() + chrono::Duration::minutes(90);
    store
        .requeue_inbox(&ids[..1], &format!("Claude Code returned error: Claude AI usage limit reached|{}", reset.timestamp()))
        .await?;
    store.requeue_inbox(&ids[1..], "Claude Code exited with code 1: boom").await?;
    let rows: Vec<(i64, String, i32, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT id, status, attempts, retry_at FROM agent_inbox WHERE id = ANY($1) ORDER BY id")
            .bind(&ids)
            .fetch_all(&pool)
            .await?;
    assert_eq!(rows[0].1, "pending", "a usage limit never fails the message");
    assert_eq!(rows[0].2, 2, "the limited attempt is given back");
    let wait = rows[0].3.expect("retry_at") - reset;
    assert!(wait.num_seconds() >= 0 && wait.num_seconds() < 60, "waits for the reset, got {wait}");
    assert_eq!(rows[1].1, "failed", "ordinary errors still give up after three attempts");
    sqlx::query("UPDATE agent_inbox SET status = 'processing', attempts = 1, retry_at = NULL WHERE id = $1").bind(ids[1]).execute(&pool).await?;
    store.requeue_inbox(&ids[1..], "Claude Code exited with code 1: boom").await?;
    let backoff: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT retry_at FROM agent_inbox WHERE id = $1").bind(ids[1]).fetch_one(&pool).await?;
    assert!(backoff.expect("default backoff") < Utc::now() + chrono::Duration::seconds(90), "the default 60 s backoff still applies");
    let continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload, status, attempts)
         VALUES ($1, 'task.assigned', $2, 'processing', 3) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "clarification_continuation": Uuid::new_v4() }))
    .fetch_one(&pool)
    .await?;
    store.requeue_clarification_starts(&[continuation]).await?;
    let exhausted: (String, i32) = sqlx::query_as("SELECT status, attempts FROM agent_inbox WHERE id = $1")
        .bind(continuation)
        .fetch_one(&pool)
        .await?;
    assert_eq!(exhausted, ("failed".into(), 3));
    Ok(())
}

#[tokio::test]
async fn daily_budget_warns_pauses_and_releases() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, daily_budget_usd) VALUES ($1, 'Bud', 'claude', 'sonnet', 1.0) RETURNING id",
    )
    .bind(format!("bud-{tag}"))
    .fetch_one(&pool)
    .await?;
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, status) VALUES ($1, 'main', 'claude', 'sonnet', 'active') RETURNING id",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let finish = |cost: f64| {
        let pool = pool.clone();
        async move {
            let run: Uuid = sqlx::query_scalar(
                "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt) VALUES ($1, $2, 'turn', 'running', 'hi') RETURNING id",
            )
            .bind(session)
            .bind(agent)
            .fetch_one(&pool)
            .await?;
            sqlx::query("UPDATE session_runs SET status = 'completed', cost_usd = $2, finished_at = NOW() WHERE id = $1")
                .bind(run)
                .bind(cost)
                .execute(&pool)
                .await?;
            anyhow::Ok(())
        }
    };
    let budget_events = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>("SELECT payload FROM world_events WHERE agent_id = $1 AND type = 'agent.budget' ORDER BY seq")
                .bind(agent)
                .fetch_all(&pool)
                .await
        }
    };
    finish(0.5).await?;
    assert!(budget_events().await?.is_empty());
    finish(0.35).await?;
    finish(0.05).await?;
    let events = budget_events().await?;
    assert_eq!(events.len(), 1, "one warning per day");
    assert_eq!(events[0]["paused"], false);
    assert!(store.get_agent(agent).await?.unwrap().paused_reason.is_none());
    finish(0.2).await?;
    let events = budget_events().await?;
    assert_eq!(events.len(), 2);
    assert_eq!(events[1]["paused"], true);
    let paused = store.get_agent(agent).await?.unwrap().paused_reason.unwrap();
    assert!(paused.starts_with("Daily budget of $1.00 reached ($1.10"), "{paused}");
    assert!(!paused.contains('\u{2014}'));
    assert!(store.release_budget_pauses(Some(agent)).await?.is_empty(), "still over budget today");
    let raise = AgentUpdate { daily_budget_usd: Some(serde_json::json!(5)), ..Default::default() };
    assert_eq!(store.update_agent(agent, &raise).await?.unwrap().daily_budget_usd, Some(5.0));
    assert_eq!(store.release_budget_pauses(Some(agent)).await?, vec![agent], "raising the budget resumes the agent");
    assert!(store.get_agent(agent).await?.unwrap().paused_reason.is_none());
    sqlx::query("UPDATE agent_profiles SET paused_reason = 'Daily budget of $1.00 reached', budget_paused_on = CURRENT_DATE - 1, daily_budget_usd = 1 WHERE id = $1")
        .bind(agent)
        .execute(&pool)
        .await?;
    assert_eq!(store.release_budget_pauses(None).await?, vec![agent], "a new day resumes the agent");
    let clear = AgentUpdate { daily_budget_usd: Some(Value::Null), ..Default::default() };
    assert_eq!(store.update_agent(agent, &clear).await?.unwrap().daily_budget_usd, None);
    sqlx::query("UPDATE agent_profiles SET paused_reason = 'Paused by Ana' WHERE id = $1").bind(agent).execute(&pool).await?;
    assert!(store.release_budget_pauses(None).await?.is_empty(), "manual pauses are left alone");
    Ok(())
}

#[tokio::test]
async fn usage_is_never_counted_twice() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Twice') RETURNING id")
        .bind(format!("twice-{tag}"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, org_id) VALUES ($1, 'Twice', 'codex', 'gpt-5.5', $2) RETURNING id")
        .bind(format!("twice-{tag}"))
        .bind(org)
        .fetch_one(&pool)
        .await?;
    let session = |role: &'static str, backend: &'static str, cli: Option<&'static str>, baseline: Value| {
        let pool = pool.clone();
        async move {
            anyhow::Ok(
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO agent_sessions (agent_id, role, backend, model, status, cli_session_id, usage_baseline)
                     VALUES ($1, $2, $3, 'gpt-5.5', 'active', $4, $5) RETURNING id",
                )
                .bind(agent)
                .bind(role)
                .bind(backend)
                .bind(cli)
                .bind(baseline)
                .fetch_one(&pool)
                .await?,
            )
        }
    };
    let baseline_of = |id: Uuid| {
        let pool = pool.clone();
        async move { anyhow::Ok(sqlx::query_scalar::<_, Value>("SELECT usage_baseline FROM agent_sessions WHERE id = $1").bind(id).fetch_one(&pool).await?) }
    };

    let main = session("main", "codex", Some("main-thread"), serde_json::json!({ "input_tokens": 1000, "cached_input_tokens": 0, "output_tokens": 10 })).await?;
    let task = session("task", "codex", None, serde_json::json!({ "input_tokens": 400, "output_tokens": 4 })).await?;
    let other_cli = session("task", "claude", None, serde_json::json!({})).await?;
    let started = session("task", "codex", Some("own-thread"), serde_json::json!({ "input_tokens": 7 })).await?;
    assert_eq!(store.take_fork_baseline(task, main).await?, Some(baseline_of(main).await?), "a fork starts from the parent as it is when the fork runs");
    assert_eq!(store.take_fork_baseline(other_cli, main).await?, None, "another CLI starts its own count");
    assert_eq!(store.take_fork_baseline(started, main).await?, None, "a session that already runs keeps its own count");
    assert_eq!(baseline_of(started).await?, serde_json::json!({ "input_tokens": 7 }));

    let failed = |session: Uuid| {
        let pool = pool.clone();
        async move {
            anyhow::Ok(
                sqlx::query_scalar::<_, Uuid>("INSERT INTO session_runs (session_id, agent_id, kind, status, prompt) VALUES ($1, $2, 'followup', 'running', 'go') RETURNING id")
                    .bind(session)
                    .bind(agent)
                    .fetch_one(&pool)
                    .await?,
            )
        }
    };
    let thread = session("task", "codex", Some("thread"), serde_json::json!({ "input_tokens": 100, "cached_input_tokens": 50, "output_tokens": 5, "cost_usd": 0.0 })).await?;
    let run = failed(thread).await?;
    store.record_live_usage(run, 0.2, 40, 10, 3, None, false).await?;
    let stop = |cost: f64, input: i64, output: i64| super::RunOutcome { status: "failed", output: None, error: Some("stopped"), cost_usd: cost, input_tokens: input, cached_input_tokens: 0, output_tokens: output, cache_write_input_tokens: None, cache_usage_measured: false };
    assert!(store.finish_run(run, stop(0.0, 0, 0)).await?);
    assert_eq!(
        baseline_of(thread).await?,
        serde_json::json!({ "input_tokens": 140, "cached_input_tokens": 60, "cache_usage_measured": false, "output_tokens": 8, "cost_usd": 0.0 }),
        "the next run of the thread does not count what the stopped run already recorded"
    );
    assert!(!store.finish_run(run, stop(0.0, 55, 3)).await?);
    assert_eq!(baseline_of(thread).await?["input_tokens"], 155, "a late larger figure adds only the difference");

    let claude = session("task", "claude", Some("claude-session"), serde_json::json!({ "cost_usd": 3.0 })).await?;
    let run = failed(claude).await?;
    store.record_live_usage(run, 0.4, 900, 0, 30, None, false).await?;
    assert!(store.finish_run(run, stop(0.0, 0, 0)).await?);
    assert_eq!(baseline_of(claude).await?, serde_json::json!({ "cost_usd": 3.0 }), "Claude keeps a killed run out of its own total, so nothing is folded in");
    Ok(())
}

#[test]
fn a_reconnect_replays_a_small_gap_and_resyncs_a_stale_one() {
    let gap = |head, missed| ReplayGap { head, missed };
    assert_eq!(gap(100, 3).resume_from(97), Resume::Replay(97));
    assert_eq!(gap(100, 0).resume_from(100), Resume::Replay(100));
    assert_eq!(gap(100, REPLAY_MAX_EVENTS).resume_from(1), Resume::Replay(1));
    assert_eq!(gap(100_000, REPLAY_MAX_EVENTS + 1).resume_from(1), Resume::Resync(100_000));
    assert_eq!(gap(100, 0).resume_from(500), Resume::Resync(100), "an id from the future means the log was reset");
    assert_eq!(gap(100, 0).resume_from(-1), Resume::Resync(100));
}

#[tokio::test]
async fn replay_gap_counts_only_the_orgs_own_missed_events() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let mut orgs = Vec::new();
    for name in ["a", "b"] {
        orgs.push(
            sqlx::query_scalar::<_, Uuid>("INSERT INTO orgs (slug, name) VALUES ($1, 'Replay') RETURNING id")
                .bind(format!("replay-{name}-{}", &tag[..16]))
                .fetch_one(&pool)
                .await?,
        );
    }
    let mut seqs = Vec::new();
    for (i, org) in [orgs[0], orgs[1], orgs[0], orgs[0]].into_iter().enumerate() {
        seqs.push(
            sqlx::query_scalar::<_, i64>("INSERT INTO world_events (type, payload, org_id) VALUES ('test.replay', $1, $2) RETURNING seq")
                .bind(serde_json::json!({ "i": i }))
                .bind(org)
                .fetch_one(&pool)
                .await?,
        );
    }
    let gap = store.replay_gap(orgs[0], seqs[0], 10).await?;
    assert_eq!(gap.missed, 2);
    assert_eq!(gap.head, seqs[3]);
    assert_eq!(store.replay_gap(orgs[1], 0, 10).await?.head, seqs[1], "the head never reaches past the org's own events");
    assert_eq!(gap.resume_from(seqs[0]), Resume::Replay(seqs[0]));
    let events = store.events_since_in(orgs[0], seqs[0], 10).await?;
    assert_eq!(events.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![seqs[2], seqs[3]], "replay never includes another org's events");
    assert_eq!(store.replay_gap(orgs[0], seqs[0], 1).await?.missed, 2, "the count stops one past the cap");
    assert_eq!(store.replay_gap(orgs[0], seqs[0], 1).await?.resume_from(seqs[0]), Resume::Replay(seqs[0]));
    assert_eq!(store.replay_gap(orgs[0], gap.head + 1000, 10).await?.resume_from(gap.head + 1000), Resume::Resync(gap.head));
    sqlx::query("DELETE FROM world_events WHERE seq = ANY($1)").bind(&seqs).execute(&pool).await?;
    sqlx::query("DELETE FROM orgs WHERE id = ANY($1)").bind(&orgs).execute(&pool).await?;
    Ok(())
}

#[tokio::test]
async fn budgets_count_live_spend_and_stop_running_work() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Meter') RETURNING id")
        .bind(format!("meter-{tag}"))
        .fetch_one(&pool)
        .await?;
    let new_agent = |name: &'static str, cli: &'static str| {
        let (pool, tag) = (pool.clone(), tag.clone());
        async move {
            let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, org_id) VALUES ($1, $2, $3, 'composer-2.5', $4) RETURNING id")
                .bind(format!("{}-{tag}", name.to_lowercase()))
                .bind(name)
                .bind(cli)
                .bind(org)
                .fetch_one(&pool)
                .await?;
            let session: Uuid = sqlx::query_scalar(
                "INSERT INTO agent_sessions (agent_id, role, backend, model, status) VALUES ($1, 'task', $2, 'composer-2.5', 'active') RETURNING id",
            )
            .bind(agent)
            .bind(cli)
            .fetch_one(&pool)
            .await?;
            anyhow::Ok((agent, session))
        }
    };
    let running = |agent: Uuid, session: Uuid| {
        let pool = pool.clone();
        async move {
            anyhow::Ok(
                sqlx::query_scalar::<_, Uuid>(
                    "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt) VALUES ($1, $2, 'task', 'running', 'go') RETURNING id",
                )
                .bind(session)
                .bind(agent)
                .fetch_one(&pool)
                .await?,
            )
        }
    };

    let (cursor, cursor_session) = new_agent("Cur", "cursor").await?;
    assert!(!store.metered(cursor).await?, "no budget means no metering");
    let tokens = AgentUpdate { daily_token_budget: Some(serde_json::json!(1000)), ..Default::default() };
    assert_eq!(store.update_agent(cursor, &tokens).await?.unwrap().daily_token_budget, Some(1000));
    assert!(store.metered(cursor).await?);
    let first = running(cursor, cursor_session).await?;
    let other = running(cursor, cursor_session).await?;
    assert!(store.record_live_usage(first, 0.0, 300, 50_000, 200, Some(30), true).await?.is_empty(), "cached reads do not count");
    assert!(store.get_agent(cursor).await?.unwrap().paused_reason.is_none());
    let stopped = store.record_live_usage(first, 0.0, 600, 50_000, 500, Some(60), true).await?;
    let paused = store.get_agent(cursor).await?.unwrap().paused_reason.unwrap();
    assert!(paused.starts_with("Daily budget of 1K tokens reached (1.1K tokens used today)"), "{paused}");
    let mut runs = stopped.runs.clone();
    runs.sort();
    let mut expected = vec![first, other];
    expected.sort();
    assert_eq!(runs, expected, "running work of the paused agent is stopped");
    assert_eq!(store.stop_requested(other).await?.as_deref(), Some(crate::withdraw::STOPPED_BY));
    assert!(store.spend_blocker(cursor).await?.is_some());
    assert!(store.record_live_usage(first, 0.0, 500, 50_000, 500, Some(100), true).await?.is_empty());
    assert!(store.record_live_usage(first, 0.0, 600, 50_000, 500, Some(60), true).await?.is_empty(), "no change, nothing to do");

    let finished = store
        .finish_run(first, super::RunOutcome { status: "failed", output: None, error: Some("stopped"), cost_usd: 0.0, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, cache_write_input_tokens: None, cache_usage_measured: false })
        .await?;
    assert!(finished);
    let kept: (i64, i64, Option<i64>, bool) = sqlx::query_as("SELECT input_tokens, output_tokens, cache_write_input_tokens, cache_usage_measured FROM session_runs WHERE id = $1").bind(first).fetch_one(&pool).await?;
    assert_eq!(kept, (600, 500, Some(60), true), "a failed run keeps the spend and cache measurement it streamed");

    assert!(store.release_budget_pauses(Some(cursor)).await?.is_empty(), "still over the token budget");
    let raise = AgentUpdate { daily_token_budget: Some(serde_json::json!(5000)), ..Default::default() };
    store.update_agent(cursor, &raise).await?;
    assert_eq!(store.release_budget_pauses(Some(cursor)).await?, vec![cursor]);

    let (codex, codex_session) = new_agent("Cod", "codex").await?;
    let money = AgentUpdate { daily_budget_usd: Some(serde_json::json!(1)), ..Default::default() };
    store.update_agent(codex, &money).await?;
    let run = running(codex, codex_session).await?;
    let fingerprint = "a".repeat(64);
    store.record_stable_head(run, &fingerprint).await?;
    assert!(store.record_stable_head(run, &"A".repeat(64)).await.is_err());
    assert!(store.record_live_usage(run, 0.6, 10, 0, 10, Some(2), true).await?.is_empty());
    store
        .finish_run(run, super::RunOutcome { status: "completed", output: Some("ok"), error: None, cost_usd: 0.5, input_tokens: 12, cached_input_tokens: 0, output_tokens: 11, cache_write_input_tokens: None, cache_usage_measured: false })
        .await?;
    let exact: (f64, Option<i64>, Option<String>, bool) = sqlx::query_as("SELECT cost_usd::float8, cache_write_input_tokens, stable_head_fingerprint, cache_usage_measured FROM session_runs WHERE id = $1").bind(run).fetch_one(&pool).await?;
    assert!((exact.0 - 0.5).abs() < 1e-9, "a completed run records what the CLI reported, got {}", exact.0);
    assert_eq!(exact.1, None, "a final sample with more input and no write count clears the stale breakdown");
    assert_eq!(exact.2.as_deref(), Some(fingerprint.as_str()));
    assert!(!exact.3);
    let run = running(codex, codex_session).await?;
    store.record_live_usage(run, 0.7, 10, 0, 10, None, false).await?;
    let paused = store.get_agent(codex).await?.unwrap().paused_reason.unwrap();
    assert!(paused.starts_with("Daily budget of $1.00 reached ($1.20"), "{paused}");
    assert_eq!(store.stop_requested(run).await?.as_deref(), Some(crate::withdraw::STOPPED_BY));

    Ok(())
}

#[tokio::test]
async fn rejected_model_key_pauses_once_and_resumes_on_key_update() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("key-{tag}@example.com"))
        .fetch_one(&pool)
        .await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Kim', 'omp', 'openrouter/kimi', $2) RETURNING id",
    )
    .bind(format!("key-{tag}"))
    .bind(owner)
    .fetch_one(&pool)
    .await?;
    let agent = store.get_agent(id).await?.unwrap();
    let cards = || {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>("SELECT payload FROM world_events WHERE agent_id = $1 AND type = 'attention.requested'")
                .bind(id)
                .fetch_all(&pool)
                .await
        }
    };
    assert!(!store.pause_for_rejected_key(&agent, "API Error: 503 Service Unavailable").await?);
    assert!(store.get_agent(id).await?.unwrap().paused_reason.is_none(), "transient errors keep retrying");
    let rejected = "omp model call failed: 401 status code (no body)";
    assert!(store.pause_for_rejected_key(&agent, rejected).await?);
    assert!(!store.pause_for_rejected_key(&agent, rejected).await?);
    assert!(!store.pause_for_rejected_key(&agent, rejected).await?);
    let cards = cards().await?;
    assert_eq!(cards.len(), 1, "one card while paused");
    assert_eq!(cards[0]["key"], "OPENROUTER_API_KEY");
    assert_eq!(cards[0]["reason"], super::KEY_REJECTED_REASON);
    let reason = store.get_agent(id).await?.unwrap().paused_reason.unwrap();
    assert_eq!(reason, "Model key rejected: OPENROUTER_API_KEY");
    assert!(store.release_key_pauses(owner, None, Some("FAL_KEY")).await?.is_empty(), "other keys leave it paused");
    assert_eq!(store.release_key_pauses(owner, None, Some("OPENROUTER_API_KEY")).await?, vec![id]);
    assert!(store.get_agent(id).await?.unwrap().paused_reason.is_none());
    sqlx::query("UPDATE agent_profiles SET paused_reason = 'Paused by Ana' WHERE id = $1").bind(id).execute(&pool).await?;
    assert!(!store.pause_for_rejected_key(&agent, rejected).await?, "a manual pause is kept");
    assert!(store.release_key_pauses(owner, Some(id), None).await?.is_empty(), "key updates leave manual pauses alone");
    Ok(())
}

#[tokio::test]
async fn every_retry_path_keeps_what_the_run_was_asked() -> anyhow::Result<()> {
    use crate::run_causes::{diagnose, RunEnd};
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let options = url.parse::<PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Tara', 'write') RETURNING id")
        .bind(format!("tara-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Mender', 'claude', 'sonnet', $2) RETURNING id")
        .bind(format!("mender-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
    let main: Uuid = sqlx::query_scalar("INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id) VALUES ($1, 'main', 'claude', 'sonnet', $2) RETURNING id")
        .bind(agent)
        .bind(format!("main-{tag}"))
        .fetch_one(&pool)
        .await?;
    let quest = |status: &'static str| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO agent_tasks (user_id, title, description, status, assigned_agent_id) VALUES ($1, 'Fix the drawer', 'Close it on Esc', $2, $3) RETURNING id",
        )
        .bind(user)
        .bind(status)
        .bind(agent)
        .fetch_one(&pool)
    };
    let session = |role: &'static str, task: Option<Uuid>, cli: Option<String>, status: &'static str| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id, working_dir, parent_session_id)
             VALUES ($1, $2, 'claude', 'sonnet', $3, $4, $5, '/quests/drawer', $6) RETURNING id",
        )
        .bind(agent)
        .bind(role)
        .bind(cli)
        .bind(status)
        .bind(task)
        .bind(main)
        .fetch_one(&pool)
    };
    let run = |session: Uuid, task: Option<Uuid>, kind: &'static str, status: &'static str, fork: Option<Uuid>, request: Value| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt, request, started_at, finished_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'the full runtime prompt', $7, NOW() - INTERVAL '3 seconds', NOW()) RETURNING id",
        )
        .bind(session)
        .bind(agent)
        .bind(task)
        .bind(kind)
        .bind(status)
        .bind(fork)
        .bind(request)
        .fetch_one(&pool)
    };
    let asked = |id: Uuid| {
        let pool = pool.clone();
        async move { sqlx::query_scalar::<_, Option<Value>>("SELECT request FROM session_runs WHERE id = $1").bind(id).fetch_one(&pool).await }
    };
    let task_ask = json!({ "text": "Close it on Esc", "brief": "Start with the key handler" });
    let followup_ask = json!({ "from": "Tara", "text": "Add a test for Esc" });
    let with_retry = |ask: &Value, n: u32| {
        let mut ask = ask.clone();
        ask["retry"] = json!(n);
        Some(ask)
    };

    let task = quest("failed").await?;
    let failed_session = session("task", Some(task), None, "failed").await?;
    let failed = run(failed_session, Some(task), "task", "failed", None, task_ask.clone()).await?;
    let retried = store.retry_run(failed, user).await.map_err(|e| anyhow::anyhow!("{e:?}"))?.run.expect("a retried run");
    assert_eq!(retried.request, with_retry(&task_ask, 1), "Retry keeps the description and brief");
    sqlx::query("UPDATE session_runs SET status = 'failed', finished_at = NOW() WHERE id = $1").bind(retried.id).execute(&pool).await?;
    sqlx::query("UPDATE agent_sessions SET status = 'failed' WHERE id = $1").bind(failed_session).execute(&pool).await?;
    sqlx::query("UPDATE agent_tasks SET status = 'failed' WHERE id = $1").bind(task).execute(&pool).await?;
    let twice = store.retry_run(retried.id, user).await.map_err(|e| anyhow::anyhow!("{e:?}"))?.run.expect("a second retry");
    assert_eq!(twice.request, with_retry(&task_ask, 2), "retries count up");

    let task = quest("in_progress").await?;
    let fresh_session = session("task", Some(task), None, "active").await?;
    let never = run(fresh_session, Some(task), "task", "completed", None, task_ask.clone()).await?;
    let diagnosis = store.record_run_end(never, "task", None, "", false).await?;
    let again = store.auto_retry(never, &diagnosis).await?.expect("a run that never started is retried");
    assert_eq!(asked(again).await?, with_retry(&task_ask, 1), "auto retry keeps the description and brief");

    let task = quest("in_progress").await?;
    let live = session("task", Some(task), Some(format!("cli-{tag}")), "active").await?;
    let cut = run(live, Some(task), "followup", "failed", None, followup_ask.clone()).await?;
    store.insert_run_event(cut, "tool", Some("Bash"), "cargo test").await?;
    store.insert_run_event(cut, "text", None, "running the tests").await?;
    let network = store.record_run_end(cut, "followup", Some("stream disconnected before completion"), "", false).await?;
    let resumed = store.auto_retry(cut, &network).await?.expect("a cut follow-up is resumed");
    let (kind, prompt): (String, String) = sqlx::query_as("SELECT kind, prompt FROM session_runs WHERE id = $1").bind(resumed).fetch_one(&pool).await?;
    assert_eq!(kind, "followup");
    assert_ne!(prompt, "the full runtime prompt", "the resume sends its own prompt");
    assert_eq!(asked(resumed).await?, with_retry(&followup_ask, 1), "the history card still shows what was asked");

    let task = quest("in_progress").await?;
    let forked = session("task", Some(task), Some(format!("fork-{tag}")), "active").await?;
    let too_long = diagnose(&RunEnd { kind: "task", error: Some("Prompt is too long"), output: "", turns: 1, timed_out: false });
    let overflow = run(forked, Some(task), "task", "failed", Some(main), task_ask.clone()).await?;
    sqlx::query("UPDATE session_runs SET cause = 'cli_error', diagnosis = $2 WHERE id = $1")
        .bind(overflow)
        .bind(serde_json::to_value(&too_long)?)
        .execute(&pool)
        .await?;
    let fresh = store.recover_overflow(overflow, too_long.overflowed()).await?.expect("a fork that was too long starts fresh");
    assert_eq!(asked(fresh).await?, with_retry(&task_ask, 1), "a fresh start keeps the description and brief");

    let aside_ask = json!({ "from": "Mei Chen", "text": "How far along?" });
    let aside = session("aside", None, None, "active").await?;
    let paused = run(aside, None, "aside", "failed", Some(main), aside_ask.clone()).await?;
    assert!(store.resume_after_update(paused).await?);
    let picked: Value = sqlx::query_scalar("SELECT request FROM session_runs WHERE session_id = $1 AND id <> $2 ORDER BY created_at DESC LIMIT 1")
        .bind(aside)
        .bind(paused)
        .fetch_one(&pool)
        .await?;
    assert_eq!(picked, aside_ask, "picking up after an update is not a retry and keeps the request as it was");
    Ok(())
}

#[tokio::test]
async fn run_causes_retry_once_and_only_nudge_real_work() -> anyhow::Result<()> {
    use crate::run_causes::Cause;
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
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Patch', 'claude', 'sonnet') RETURNING id")
        .bind(format!("patch-{tag}"))
        .fetch_one(&pool)
        .await?;
    let quest = |title: &'static str| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, $2, 'in_progress', $3) RETURNING id",
        )
        .bind(user)
        .bind(title)
        .bind(agent)
        .fetch_one(&pool)
    };
    let session_for = |task: Uuid, cli: Option<&'static str>| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
             VALUES ($1, 'task', 'claude', 'sonnet', $2, 'active', $3) RETURNING id",
        )
        .bind(agent)
        .bind(cli)
        .bind(task)
        .fetch_one(&pool)
    };
    let finished_run = |session: Uuid, task: Uuid, kind: &'static str, status: &'static str| {
        sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, started_at, finished_at)
             VALUES ($1, $2, $3, $4, $5, 'do the loka check', NOW() - INTERVAL '3 seconds', NOW()) RETURNING id",
        )
        .bind(session)
        .bind(agent)
        .bind(task)
        .bind(kind)
        .bind(status)
        .fetch_one(&pool)
    };

    let task = quest("loka check").await?;
    let session = session_for(task, None).await?;
    let first = finished_run(session, task, "task", "completed").await?;
    let inbox_upload = Uuid::new_v4();
    let answer_upload = Uuid::new_v4();
    let continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, status, payload) VALUES ($1, 'task.assigned', 'done', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "clarification_continuation": Uuid::new_v4(), "attachments": [{ "id": inbox_upload }] }))
    .fetch_one(&pool)
    .await?;
    sqlx::query("INSERT INTO runner_run_inbox (run_id, inbox_id) VALUES ($1, $2)")
        .bind(first)
        .bind(continuation)
        .execute(&pool)
        .await?;
    let card: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, body, meta) VALUES ($1, 'agent', 'Which?', $2) RETURNING id",
    )
    .bind(agent)
    .bind(json!({ "clarification": { "task_id": task, "session_id": session } }))
    .fetch_one(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO agent_messages (agent_id, author_kind, body, run_id, meta) VALUES ($1, 'user', 'This', $2, $3)",
    )
    .bind(agent)
    .bind(first)
    .bind(json!({ "answers": card, "attachments": [{ "id": answer_upload }] }))
    .execute(&pool)
    .await?;
    let diagnosis = store.record_run_end(first, "task", None, "", false).await?;
    assert_eq!(diagnosis.cause, Cause::NeverStarted);
    assert!(!diagnosis.auto_retried);
    assert!(diagnosis.duration_secs >= 2);
    let stored: Option<String> = sqlx::query_scalar("SELECT cause FROM session_runs WHERE id = $1").bind(first).fetch_one(&pool).await?;
    assert_eq!(stored.as_deref(), Some("never_started"));
    assert_eq!(store.nudge_missing(first, session, Required::Report).await?, Nudge::Exhausted, "a session that never started has nothing to nudge");

    let retry = store.auto_retry(first, &diagnosis).await?.expect("first never_started run is retried");
    let retry_payloads = store.run_answer_payloads(retry).await?;
    assert!(retry_payloads.iter().any(|payload| payload.to_string().contains(&inbox_upload.to_string())));
    assert!(retry_payloads.iter().any(|payload| payload.to_string().contains(&answer_upload.to_string())));
    let (kind, prompt, retry_cause, delayed): (String, String, Option<String>, bool) = sqlx::query_as(
        "SELECT kind, prompt, retry_cause, not_before > NOW() FROM session_runs WHERE id = $1",
    )
    .bind(retry)
    .fetch_one(&pool)
    .await?;
    assert_eq!((kind.as_str(), prompt.as_str(), retry_cause.as_deref(), delayed), ("task", "do the loka check", Some("never_started"), true));
    assert!(
        store.claim_queued_run("test").await?.is_none_or(|run| run.id != retry),
        "the retry waits for its backoff"
    );
    assert!(matches!(store.resume_task_session(agent, task, "Fea", Some("go")).await?, TaskResume::Busy { session_id: id, .. } if id == session));
    let retrying: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_events WHERE type = 'run.retrying' AND task_id = $1")
        .bind(task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(retrying, 1);

    sqlx::query("UPDATE session_runs SET status = 'failed', finished_at = NOW() WHERE id = $1").bind(retry).execute(&pool).await?;
    let again = store.record_run_end(retry, "task", Some("Claude Code exited with code 1: spawn ENOENT"), "", false).await?;
    assert_eq!(again.cause, Cause::NeverStarted);
    assert!(again.auto_retried, "the second failure knows the Loka already retried");
    assert!(store.auto_retry(retry, &again).await?.is_none(), "one auto retry per quest per cause");
    assert_eq!(store.latest_diagnosis(session).await?.map(|d| d.cause), Some(Cause::NeverStarted));
    sqlx::query("UPDATE agent_tasks SET status = 'failed', error_message = 'manual retry' WHERE id = $1")
        .bind(task)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_sessions SET status = 'failed', working_dir = '/tmp/loka-retry-test' WHERE id = $1")
        .bind(session)
        .execute(&pool)
        .await?;
    let manual = store.retry_run(retry, user).await?.run.expect("manual retry run");
    let manual_payloads = store.run_answer_payloads(manual.id).await?;
    assert!(manual_payloads.iter().any(|payload| payload.to_string().contains(&inbox_upload.to_string())));
    assert!(manual_payloads.iter().any(|payload| payload.to_string().contains(&answer_upload.to_string())));

    let task = quest("network blip").await?;
    let session = session_for(task, Some("claude-session")).await?;
    let cut = finished_run(session, task, "task", "failed").await?;
    store.insert_run_event(cut, "tool", Some("Bash"), "cargo test").await?;
    store.insert_run_event(cut, "text", None, "running the tests").await?;
    let network = store.record_run_end(cut, "task", Some("stream disconnected before completion"), "", false).await?;
    assert_eq!((network.cause, network.failure.as_deref(), network.turns), (Cause::CliError, Some("network"), 2));
    assert!(network.tail.contains("running the tests") && network.tail.ends_with("stream disconnected before completion"));
    let resumed = store.auto_retry(cut, &network).await?.expect("transient error is resumed");
    let (kind, prompt): (String, String) = sqlx::query_as("SELECT kind, prompt FROM session_runs WHERE id = $1").bind(resumed).fetch_one(&pool).await?;
    assert_eq!((kind.as_str(), prompt.as_str()), ("followup", crate::run_causes::RESUME_AFTER_ERROR));

    let task = quest("mid update").await?;
    let session = session_for(task, Some("claude-session")).await?;
    let mut paused = finished_run(session, task, "task", "failed").await?;
    store.insert_run_event(paused, "tool", Some("Bash"), "cargo build").await?;
    for round in 0..2 {
        let update = store.record_run_end(paused, "task", Some(crate::run_causes::UPDATE_PAUSE), "", false).await?;
        assert_eq!(update.failure.as_deref(), Some("update"));
        let next = store.auto_retry(paused, &update).await?.expect("every update pause resumes");
        let (kind, prompt, cause, waits): (String, String, Option<String>, bool) =
            sqlx::query_as("SELECT kind, prompt, retry_cause, not_before > NOW() FROM session_runs WHERE id = $1").bind(next).fetch_one(&pool).await?;
        assert_eq!((kind.as_str(), prompt.as_str(), cause.as_deref(), waits), ("followup", crate::run_causes::RESUME_AFTER_UPDATE, Some("update"), false), "round {round}");
        sqlx::query("UPDATE session_runs SET status = 'failed', finished_at = NOW() WHERE id = $1").bind(next).execute(&pool).await?;
        store.insert_run_event(next, "tool", Some("Bash"), "cargo test").await?;
        paused = next;
    }
    let network = store.record_run_end(paused, "task", Some("stream disconnected before completion"), "", false).await?;
    assert!(store.auto_retry(paused, &network).await?.is_some(), "updates never use up the hiccup retry");

    let direct: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status) VALUES ($1, 'direct', 'claude', 'sonnet', 'folder-session', 'active') RETURNING id",
    )
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let cut: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, kind, status, prompt, started_at, finished_at) VALUES ($1, $2, 'direct', 'failed', 'fix the build', NOW(), NOW()) RETURNING id",
    )
    .bind(direct)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert!(store.resume_after_update(cut).await?);
    let (kind, prompt): (String, String) =
        sqlx::query_as("SELECT kind, prompt FROM session_runs WHERE session_id = $1 AND status = 'queued'").bind(direct).fetch_one(&pool).await?;
    assert_eq!((kind.as_str(), prompt.as_str()), ("direct", crate::run_causes::RESUME_DIRECT_AFTER_UPDATE));

    let task = quest("bad login").await?;
    let session = session_for(task, Some("claude-session")).await?;
    let auth = finished_run(session, task, "task", "failed").await?;
    let rejected = store.record_run_end(auth, "task", Some("Invalid API key · Please run /login"), "", false).await?;
    assert!(store.auto_retry(auth, &rejected).await?.is_none(), "auth errors need a person");

    let task = quest("silent finish").await?;
    let session = session_for(task, Some("claude-session")).await?;
    let worked = finished_run(session, task, "task", "completed").await?;
    store.insert_run_event(worked, "tool", Some("Edit"), "src/lib.rs").await?;
    let quiet = store.record_run_end(worked, "task", None, "All done, tests pass.", false).await?;
    assert_eq!(quiet.cause, Cause::NoReport);
    assert!(store.auto_retry(worked, &quiet).await?.is_none(), "no_report is nudged, never auto retried");
    let Nudge::Queued(first_reminder) = store.nudge_missing(worked, session, Required::Report).await? else {
        panic!("the first miss is reminded");
    };
    assert_eq!(store.nudge_missing(worked, session, Required::Report).await?, Nudge::Open, "the queued nudge decides, nothing is settled meanwhile");
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1").bind(first_reminder).execute(&pool).await?;
    let Nudge::Queued(nudge) = store.nudge_missing(first_reminder, session, Required::Report).await? else {
        panic!("a reminder that still has no report is reminded once more");
    };
    let prompts: Vec<String> = sqlx::query_scalar("SELECT prompt FROM session_runs WHERE id = ANY($1) ORDER BY created_at, id")
        .bind(vec![first_reminder, nudge])
        .fetch_all(&pool)
        .await?;
    assert_eq!(prompts, [super::REPORT_NUDGE, super::REPORT_NUDGE_LAST], "the second reminder asks for nothing but the report");
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1").bind(nudge).execute(&pool).await?;
    assert_eq!(store.nudge_missing(nudge, session, Required::Report).await?, Nudge::Exhausted, "two reminders without a report end the chase");
    let failed = store.fail_missing(nudge, Required::Report, "Still all done.").await?;
    assert_eq!((failed.cause, failed.reason.as_str()), (Cause::NoReport, crate::run_causes::MISSED_REPORT));
    let (status, error, cause): (String, Option<String>, Option<String>) =
        sqlx::query_as("SELECT status, error, cause FROM session_runs WHERE id = $1").bind(nudge).fetch_one(&pool).await?;
    assert_eq!((status.as_str(), error.as_deref(), cause.as_deref()), ("failed", Some(crate::run_causes::MISSED_REPORT), Some("no_report")));
    let latest = store.latest_diagnosis(session).await?.expect("last nudge is diagnosed");
    assert_eq!((latest.cause, latest.tail.as_str()), (Cause::NoReport, "Still all done."));
    Ok(())
}

#[tokio::test]
async fn a_review_without_a_verdict_is_resumed_once_then_failed_with_its_cause() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Rev', 'codex', 'gpt') RETURNING id")
        .bind(format!("rev-{tag}"))
        .fetch_one(&pool)
        .await?;
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("ana-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'review me', 'done', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    let parent = Uuid::new_v4();
    insert_session(&pool, parent, agent, "task", "completed", Some(task), None, Some("author"), None, None).await?;

    let fresh = Uuid::new_v4();
    insert_session(&pool, fresh, agent, "review", "completed", Some(task), Some(parent), None, None, None).await?;
    let never = insert_run(&pool, fresh, agent, Some(task), "review", "completed", None).await?;
    assert_eq!(store.nudge_missing(never, fresh, Required::Verdict).await?, Nudge::Exhausted, "a review that never started has nothing to resume");

    let review = Uuid::new_v4();
    insert_session(&pool, review, agent, "review", "completed", Some(task), Some(parent), Some("reviewer-1"), None, Some(serde_json::json!({ "manual": true }))).await?;
    let first = insert_run(&pool, review, agent, Some(task), "review", "completed", None).await?;
    let Nudge::Queued(one) = store.nudge_missing(first, review, Required::Verdict).await? else {
        panic!("the first miss is nudged once");
    };
    assert_eq!(store.nudge_missing(first, review, Required::Verdict).await?, Nudge::Open, "one resume at a time");
    let (kind, status, prompt, session_status): (String, String, String, String) = sqlx::query_as(
        "SELECT r.kind, r.status, r.prompt, s.status FROM session_runs r JOIN agent_sessions s ON s.id = r.session_id WHERE r.id = $1",
    )
    .bind(one)
    .fetch_one(&pool)
    .await?;
    assert_eq!((kind.as_str(), status.as_str(), prompt.as_str(), session_status.as_str()), ("review", "queued", VERDICT_NUDGE, "active"));
    assert_ne!(one, first);
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1").bind(one).execute(&pool).await?;
    assert_eq!(store.nudge_missing(one, review, Required::Verdict).await?, Nudge::Exhausted, "a nudge that still has no verdict ends the review");
    let failed = store.fail_missing(one, Required::Verdict, "Waiting on the test run.").await?;
    assert_eq!((failed.cause, failed.reason.as_str()), (crate::run_causes::Cause::NoVerdict, crate::run_causes::MISSED_VERDICT));
    let (status, cause): (String, Option<String>) = sqlx::query_as("SELECT status, cause FROM session_runs WHERE id = $1").bind(one).fetch_one(&pool).await?;
    assert_eq!((status.as_str(), cause.as_deref()), ("failed", Some("no_verdict")), "a review with no verdict is never counted as completed");
    assert_eq!(store.latest_diagnosis(parent).await?.map(|d| d.cause), Some(crate::run_causes::Cause::NoVerdict));

    let auto = Uuid::new_v4();
    insert_session(&pool, auto, agent, "review", "completed", Some(task), Some(parent), Some("reviewer-2"), None, None).await?;
    let ran = insert_run(&pool, auto, agent, Some(task), "review", "completed", None).await?;
    let Nudge::Queued(nudge) = store.nudge_missing(ran, auto, Required::Verdict).await? else {
        panic!("automatic reviews are nudged too");
    };
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1").bind(nudge).execute(&pool).await?;
    assert_eq!(store.nudge_missing(nudge, auto, Required::Verdict).await?, Nudge::Exhausted);
    let later = insert_run(&pool, auto, agent, Some(task), "review", "completed", None).await?;
    assert!(matches!(store.nudge_missing(later, auto, Required::Verdict).await?, Nudge::Queued(_)), "a later miss gets its own nudge");
    Ok(())
}

#[tokio::test]
async fn every_run_with_a_contract_emits_exactly_one_terminal_event() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Ends', 'claude', 'opus') RETURNING id")
        .bind(format!("ends-{tag}"))
        .fetch_one(&pool)
        .await?;
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("ends-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let ends = |run: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String, Value)>("SELECT type, payload FROM world_events WHERE run_id = $1 AND type = ANY($2) ORDER BY seq")
                .bind(run)
                .bind(&super::RUN_END_EVENTS[..])
                .fetch_all(&pool)
                .await
        }
    };
    for (kind, required) in [("task", Required::Report), ("followup", Required::Report), ("review", Required::Verdict)] {
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, $2, 'in_progress', $3) RETURNING id",
        )
        .bind(user)
        .bind(format!("end once {kind}"))
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        let parent = Uuid::new_v4();
        insert_session(&pool, parent, agent, "task", "active", Some(task), None, Some("author"), None, None).await?;
        let session = match required {
            Required::Report => parent,
            Required::Verdict => {
                let review = Uuid::new_v4();
                insert_session(&pool, review, agent, "review", "active", Some(task), Some(parent), Some(&format!("rev-{kind}")), None, None).await?;
                review
            }
        };
        let names = |events: &[(String, Value)]| events.iter().map(|(event, _)| event.clone()).collect::<Vec<_>>();
        let first = insert_run(&pool, session, agent, Some(task), kind, "completed", None).await?;
        sqlx::query("UPDATE session_runs SET cost_usd = 0.25 WHERE id = $1").bind(first).execute(&pool).await?;
        let Nudge::Queued(nudge) = store.settle_missing(first, session, required, "Waiting on the test run.").await? else {
            panic!("{kind}: the first miss is nudged");
        };
        let events = ends(first).await?;
        assert_eq!(names(&events), ["run.completed"], "{kind}: a nudged run completed, and says so the moment the nudge is queued");
        assert_eq!(events[0].1["cost_usd"], 0.25, "{kind}");
        assert!(!store.announce_completed(first).await?, "{kind}: the handler's fallback announce is a no-op");

        sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1").bind(nudge).execute(&pool).await?;
        let nudge = if required == Required::Report {
            let Nudge::Queued(last) = store.settle_missing(nudge, session, required, "Still waiting.").await? else {
                panic!("{kind}: a report is reminded twice");
            };
            assert_eq!(names(&ends(nudge).await?), ["run.completed"], "{kind}: the first reminder completed, and says so");
            sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1").bind(last).execute(&pool).await?;
            last
        } else {
            nudge
        };
        assert_eq!(store.settle_missing(nudge, session, required, "Still waiting.").await?, Nudge::Exhausted, "{kind}");
        assert!(!store.announce_completed(nudge).await?, "{kind}: a failed run is never announced as completed");
        let events = ends(nudge).await?;
        assert_eq!(names(&events), ["run.failed"], "{kind}: one terminal event, and it is the final one");
        let payload = &events[0].1;
        assert_eq!(payload["cause"], required.cause().as_str(), "{kind}");
        let nudge_kind = if required == Required::Report { "followup" } else { "review" };
        assert_eq!((payload["run_kind"].as_str(), payload["quiet"].as_bool()), (Some(nudge_kind), Some(true)), "{kind}: the quest's own finish wakes the agent");
        let status: String = sqlx::query_scalar("SELECT status FROM session_runs WHERE id = $1").bind(nudge).fetch_one(&pool).await?;
        assert_eq!(status, "failed", "{kind}");

        let met = insert_run(&pool, session, agent, Some(task), kind, "completed", None).await?;
        assert!(store.announce_completed(met).await?);
        assert!(!store.announce_completed(met).await?, "{kind}: announcing again after the handler is a no-op");
        assert_eq!(names(&ends(met).await?), ["run.completed"], "{kind}");
        sqlx::query("UPDATE session_runs SET status = 'cancelled' WHERE session_id = $1 AND status = 'queued'").bind(session).execute(&pool).await?;
    }
    Ok(())
}

#[tokio::test]
async fn report_nudges_and_task_resume_never_duplicate_work() -> anyhow::Result<()> {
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
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Fea', 'codex', 'gpt') RETURNING id")
        .bind(format!("fea-{tag}"))
        .fetch_one(&pool)
        .await?;
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'fix bmc', 'in_progress', $2) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .fetch_one(&pool)
    .await?;
    assert!(matches!(store.resume_task_session(agent, task, "Fea", Some("go")).await?, TaskResume::Fresh));
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status, task_id)
         VALUES ($1, 'task', 'codex', 'gpt', 'thread-1', 'active', $2) RETURNING id",
    )
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    let task_run: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, started_at)
         VALUES ($1, $2, $3, 'task', 'running', 'do it', NOW()) RETURNING id",
    )
    .bind(session)
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    assert!(matches!(store.resume_task_session(agent, task, "Fea", Some("go")).await?, TaskResume::Busy { session_id: id, .. } if id == session));
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1")
        .bind(task_run)
        .execute(&pool)
        .await?;
    let Nudge::Queued(first) = store.nudge_missing(task_run, session, Required::Report).await? else {
        panic!("the first miss is reminded");
    };
    assert!(matches!(store.resume_task_session(agent, task, "Fea", Some("go")).await?, TaskResume::Busy { .. }));
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1")
        .bind(first)
        .execute(&pool)
        .await?;
    let Nudge::Queued(second) = store.nudge_missing(first, session, Required::Report).await? else {
        panic!("the second reminder follows the first");
    };
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE id = $1")
        .bind(second)
        .execute(&pool)
        .await?;
    assert_eq!(store.nudge_missing(second, session, Required::Report).await?, Nudge::Exhausted);
    let human: Uuid = sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, started_at, finished_at)
         VALUES ($1, $2, $3, 'followup', 'completed', 'please finish', NOW(), NOW()) RETURNING id",
    )
    .bind(session)
    .bind(agent)
    .bind(task)
    .fetch_one(&pool)
    .await?;
    assert!(matches!(store.nudge_missing(human, session, Required::Report).await?, Nudge::Queued(_)), "a later miss gets its own reminders");
    sqlx::query("UPDATE session_runs SET status = 'completed', finished_at = NOW() WHERE session_id = $1 AND status = 'queued'")
        .bind(session)
        .execute(&pool)
        .await?;
    sqlx::query("UPDATE agent_sessions SET status = 'failed' WHERE id = $1")
        .bind(session)
        .execute(&pool)
        .await?;
    let TaskResume::Resumed { session_id, run_id } = store.resume_task_session(agent, task, "Fea", Some("check the lock release")).await? else {
        panic!("expected the failed session to be resumed");
    };
    assert_eq!(session_id, session);
    let (kind, status, saved): (String, String, String) =
        sqlx::query_as("SELECT kind, status, prompt FROM session_runs WHERE id = $1")
            .bind(run_id)
            .fetch_one(&pool)
            .await?;
    assert_eq!((kind.as_str(), status.as_str()), ("followup", "queued"));
    assert!(saved.contains("check the lock release"));
    let asked = store.get_run(run_id).await?.expect("run").request;
    assert_eq!(asked, Some(serde_json::json!({ "from": "Fea", "text": "check the lock release" })));
    assert_eq!(store.get_session(session).await?.expect("session").status, "active");
    assert!(matches!(store.resume_task_session(agent, task, "Fea", Some("again")).await?, TaskResume::Busy { .. }));
    let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_sessions WHERE task_id = $1")
        .bind(task)
        .fetch_one(&pool)
        .await?;
    assert_eq!(sessions, 1);
    Ok(())
}
