use std::collections::HashSet;
use std::str::FromStr;

use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use uuid::Uuid;

use super::*;
use crate::{milestones::MilestoneStore, run_causes::Required};

mod context_and_forks;
mod tasks_cleanup;
mod messages_clarifications;
mod budgets_and_retries;
mod followups_and_pr;
mod events_and_quests;
mod agents_and_rules;

pub(crate) fn test_connections() -> u32 {
    std::env::var("DATABASE_MAX_CONNECTIONS").ok().and_then(|n| n.parse().ok()).unwrap_or(2)
}

pub(crate) fn steer_db() -> &'static tokio::sync::RwLock<()> {
    static STEER_DB: std::sync::OnceLock<tokio::sync::RwLock<()>> = std::sync::OnceLock::new();
    STEER_DB.get_or_init(|| tokio::sync::RwLock::new(()))
}

pub(super) fn webhook_result<'a>(
    url: &'a str,
    repo: &'a str,
    branch: &'a str,
    number: i32,
    merged: bool,
    closed_at: Option<DateTime<Utc>>,
) -> ClosedPullRequest<'a> {
    ClosedPullRequest { url, repo, branch, number, merged, closed_at }
}

pub(super) async fn insert_closure_clarification(
    pool: &PgPool,
    agent_id: Uuid,
    task_id: Uuid,
) -> anyhow::Result<(Uuid, i64)> {
    let card: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta)
         VALUES ($1, 'agent', $1, 'Which option?', $2) RETURNING id",
    )
    .bind(agent_id)
    .bind(json!({ "kind": "ask", "clarify_request": { "task_id": task_id, "kind": "task.assigned", "resume": true } }))
    .fetch_one(pool)
    .await?;
    let continuation: i64 = sqlx::query_scalar(
        "INSERT INTO agent_inbox (agent_id, kind, payload) VALUES ($1, 'task.assigned', $2) RETURNING id",
    )
    .bind(agent_id)
    .bind(json!({
        "task_id": task_id,
        "resume": true,
        "clarification_continuation": card,
        "clarification_status": "in_progress",
        "clarification_resume": true,
    }))
    .fetch_one(pool)
    .await?;
    Ok((card, continuation))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn insert_session(
    pool: &sqlx::PgPool,
    id: Uuid,
    agent: Uuid,
    role: &str,
    status: &str,
    task: Option<Uuid>,
    parent: Option<Uuid>,
    cli_session_id: Option<&str>,
    working_dir: Option<&str>,
    asked_by: Option<serde_json::Value>,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO agent_sessions
           (id, agent_id, role, backend, model, cli_session_id, parent_session_id, task_id, working_dir, status, asked_by)
         VALUES ($1, $2, $3, 'codex', 'test', $4, $5, $6, $7, $8, $9)",
    )
    .bind(id)
    .bind(agent)
    .bind(role)
    .bind(cli_session_id)
    .bind(parent)
    .bind(task)
    .bind(working_dir)
    .bind(status)
    .bind(asked_by)
    .execute(pool)
    .await?;
    Ok(())
}

pub(super) async fn insert_run(
    pool: &sqlx::PgPool,
    session: Uuid,
    agent: Uuid,
    task: Option<Uuid>,
    kind: &str,
    status: &str,
    fork_from: Option<Uuid>,
) -> anyhow::Result<Uuid> {
    Ok(sqlx::query_scalar(
        "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, fork_from, prompt)
         VALUES ($1, $2, $3, $4, $5, $6, 'original prompt') RETURNING id",
    )
    .bind(session)
    .bind(agent)
    .bind(task)
    .bind(kind)
    .bind(status)
    .bind(fork_from)
    .fetch_one(pool)
    .await?)
}
