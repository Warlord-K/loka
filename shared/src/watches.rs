use anyhow::{bail, Result};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::wake_gates::WakeGate;
use crate::world::WorldStore;

pub const WATCHES_MAX: i64 = 64;
pub const WATCH_DAYS_DEFAULT: i64 = 30;
pub const WATCH_DAYS_MAX: i64 = 180;
const MATCH_KEYS_MAX: usize = 4;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Watch {
    pub id: Uuid,
    pub event_type: String,
    #[sqlx(rename = "match")]
    #[serde(rename = "match")]
    pub matcher: Value,
    pub task_id: Option<Uuid>,
    pub expires_at: Option<DateTime<Utc>>,
    pub note: Option<String>,
    pub created_at: DateTime<Utc>,
    #[sqlx(default)]
    pub change_only: bool,
    #[sqlx(default)]
    pub last_digest: Option<String>,
    #[sqlx(default)]
    pub suppressed_count: i32,
    #[sqlx(default)]
    pub last_suppressed_at: Option<DateTime<Utc>>,
    #[sqlx(flatten)]
    #[serde(flatten)]
    pub gate: crate::wake_gates::WakeGateState,
}

const WATCH_COLUMNS: &str = "id, event_type, match, task_id, expires_at, note, created_at, change_only, last_digest, suppressed_count, last_suppressed_at";

const VOLATILE_DIGEST_KEYS: &[&str] = &[
    "timestamp", "at", "created_at", "updated_at", "checked_at", "seen_at",
    "observed_at", "received_at", "sent_at", "ts", "event_ts", "seq",
    "event_seq", "notification_id", "delivery_id", "id", "run_id",
    "message_id", "subject_agent_id", "subject_agent", "subscribed",
    "watch", "owner_user_id",
];

pub fn state_digest(event_type: &str, payload: &Value) -> String {
    let cleaned = match payload {
        Value::Object(map) => {
            let mut sorted = std::collections::BTreeMap::new();
            for (k, v) in map {
                if !VOLATILE_DIGEST_KEYS.contains(&k.as_str()) {
                    sorted.insert(k.as_str(), v);
                }
            }
            serde_json::to_string(&sorted).unwrap_or_else(|_| "{}".into())
        }
        other => other.to_string(),
    };
    let input = format!("{event_type}:{cleaned}");
    let sum = ring::digest::digest(&ring::digest::SHA256, input.as_bytes());
    sum.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn is_error_transition(event_type: &str, payload: &Value) -> bool {
    if event_type.ends_with(".failed")
        || event_type.ends_with(".error")
        || matches!(event_type, "task.failed" | "action.failed" | "run.failed" | "script.failed" | "schedule.failed")
    {
        return true;
    }
    let Some(map) = payload.as_object() else {
        return false;
    };
    if map.get("error").and_then(Value::as_str).is_some_and(|e| !e.trim().is_empty()) {
        return true;
    }
    if map
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|s| matches!(s.to_ascii_lowercase().as_str(), "failed" | "failure" | "error" | "timed_out" | "cancelled"))
    {
        return true;
    }
    if map
        .get("conclusion")
        .and_then(Value::as_str)
        .is_some_and(|s| matches!(s.to_ascii_lowercase().as_str(), "failure" | "failed" | "error" | "timed_out" | "cancelled" | "startup_failure"))
    {
        return true;
    }
    map.get("state")
        .and_then(Value::as_str)
        .is_some_and(|s| matches!(s.to_ascii_lowercase().as_str(), "failed" | "failure" | "error"))
}
impl Watch {
    pub fn label(&self) -> String {
        let fields = self.matcher.as_object().cloned().unwrap_or_default();
        if let Some(channel) = fields.get("slack_channel_id").and_then(Value::as_str) {
            let place = match self.note.as_deref().filter(|n| n.starts_with('#')) {
                Some(name) => format!("{name} ({channel})"),
                None => channel.to_string(),
            };
            let mut out = match fields.get("thread_root").and_then(Value::as_str) {
                Some(root) => format!("Slack thread {root} in {place}"),
                None => format!("Slack channel {place}"),
            };
            if let Some(link) = self.note.as_deref().filter(|n| n.starts_with("https://")) {
                out.push_str(&format!(" {link}"));
            }
            if let Some(at) = self.expires_at {
                out.push_str(&format!(" (until {})", at.format("%Y-%m-%d")));
            }
            return out;
        }
        let target = match (fields.get("repo").and_then(Value::as_str), fields.get("number").and_then(Value::as_i64)) {
            (Some(repo), Some(n)) => format!("{repo}#{n}"),
            (Some(repo), None) => repo.to_string(),
            _ => self.matcher.to_string(),
        };
        let mut out = format!("{} on {target}", self.event_type);
        if self.change_only {
            if self.suppressed_count > 0 {
                out.push_str(&format!(" (change-only, {} unchanged skipped)", self.suppressed_count));
            } else {
                out.push_str(" (change-only)");
            }
        }
        if self.gate.condition.is_some() || self.gate.events_received > 0 {
            out.push_str(&format!(" ({})", self.gate.label()));
        }
        if let Some(task) = self.task_id {
            out.push_str(&format!(" (quest {}, ends with its pull request)", &task.to_string()[..8]));
        } else if let Some(at) = self.expires_at {
            out.push_str(&format!(" (until {})", at.format("%Y-%m-%d")));
        }
        out
    }
}

pub fn check_match(raw: &Value) -> Result<Value> {
    let Some(fields) = raw.as_object() else {
        bail!("match must be an object like {{\"repo\": \"owner/name\", \"number\": 12}}");
    };
    if fields.is_empty() {
        bail!("match needs at least one field");
    }
    if fields.len() > MATCH_KEYS_MAX {
        bail!("match takes at most {MATCH_KEYS_MAX} fields");
    }
    let mut out = Map::new();
    for (key, value) in fields {
        if key.is_empty() || key.len() > 32 || !key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') {
            bail!("{key:?} is not a payload field name; use lowercase letters, digits and underscores");
        }
        let value = match value {
            Value::String(s) if !s.trim().is_empty() && s.len() <= 200 => {
                let s = s.trim();
                Value::String(if key == "repo" { s.to_lowercase() } else { s.to_string() })
            }
            Value::Number(n) if n.is_i64() => value.clone(),
            Value::Bool(_) => value.clone(),
            _ => bail!("match values must be short text, whole numbers or true/false"),
        };
        out.insert(key.clone(), value);
    }
    if let Some(repo) = out.get("repo").and_then(Value::as_str) {
        let mut parts = repo.split('/');
        let ok = |p: Option<&str>| p.is_some_and(|p| !p.is_empty() && !p.bytes().all(|b| b == b'.') && p.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')));
        if !(ok(parts.next()) && ok(parts.next()) && parts.next().is_none()) {
            bail!("repo must look like owner/name");
        }
    }
    Ok(Value::Object(out))
}

pub fn parse_pr_ref(raw: &str) -> Option<(String, i64)> {
    let raw = raw.trim().trim_end_matches('/');
    let raw = raw.strip_prefix("https://github.com/").unwrap_or(raw);
    let (repo, number) = if let Some((repo, n)) = raw.split_once('#') {
        (repo.to_string(), n)
    } else {
        let parts: Vec<&str> = raw.split('/').collect();
        match parts.as_slice() {
            [owner, name, "pull" | "pulls" | "issues", n, ..] => (format!("{owner}/{name}"), *n),
            _ => return None,
        }
    };
    let number = number.parse::<i64>().ok().filter(|n| *n > 0)?;
    check_match(&serde_json::json!({ "repo": repo })).ok()?;
    Some((repo.to_lowercase(), number))
}

impl WorldStore {
    pub async fn watches(&self, agent_id: Uuid) -> Result<Vec<Watch>> {
        sqlx::query("DELETE FROM agent_subscriptions WHERE agent_id = $1 AND expires_at <= NOW()")
            .bind(agent_id)
            .execute(self.pool())
            .await?;
        Ok(sqlx::query_as::<_, Watch>(&format!(
            "SELECT {WATCH_COLUMNS}, {} FROM agent_subscriptions
             WHERE agent_id = $1 AND (match <> '{{}}'::jsonb OR task_id IS NOT NULL)
             ORDER BY task_id NULLS LAST, created_at",
            crate::wake_gates::GATE_COLUMNS
        ))
        .bind(agent_id)
        .fetch_all(self.pool())
        .await?)
    }

    pub async fn add_watch(&self, agent_id: Uuid, event_type: &str, matcher: Value, days: Option<i64>, note: Option<&str>) -> Result<Watch> {
        self.upsert_watch(agent_id, event_type, matcher, days, note, false, false, None).await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn add_watch_with_options(
        &self,
        agent_id: Uuid,
        event_type: &str,
        matcher: Value,
        days: Option<i64>,
        note: Option<&str>,
        change_only: bool,
        gate: Option<Option<&WakeGate>>,
    ) -> Result<Watch> {
        self.upsert_watch(agent_id, event_type, matcher, days, note, false, change_only, gate).await
    }

    pub async fn extend_watch(&self, agent_id: Uuid, event_type: &str, matcher: Value, days: i64, note: Option<&str>) -> Result<Watch> {
        self.upsert_watch(agent_id, event_type, matcher, Some(days), note, true, false, None).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn upsert_watch(
        &self,
        agent_id: Uuid,
        event_type: &str,
        matcher: Value,
        days: Option<i64>,
        note: Option<&str>,
        extend_only: bool,
        change_only: bool,
        gate: Option<Option<&WakeGate>>,
    ) -> Result<Watch> {
        let Some(event_type) = crate::world::normalize_event_type(event_type) else {
            bail!("{event_type:?} is not an event type");
        };
        let matcher = check_match(&matcher)?;
        let days = days.unwrap_or(WATCH_DAYS_DEFAULT).clamp(1, WATCH_DAYS_MAX);
        let note = note.map(str::trim).filter(|n| !n.is_empty()).map(|n| n.chars().take(200).collect::<String>());
        let mut tx = self.pool().begin().await?;
        sqlx::query("SELECT id FROM agent_profiles WHERE id = $1 FOR UPDATE").bind(agent_id).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM agent_subscriptions WHERE agent_id = $1 AND expires_at <= NOW()")
            .bind(agent_id)
            .execute(&mut *tx)
            .await?;
        let expires = if extend_only {
            "CASE WHEN agent_subscriptions.expires_at IS NULL THEN NULL ELSE GREATEST(agent_subscriptions.expires_at, EXCLUDED.expires_at) END"
        } else {
            "EXCLUDED.expires_at"
        };
        let (condition, notify_mode, cooldown) = WakeGate::columns(gate.flatten());
        let watch = sqlx::query_as::<_, Watch>(&format!(
            "INSERT INTO agent_subscriptions (agent_id, event_type, match, expires_at, note, change_only, condition, notify_mode, cooldown_minutes)
             VALUES ($1, $2, $3, NOW() + make_interval(days => $4), $5, $6, $9, $10, $11)
             ON CONFLICT (agent_id, event_type, match, COALESCE(task_id, '00000000-0000-0000-0000-000000000000'::uuid))
             DO UPDATE SET expires_at = {expires}, note = COALESCE(EXCLUDED.note, agent_subscriptions.note),
                           change_only = CASE WHEN $7 THEN agent_subscriptions.change_only ELSE EXCLUDED.change_only END,
                           condition = CASE WHEN $8 THEN EXCLUDED.condition ELSE agent_subscriptions.condition END,
                           notify_mode = CASE WHEN $8 THEN EXCLUDED.notify_mode ELSE agent_subscriptions.notify_mode END,
                           cooldown_minutes = CASE WHEN $8 THEN EXCLUDED.cooldown_minutes ELSE agent_subscriptions.cooldown_minutes END,
                           last_signal_state = CASE WHEN $8 THEN 'ok' ELSE agent_subscriptions.last_signal_state END,
                           last_signal_at = CASE WHEN $8 THEN NULL ELSE agent_subscriptions.last_signal_at END,
                           last_output_hash = CASE WHEN $8 THEN NULL ELSE agent_subscriptions.last_output_hash END
             RETURNING {WATCH_COLUMNS}, {}",
            crate::wake_gates::GATE_COLUMNS
        ))
        .bind(agent_id)
        .bind(&event_type)
        .bind(&matcher)
        .bind(days as i32)
        .bind(note)
        .bind(change_only)
        .bind(extend_only)
        .bind(gate.is_some())
        .bind(condition)
        .bind(notify_mode)
        .bind(cooldown)
        .fetch_one(&mut *tx)
        .await?;
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_subscriptions WHERE agent_id = $1 AND task_id IS NULL AND match <> '{}'::jsonb",
        )
        .bind(agent_id)
        .fetch_one(&mut *tx)
        .await?;
        if count > WATCHES_MAX {
            bail!("at most {WATCHES_MAX} watches per agent; stop watching something first");
        }
        tx.commit().await?;
        Ok(watch)
    }

    pub async fn remove_watches(&self, agent_id: Uuid, event_type: &str, matcher: Option<&Value>) -> Result<u64> {
        let matcher = match matcher {
            Some(m) => Some(check_match(m)?),
            None => None,
        };
        Ok(sqlx::query(
            "DELETE FROM agent_subscriptions
             WHERE agent_id = $1 AND task_id IS NULL AND match <> '{}'::jsonb
               AND ($2 = '' OR event_type = $2)
               AND ($3::jsonb IS NULL OR match @> $3)",
        )
        .bind(agent_id)
        .bind(event_type)
        .bind(matcher)
        .execute(self.pool())
        .await?
        .rows_affected())
    }

    pub async fn remove_watch(&self, agent_id: Uuid, id: Uuid) -> Result<bool> {
        Ok(sqlx::query("DELETE FROM agent_subscriptions WHERE agent_id = $1 AND id = $2 AND task_id IS NULL AND match <> '{}'::jsonb")
            .bind(agent_id)
            .bind(id)
            .execute(self.pool())
            .await?
            .rows_affected()
            > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_are_checked_and_normalised() {
        assert_eq!(check_match(&json!({ "repo": " Acme/World ", "number": 12 })).unwrap(), json!({ "repo": "acme/world", "number": 12 }));
        assert!(check_match(&json!({})).is_err());
        assert!(check_match(&json!([])).is_err());
        assert!(check_match(&json!({ "Repo": "a/b" })).is_err());
        assert!(check_match(&json!({ "repo": "nope" })).is_err());
        assert!(check_match(&json!({ "number": 1.5 })).is_err());
        assert!(check_match(&json!({ "a": 1, "b": 2, "c": 3, "d": 4, "e": 5 })).is_err());
        assert!(check_match(&json!({ "title": { "nested": true } })).is_err());
    }

    #[test]
    fn pull_request_refs_parse() {
        assert_eq!(parse_pr_ref("Acme/World#12"), Some(("acme/world".into(), 12)));
        assert_eq!(parse_pr_ref("https://github.com/Acme/World/pull/12"), Some(("acme/world".into(), 12)));
        assert_eq!(parse_pr_ref("https://github.com/acme/world/issues/3/"), Some(("acme/world".into(), 3)));
        assert_eq!(parse_pr_ref("acme/world"), None);
        assert_eq!(parse_pr_ref("acme/world#0"), None);
        assert_eq!(parse_pr_ref("../x#4"), None);
    }

    #[test]
    fn state_digest_ignores_volatile_keys_and_detects_errors() {
        let a = json!({ "repo": "acme/app", "status": "pending", "timestamp": "2026-01-01T00:00:00Z", "seq": 1, "id": "x" });
        let b = json!({ "repo": "acme/app", "status": "pending", "timestamp": "2026-01-02T00:00:00Z", "seq": 99, "id": "y" });
        let c = json!({ "repo": "acme/app", "status": "passed", "timestamp": "2026-01-02T00:00:00Z" });
        assert_eq!(state_digest("github.ci", &a), state_digest("github.ci", &b));
        assert_ne!(state_digest("github.ci", &a), state_digest("github.ci", &c));
        assert!(!is_error_transition("github.ci", &c));
        assert!(is_error_transition("github.ci", &json!({ "conclusion": "failure" })));
        assert!(is_error_transition("github.ci", &json!({ "error": "network timeout" })));
        assert!(is_error_transition("script.failed", &json!({})));
    }

    #[tokio::test]
    async fn change_only_watch_suppresses_unchanged_state_and_wakes_on_diff_or_error() -> Result<()> {
        let Ok(url) = std::env::var("WATCHES_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@watch.test", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let slug = format!("w{}", &Uuid::new_v4().simple().to_string()[..10]);
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Watcher', 'claude', 'opus', $2) RETURNING id",
        )
        .bind(&slug)
        .bind(owner)
        .fetch_one(&pool)
        .await?;
        let watch = store
            .add_watch_with_options(agent, "github.", json!({ "repo": "acme/app" }), Some(7), Some("CI watch"), true, None)
            .await?;
        assert!(watch.change_only);
        assert!(watch.label().contains("change-only"));

        let emit = |payload: Value| {
            let store = &store;
            async move {
                store
                    .emit(crate::world::NewEvent::new("github.ci").actor(Some(owner)).payload(payload), None)
                    .await
            }
        };
        let inbox_count = || {
            let pool = &pool;
            async move {
                sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'github.ci'")
                    .bind(agent)
                    .fetch_one(pool)
                    .await
            }
        };

        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "running", "timestamp": 1 })).await?;
        assert_eq!(inbox_count().await?, 1, "first observation wakes and records digest");

        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "running", "timestamp": 2, "delivery_id": "d2" })).await?;
        assert_eq!(inbox_count().await?, 1, "identical state digest is suppressed");
        let listed = store.watches(agent).await?;
        assert_eq!(listed[0].suppressed_count, 1);
        assert!(listed[0].last_suppressed_at.is_some());

        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "green", "timestamp": 3 })).await?;
        assert_eq!(inbox_count().await?, 2, "state change wakes agent");
        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "failed", "conclusion": "failure", "timestamp": 4 })).await?;
        assert_eq!(inbox_count().await?, 3, "error transition wakes agent");
        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "failed", "conclusion": "failure", "timestamp": 5 })).await?;
        assert_eq!(inbox_count().await?, 4, "repeated error transitions still wake agent");

        store.set_subscriptions(agent, &["github.".to_string()], &[]).await?;
        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "green", "timestamp": 6 })).await?;
        emit(json!({ "owner_user_id": owner, "repo": "acme/app", "state": "green", "timestamp": 7 })).await?;
        assert_eq!(inbox_count().await?, 6, "plain non-change-only subscription is preferred over change-only watch");
        Ok(())
    }
}
