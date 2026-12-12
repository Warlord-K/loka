use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::conditional_schedules::Condition;
use crate::watches::Watch;
use crate::world::{AgentSchedule, NewEvent, WorldStore};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DurableWaitKind {
    Schedule,
    Subscription,
    Condition,
}

impl DurableWaitKind {
    pub const ALL: &'static [&'static str] = &["schedule", "subscription", "condition"];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Schedule => "schedule",
            Self::Subscription => "subscription",
            Self::Condition => "condition",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "schedule" | "schedules" => Some(Self::Schedule),
            "subscription" | "subscriptions" | "watch" | "watches" => Some(Self::Subscription),
            "condition" | "conditions" | "wait" | "waits" | "quest_wait" => Some(Self::Condition),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DurableWaitStatus {
    Active,
    Paused,
    Matched,
    Expired,
    Cancelled,
}

impl DurableWaitStatus {
    pub const ALL: &'static [&'static str] = &["active", "paused", "matched", "expired", "cancelled"];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Paused => "paused",
            Self::Matched => "matched",
            Self::Expired => "expired",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Matched | Self::Expired | Self::Cancelled)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DurableWaitView {
    pub id: Uuid,
    pub kind: DurableWaitKind,
    pub agent_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<Uuid>,
    pub name: String,
    pub status: DurableWaitStatus,
    pub trigger: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_check_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_checked_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub checks_run: i32,
    #[serde(default)]
    pub wakes_triggered: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_signal_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_signal_summary: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default)]
pub struct DurableWaitFilter {
    pub agent_id: Option<Uuid>,
    pub task_id: Option<Uuid>,
    pub kind: Option<DurableWaitKind>,
    pub include_terminal: bool,
}

#[derive(Debug, Clone, FromRow)]
struct SubscriptionWaitRow {
    agent_id: Uuid,
    #[sqlx(flatten)]
    watch: Watch,
}

fn schedule_trigger_summary(schedule: &AgentSchedule) -> String {
    let cond_summary = schedule
        .condition
        .as_ref()
        .and_then(|raw| serde_json::from_value::<Condition>(raw.clone()).ok())
        .map(|cond| cond.summary());
    if schedule.is_quest_wait() {
        let interval = schedule.wait_interval_secs.unwrap_or(60);
        return match cond_summary {
            Some(cond) => format!("{} every {}s until {}", schedule.kind, interval, cond),
            None => format!("{} every {}s", schedule.kind, interval),
        };
    }
    if schedule.kind == crate::pr_actions::KIND {
        let on_event = schedule.on_event.as_deref().unwrap_or("scheduled");
        return format!("pr action on {on_event}");
    }
    let timing = schedule
        .cron_expression
        .as_deref()
        .map(|c| format!("cron {c}"))
        .or_else(|| schedule.run_at.map(|at| format!("at {}", at.format("%Y-%m-%d %H:%M UTC"))))
        .unwrap_or_else(|| "scheduled".to_string());
    match cond_summary {
        Some(cond) => format!("{} ({timing}) when {cond}", schedule.kind),
        None => format!("{} ({timing})", schedule.kind),
    }
}

fn schedule_status(schedule: &AgentSchedule, now: DateTime<Utc>) -> DurableWaitStatus {
    if schedule.is_quest_wait() {
        return match schedule.wait_state.as_deref() {
            Some("matched") => DurableWaitStatus::Matched,
            Some("timed_out") => DurableWaitStatus::Expired,
            Some("cancelled") => DurableWaitStatus::Cancelled,
            Some("waiting") => {
                if !schedule.enabled {
                    DurableWaitStatus::Paused
                } else if schedule.expires_at.is_some_and(|at| at <= now) {
                    DurableWaitStatus::Expired
                } else {
                    DurableWaitStatus::Active
                }
            }
            _ => {
                if schedule.enabled {
                    DurableWaitStatus::Active
                } else {
                    DurableWaitStatus::Paused
                }
            }
        };
    }
    if let Some(status) = schedule.outcome.as_ref().and_then(|v| v.get("status")).and_then(|v| v.as_str()) {
        return match status {
            "ran" => DurableWaitStatus::Matched,
            _ => DurableWaitStatus::Cancelled,
        };
    }
    if schedule.expires_at.is_some_and(|at| at <= now) {
        return DurableWaitStatus::Expired;
    }
    if schedule.enabled {
        DurableWaitStatus::Active
    } else {
        DurableWaitStatus::Paused
    }
}

impl DurableWaitView {
    pub fn from_schedule(schedule: &AgentSchedule, now: DateTime<Utc>) -> Self {
        let is_condition = schedule.is_quest_wait();
        let kind = if is_condition {
            DurableWaitKind::Condition
        } else {
            DurableWaitKind::Schedule
        };
        let status = schedule_status(schedule, now);
        let name = if is_condition {
            schedule.wait_reason.clone().unwrap_or_else(|| schedule.name.clone())
        } else {
            schedule.name.clone()
        };
        let last_signal_state = if schedule.checks_run > 0 || schedule.last_checked_at.is_some() || is_condition {
            Some(schedule.last_signal_state.clone())
        } else {
            None
        };
        Self {
            id: schedule.id,
            kind,
            agent_id: schedule.agent_id,
            task_id: schedule.task_id,
            session_id: schedule.target_session_id,
            name,
            status,
            trigger: schedule_trigger_summary(schedule),
            next_check_at: if status == DurableWaitStatus::Active {
                schedule.next_run_at
            } else {
                None
            },
            last_checked_at: schedule.last_checked_at,
            expires_at: schedule.expires_at,
            checks_run: schedule.checks_run,
            wakes_triggered: schedule.wakes_triggered,
            last_signal_state,
            last_signal_summary: schedule.last_signal_summary.clone(),
            created_at: schedule.created_at.unwrap_or(now),
        }
    }

    pub fn from_watch(agent_id: Uuid, watch: &Watch, now: DateTime<Utc>) -> Self {
        let status = if watch.expires_at.is_some_and(|at| at <= now) {
            DurableWaitStatus::Expired
        } else {
            DurableWaitStatus::Active
        };
        let is_scoped = watch.matcher.as_object().is_some_and(|m| !m.is_empty()) || watch.task_id.is_some();
        let name = if is_scoped {
            watch.label()
        } else {
            format!("Subscription: {}", watch.event_type)
        };
        let cond_summary = watch
            .gate
            .condition
            .as_ref()
            .and_then(|raw| serde_json::from_value::<Condition>(raw.clone()).ok())
            .map(|cond| cond.summary());
        let trigger = match cond_summary {
            Some(cond) => format!("event {} when {cond}", watch.event_type),
            None => format!("event {}", watch.event_type),
        };
        let last_signal_state = if watch.gate.events_received > 0 || watch.gate.condition.is_some() {
            Some(watch.gate.last_signal_state.clone())
        } else {
            None
        };
        Self {
            id: watch.id,
            kind: DurableWaitKind::Subscription,
            agent_id,
            task_id: watch.task_id,
            session_id: None,
            name,
            status,
            trigger,
            next_check_at: None,
            last_checked_at: watch.gate.last_event_at,
            expires_at: watch.expires_at,
            checks_run: watch.gate.events_received,
            wakes_triggered: watch.gate.wakes_triggered,
            last_signal_state,
            last_signal_summary: watch.gate.last_signal_summary.clone(),
            created_at: watch.created_at,
        }
    }
}

fn sort_waits(waits: &mut [DurableWaitView]) {
    let rank = |status: DurableWaitStatus| match status {
        DurableWaitStatus::Active => 0u8,
        DurableWaitStatus::Paused => 1u8,
        DurableWaitStatus::Matched => 2u8,
        DurableWaitStatus::Expired => 3u8,
        DurableWaitStatus::Cancelled => 4u8,
    };
    waits.sort_by(|a, b| {
        rank(a.status)
            .cmp(&rank(b.status))
            .then_with(|| match (a.next_check_at, b.next_check_at) {
                (Some(x), Some(y)) => x.cmp(&y),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => b.created_at.cmp(&a.created_at),
            })
            .then_with(|| a.id.cmp(&b.id))
    });
}

const SUBSCRIPTION_WAIT_COLUMNS: &str = "s.agent_id, s.id, s.event_type, s.match, s.task_id, s.expires_at, s.note, s.created_at, s.change_only, s.last_digest, s.suppressed_count, s.last_suppressed_at, s.condition, s.notify_mode, s.cooldown_minutes, s.last_signal_state, s.last_signal_at, s.last_signal_summary, s.last_output_hash, s.events_received, s.wakes_triggered, s.last_event_at, s.last_wake_at";

const SCHEDULE_WAIT_COLUMNS: &str = "s.id, s.agent_id, s.name, s.prompt, s.cron_expression, s.run_at, s.next_run_at, s.enabled, s.kind, s.task_id, s.expires_at, s.action, s.on_event, s.fired, s.outcome, s.run_id, s.script, s.last_output_hash, s.consecutive_unchanged, s.check_config, s.condition, s.notify_mode, s.notify_recovery, s.cooldown_minutes, s.last_checked_at, s.last_signal_state, s.last_signal_at, s.last_signal_summary, s.checks_run, s.wakes_triggered, s.target_session_id, s.wait_reason, s.wait_interval_secs, s.one_shot, s.wait_state, s.created_at";

impl WorldStore {
    pub async fn list_agent_durable_waits(&self, agent_id: Uuid, filter: DurableWaitFilter) -> Result<Vec<DurableWaitView>> {
        let now = Utc::now();
        let mut out = Vec::new();
        let want_schedules = matches!(filter.kind, None | Some(DurableWaitKind::Schedule) | Some(DurableWaitKind::Condition));
        let want_subscriptions = matches!(filter.kind, None | Some(DurableWaitKind::Subscription));
        if want_schedules {
            let rows = sqlx::query_as::<_, AgentSchedule>(&format!(
                "SELECT {SCHEDULE_WAIT_COLUMNS}
                 FROM schedules s
                 LEFT JOIN agent_tasks t ON t.id = s.task_id
                 WHERE s.agent_id = $1
                   AND ($2::uuid IS NULL OR s.task_id = $2)
                   AND (s.kind = 'action' OR s.target_session_id IS NOT NULL OR s.task_id IS NULL OR t.status NOT IN ('done', 'cancelled'))
                 ORDER BY s.created_at DESC"
            ))
            .bind(agent_id)
            .bind(filter.task_id)
            .fetch_all(self.pool())
            .await?;
            for row in rows {
                let view = DurableWaitView::from_schedule(&row, now);
                if filter.kind.is_none_or(|k| k == view.kind) && (filter.include_terminal || !view.status.is_terminal()) {
                    out.push(view);
                }
            }
        }
        if want_subscriptions {
            let rows = sqlx::query_as::<_, SubscriptionWaitRow>(&format!(
                "SELECT {SUBSCRIPTION_WAIT_COLUMNS}
                 FROM agent_subscriptions s
                 WHERE s.agent_id = $1
                   AND ($2::uuid IS NULL OR s.task_id = $2)
                 ORDER BY s.created_at DESC"
            ))
            .bind(agent_id)
            .bind(filter.task_id)
            .fetch_all(self.pool())
            .await?;
            for row in rows {
                let view = DurableWaitView::from_watch(row.agent_id, &row.watch, now);
                if filter.include_terminal || !view.status.is_terminal() {
                    out.push(view);
                }
            }
        }
        sort_waits(&mut out);
        Ok(out)
    }

    pub async fn list_durable_waits(&self, owner: Uuid, org: Option<Uuid>, filter: DurableWaitFilter) -> Result<Vec<DurableWaitView>> {
        let now = Utc::now();
        let mut out = Vec::new();
        let want_schedules = matches!(filter.kind, None | Some(DurableWaitKind::Schedule) | Some(DurableWaitKind::Condition));
        let want_subscriptions = matches!(filter.kind, None | Some(DurableWaitKind::Subscription));
        if want_schedules {
            let rows = sqlx::query_as::<_, AgentSchedule>(&format!(
                "SELECT {SCHEDULE_WAIT_COLUMNS}
                 FROM schedules s
                 JOIN agent_profiles a ON a.id = s.agent_id
                 LEFT JOIN agent_tasks t ON t.id = s.task_id
                 WHERE a.owner_user_id = $1
                   AND a.archived_at IS NULL
                   AND ($2::uuid IS NULL OR a.org_id = $2)
                   AND ($3::uuid IS NULL OR s.agent_id = $3)
                   AND ($4::uuid IS NULL OR s.task_id = $4)
                   AND (s.kind = 'action' OR s.target_session_id IS NOT NULL OR s.task_id IS NULL OR t.status NOT IN ('done', 'cancelled'))
                 ORDER BY s.created_at DESC"
            ))
            .bind(owner)
            .bind(org)
            .bind(filter.agent_id)
            .bind(filter.task_id)
            .fetch_all(self.pool())
            .await?;
            for row in rows {
                let view = DurableWaitView::from_schedule(&row, now);
                if filter.kind.is_none_or(|k| k == view.kind) && (filter.include_terminal || !view.status.is_terminal()) {
                    out.push(view);
                }
            }
        }
        if want_subscriptions {
            let rows = sqlx::query_as::<_, SubscriptionWaitRow>(&format!(
                "SELECT {SUBSCRIPTION_WAIT_COLUMNS}
                 FROM agent_subscriptions s
                 JOIN agent_profiles a ON a.id = s.agent_id
                 WHERE a.owner_user_id = $1
                   AND a.archived_at IS NULL
                   AND ($2::uuid IS NULL OR a.org_id = $2)
                   AND ($3::uuid IS NULL OR s.agent_id = $3)
                   AND ($4::uuid IS NULL OR s.task_id = $4)
                 ORDER BY s.created_at DESC"
            ))
            .bind(owner)
            .bind(org)
            .bind(filter.agent_id)
            .bind(filter.task_id)
            .fetch_all(self.pool())
            .await?;
            for row in rows {
                let view = DurableWaitView::from_watch(row.agent_id, &row.watch, now);
                if filter.include_terminal || !view.status.is_terminal() {
                    out.push(view);
                }
            }
        }
        sort_waits(&mut out);
        Ok(out)
    }

    pub async fn cancel_durable_wait(&self, agent_id: Uuid, kind: DurableWaitKind, id: Uuid, by: &str) -> Result<bool> {
        match kind {
            DurableWaitKind::Schedule => {
                let mut tx = self.pool().begin().await?;
                let deleted: Option<Option<Uuid>> = sqlx::query_scalar(
                    "DELETE FROM schedules
                     WHERE id = $1 AND agent_id = $2 AND target_session_id IS NULL
                     RETURNING run_id",
                )
                .bind(id)
                .bind(agent_id)
                .fetch_optional(&mut *tx)
                .await?;
                let Some(run_id) = deleted else {
                    return Ok(false);
                };
                if let Some(run_id) = run_id {
                    sqlx::query(
                        "WITH cancelled AS (
                           UPDATE session_runs SET status = 'cancelled', error = 'The scheduled job was deleted before it ran', finished_at = NOW(), waiting_for = NULL
                           WHERE id = $1 AND status = 'queued' AND kind IN ('action', 'script', 'check')
                           RETURNING session_id
                         )
                         UPDATE agent_sessions SET status = 'archived', updated_at = NOW()
                         WHERE id IN (SELECT session_id FROM cancelled)",
                    )
                    .bind(run_id)
                    .execute(&mut *tx)
                    .await?;
                }
                tx.commit().await?;
                Ok(true)
            }
            DurableWaitKind::Condition => {
                type ConditionRow = (Option<Uuid>, Option<Uuid>, Option<Uuid>, Option<String>);
                let mut tx = self.pool().begin().await?;
                let row: Option<ConditionRow> = sqlx::query_as(
                    "DELETE FROM schedules
                     WHERE id = $1 AND agent_id = $2 AND target_session_id IS NOT NULL
                     RETURNING task_id, target_session_id, run_id, wait_reason",
                )
                .bind(id)
                .bind(agent_id)
                .fetch_optional(&mut *tx)
                .await?;
                let Some((task_id, target_session, check_run_id, wait_reason)) = row else {
                    return Ok(false);
                };
                let reason = format!("Wait cancelled by {by}");
                if let Some(run_id) = check_run_id {
                    sqlx::query(
                        "WITH cancelled AS (
                           UPDATE session_runs SET status = 'cancelled', error = $2, finished_at = NOW(), waiting_for = NULL
                           WHERE id = $1 AND status = 'queued' AND kind IN ('script', 'check')
                           RETURNING session_id
                         )
                         UPDATE agent_sessions SET status = 'archived', updated_at = NOW()
                         WHERE id IN (SELECT session_id FROM cancelled)",
                    )
                    .bind(run_id)
                    .bind(&reason)
                    .execute(&mut *tx)
                    .await?;
                }
                let mut event = NewEvent::new("quest.wait_cancelled")
                    .agent(agent_id)
                    .task(task_id)
                    .payload(json!({
                        "schedule_id": id,
                        "task_id": task_id,
                        "session_id": target_session,
                        "reason": wait_reason,
                        "cancelled_reason": reason,
                        "quiet": true,
                    }));
                if let Some(session_id) = target_session {
                    event = event.session(session_id);
                }
                crate::world::emit_in(&mut tx, &event, None).await?;
                tx.commit().await?;
                Ok(true)
            }
            DurableWaitKind::Subscription => {
                let rows = sqlx::query("DELETE FROM agent_subscriptions WHERE id = $1 AND agent_id = $2")
                    .bind(id)
                    .bind(agent_id)
                    .execute(self.pool())
                    .await?
                    .rows_affected();
                Ok(rows > 0)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use serde_json::json;

    #[test]
    fn durable_wait_kind_and_status_parse_and_classify() {
        assert_eq!(DurableWaitKind::parse("schedule"), Some(DurableWaitKind::Schedule));
        assert_eq!(DurableWaitKind::parse("watch"), Some(DurableWaitKind::Subscription));
        assert_eq!(DurableWaitKind::parse("subscription"), Some(DurableWaitKind::Subscription));
        assert_eq!(DurableWaitKind::parse("condition"), Some(DurableWaitKind::Condition));
        assert_eq!(DurableWaitKind::parse("wait"), Some(DurableWaitKind::Condition));
        assert_eq!(DurableWaitKind::parse("unknown"), None);

        assert!(!DurableWaitStatus::Active.is_terminal());
        assert!(!DurableWaitStatus::Paused.is_terminal());
        assert!(DurableWaitStatus::Matched.is_terminal());
        assert!(DurableWaitStatus::Expired.is_terminal());
        assert!(DurableWaitStatus::Cancelled.is_terminal());
    }

    #[test]
    fn from_schedule_and_from_watch_produce_unified_views() {
        let now = Utc::now();
        let agent = Uuid::new_v4();
        let task = Uuid::new_v4();
        let session = Uuid::new_v4();

        let sched = AgentSchedule {
            id: Uuid::new_v4(),
            agent_id: agent,
            name: "Health check".into(),
            prompt: "Ping API".into(),
            cron_expression: Some("*/15 * * * *".into()),
            run_at: None,
            next_run_at: Some(now + Duration::minutes(10)),
            enabled: true,
            kind: "http".into(),
            task_id: None,
            expires_at: None,
            action: None,
            on_event: None,
            fired: None,
            outcome: None,
            run_id: None,
            script: None,
            last_output_hash: None,
            consecutive_unchanged: 0,
            check_config: None,
            condition: Some(json!({ "type": "status_code", "op": "eq", "value": 200 })),
            notify_mode: "on_transition".into(),
            notify_recovery: false,
            cooldown_minutes: None,
            last_checked_at: Some(now - Duration::minutes(5)),
            last_signal_state: "ok".into(),
            last_signal_at: None,
            last_signal_summary: Some("200 OK".into()),
            checks_run: 4,
            wakes_triggered: 1,
            target_session_id: None,
            wait_reason: None,
            wait_interval_secs: None,
            one_shot: false,
            wait_state: None,
            created_at: Some(now - Duration::hours(1)),
        };
        let sched_view = DurableWaitView::from_schedule(&sched, now);
        assert_eq!(sched_view.kind, DurableWaitKind::Schedule);
        assert_eq!(sched_view.status, DurableWaitStatus::Active);
        assert!(sched_view.trigger.contains("*/15 * * * *"));

        let mut cond = sched.clone();
        cond.id = Uuid::new_v4();
        cond.task_id = Some(task);
        cond.target_session_id = Some(session);
        cond.wait_reason = Some("Wait for deploy".into());
        cond.wait_interval_secs = Some(60);
        cond.one_shot = true;
        cond.wait_state = Some("waiting".into());
        cond.expires_at = Some(now + Duration::minutes(30));
        let cond_view = DurableWaitView::from_schedule(&cond, now);
        assert_eq!(cond_view.kind, DurableWaitKind::Condition);
        assert_eq!(cond_view.status, DurableWaitStatus::Active);
        assert_eq!(cond_view.name, "Wait for deploy");
        assert_eq!(cond_view.session_id, Some(session));

        cond.wait_state = Some("timed_out".into());
        assert_eq!(DurableWaitView::from_schedule(&cond, now).status, DurableWaitStatus::Expired);

        let watch = Watch {
            id: Uuid::new_v4(),
            event_type: "github.pr".into(),
            matcher: json!({ "repo": "acme/castle", "number": 370 }),
            task_id: Some(task),
            expires_at: Some(now + Duration::days(7)),
            note: None,
            created_at: now - Duration::minutes(20),
            change_only: true,
            last_digest: None,
            suppressed_count: 0,
            last_suppressed_at: None,
            gate: crate::wake_gates::WakeGateState::default(),
        };
        let watch_view = DurableWaitView::from_watch(agent, &watch, now);
        assert_eq!(watch_view.kind, DurableWaitKind::Subscription);
        assert_eq!(watch_view.status, DurableWaitStatus::Active);
        assert!(watch_view.name.contains("acme/castle#370"));
    }

    #[tokio::test]
    async fn postgres_lists_and_cancels_all_three_durable_wait_kinds() -> Result<()> {
        let Some(pool) = crate::test_db::connect_with_max(4).await? else {
            return Ok(());
        };
        let store = WorldStore::new(pool.clone());
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Wait Owner', 'write') RETURNING id")
            .bind(format!("durable-wait-{tag}@example.test"))
            .fetch_one(&pool)
            .await?;
        let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name, created_by) VALUES ($1, 'Wait Org', $2) RETURNING id")
            .bind(format!("wait-org-{}", &tag[..8]))
            .bind(owner)
            .fetch_one(&pool)
            .await?;
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, 'Waiter', 'claude', 'sonnet', $2, $3) RETURNING id",
        )
        .bind(format!("waiter-{tag}"))
        .bind(owner)
        .bind(org)
        .fetch_one(&pool)
        .await?;
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Deploy check', 'in_progress', $2) RETURNING id",
        )
        .bind(owner)
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        let session: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, task_id, role, status, backend, model) VALUES ($1, $2, 'task', 'active', 'claude', 'sonnet') RETURNING id",
        )
        .bind(agent)
        .bind(task)
        .fetch_one(&pool)
        .await?;

        let sched = store
            .create_agent_schedule(owner, agent, "Nightly check", "Check status", Some("0 9 * * *"), None, "routine")
            .await?;
        let watch = store
            .add_watch(agent, "github.", json!({ "repo": "acme/castle", "number": 371 }), Some(7), None)
            .await?;
        let cond = store
            .create_quest_wait(crate::conditional_schedules::NewQuestWait {
                user_id: owner,
                agent_id: agent,
                task_id: task,
                session_id: session,
                source_run_id: None,
                reason: "Waiting for CI green",
                kind: crate::conditional_schedules::KIND_HTTP,
                script: None,
                check_config: Some(&crate::conditional_schedules::CheckConfig::Http(crate::conditional_schedules::HttpSpec {
                    url: "https://example.com/health".into(),
                    method: "GET".into(),
                    headers: Default::default(),
                    body: None,
                    timeout_secs: 10,
                    label: None,
                })),
                condition: &Condition::StatusCode { value: Some(200), min: None, max: None, op: None },
                interval_secs: 60,
                max_wait_minutes: 30,
            })
            .await?;

        let all = store.list_durable_waits(owner, Some(org), DurableWaitFilter::default()).await?;
        assert_eq!(all.len(), 3);
        assert!(all.iter().any(|w| w.id == sched.id && w.kind == DurableWaitKind::Schedule && w.status == DurableWaitStatus::Active));
        assert!(all.iter().any(|w| w.id == watch.id && w.kind == DurableWaitKind::Subscription && w.status == DurableWaitStatus::Active));
        assert!(all.iter().any(|w| w.id == cond.id && w.kind == DurableWaitKind::Condition && w.status == DurableWaitStatus::Active));

        let only_cond = store
            .list_agent_durable_waits(agent, DurableWaitFilter { kind: Some(DurableWaitKind::Condition), ..Default::default() })
            .await?;
        assert_eq!(only_cond.len(), 1);
        assert_eq!(only_cond[0].id, cond.id);

        assert!(store.cancel_durable_wait(agent, DurableWaitKind::Condition, cond.id, "owner").await?);
        assert!(store.cancel_durable_wait(agent, DurableWaitKind::Subscription, watch.id, "owner").await?);
        assert!(store.cancel_durable_wait(agent, DurableWaitKind::Schedule, sched.id, "owner").await?);
        assert!(!store.cancel_durable_wait(agent, DurableWaitKind::Schedule, sched.id, "owner").await?);

        let after = store.list_durable_waits(owner, Some(org), DurableWaitFilter::default()).await?;
        assert!(after.is_empty());

        sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task).execute(&pool).await?;
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
        sqlx::query("DELETE FROM orgs WHERE id = $1").bind(org).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
        Ok(())
    }
}
