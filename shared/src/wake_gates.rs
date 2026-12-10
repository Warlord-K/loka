use anyhow::{bail, Result};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::conditional_schedules::{
    evaluate_condition, evaluate_transition, parse_condition, settle_match, validate_cooldown, CheckOutcome, Condition, NotifyMode,
    SignalState, TransitionInput, TransitionResult,
};
use crate::feeds::{AgentFeed, FeedItem};
use crate::watches::state_digest;
use crate::world::WorldStore;

pub const GATE_COLUMNS: &str =
    "condition, notify_mode, cooldown_minutes, last_signal_state, last_signal_at, last_signal_summary, last_output_hash, events_received, wakes_triggered, last_event_at, last_wake_at";
const TEXT_CHARS: usize = 4000;
const PRIVATE_KEYS: &[&str] = &["owner_user_id", "subscribed", "subject_agent_id", "watch", "notification_id"];

#[derive(Debug, Clone, Default, Serialize, sqlx::FromRow)]
pub struct WakeGateState {
    pub condition: Option<Value>,
    pub notify_mode: String,
    pub cooldown_minutes: Option<i32>,
    pub last_signal_state: String,
    pub last_signal_at: Option<DateTime<Utc>>,
    pub last_signal_summary: Option<String>,
    #[serde(skip)]
    pub last_output_hash: Option<String>,
    pub events_received: i32,
    pub wakes_triggered: i32,
    pub last_event_at: Option<DateTime<Utc>>,
    pub last_wake_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WakeGate {
    pub condition: Condition,
    pub notify_mode: NotifyMode,
    pub cooldown_minutes: Option<i32>,
}

impl WakeGate {
    pub fn parse(condition: Option<&Value>, notify_mode: Option<&str>, cooldown_minutes: Option<i64>) -> Result<Option<WakeGate>> {
        let Some(condition) = parse_condition(condition)? else {
            if notify_mode.is_some() || cooldown_minutes.is_some() {
                bail!("notify_mode and cooldown_minutes need a condition");
            }
            return Ok(None);
        };
        let notify_mode = match notify_mode {
            Some(raw) => NotifyMode::parse(raw)?,
            None => NotifyMode::EveryMatch,
        };
        let cooldown_minutes = match cooldown_minutes {
            Some(m) => validate_cooldown(Some(i32::try_from(m).unwrap_or(i32::MAX)))?,
            None => None,
        };
        Ok(Some(WakeGate { condition, notify_mode, cooldown_minutes }))
    }

    pub fn from_args(args: &Value) -> Result<Option<Option<WakeGate>>> {
        let mode = args.get("notify_mode").and_then(Value::as_str).map(str::trim).filter(|m| !m.is_empty());
        let cooldown = args.get("cooldown_minutes").and_then(Value::as_i64);
        match args.get("condition") {
            None if mode.is_none() && cooldown.is_none() => Ok(None),
            condition => Ok(Some(WakeGate::parse(condition, mode, cooldown)?)),
        }
    }

    pub fn summary(&self) -> String {
        let mut out = format!("wakes when {}", self.condition.summary());
        if self.notify_mode == NotifyMode::OnTransition {
            out.push_str(", only when it starts matching");
        }
        if let Some(m) = self.cooldown_minutes {
            out.push_str(&format!(", at most once every {m} min"));
        }
        out
    }

    pub fn columns(gate: Option<&WakeGate>) -> (Option<Value>, &'static str, Option<i32>) {
        match gate {
            Some(g) => (serde_json::to_value(&g.condition).ok(), g.notify_mode.as_str(), g.cooldown_minutes),
            None => (None, NotifyMode::EveryMatch.as_str(), None),
        }
    }

    fn input<'a>(&'a self, state: &'a WakeGateState, outcome: &'a CheckOutcome, now: DateTime<Utc>) -> TransitionInput<'a> {
        TransitionInput {
            previous_state: SignalState::parse_lossy(Some(&state.last_signal_state)),
            previous_hash: state.last_output_hash.as_deref(),
            last_signal_at: state.last_signal_at,
            condition: &self.condition,
            notify_mode: self.notify_mode,
            notify_recovery: false,
            cooldown_minutes: self.cooldown_minutes,
            now,
            outcome,
        }
    }

    pub fn decide(&self, state: &WakeGateState, outcome: &CheckOutcome, now: DateTime<Utc>) -> TransitionResult {
        evaluate_transition(&self.input(state, outcome, now))
    }

    pub fn decide_batch(&self, state: &WakeGateState, outcomes: &[CheckOutcome], now: DateTime<Utc>) -> (Vec<bool>, Option<TransitionResult>) {
        let matched: Vec<bool> = outcomes.iter().map(|o| evaluate_condition(&self.condition, o, state.last_output_hash.as_deref())).collect();
        let shown = matched.iter().position(|m| *m).or(outcomes.len().checked_sub(1));
        let result = shown.map(|i| settle_match(&self.input(state, &outcomes[i], now), matched[i]));
        (matched, result)
    }
}

impl WakeGateState {
    pub fn gate(&self) -> Option<WakeGate> {
        let condition = serde_json::from_value::<Condition>(self.condition.clone()?).ok()?;
        Some(WakeGate {
            condition,
            notify_mode: NotifyMode::parse(&self.notify_mode).unwrap_or(NotifyMode::EveryMatch),
            cooldown_minutes: self.cooldown_minutes,
        })
    }

    pub fn label(&self) -> String {
        let mut out = match self.gate() {
            Some(gate) => format!("{}; ", gate.summary()),
            None => String::new(),
        };
        out.push_str(&format!(
            "{} event{} received, {} wake{}",
            self.events_received,
            if self.events_received == 1 { "" } else { "s" },
            self.wakes_triggered,
            if self.wakes_triggered == 1 { "" } else { "s" }
        ));
        if let Some(at) = self.last_wake_at {
            out.push_str(&format!(", last wake {}", at.format("%Y-%m-%d %H:%M UTC")));
        }
        out
    }
}

fn text(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).map(str::trim).unwrap_or("")
}

fn clip(s: &str) -> String {
    match s.char_indices().nth(TEXT_CHARS) {
        Some((cut, _)) => s[..cut].to_string(),
        None => s.to_string(),
    }
}

fn joined(parts: &[&str]) -> String {
    clip(&parts.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("\n"))
}

fn slack_mentions(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find("<@") {
        rest = &rest[at + 2..];
        let end = rest.find(['>', '|']).unwrap_or(rest.len());
        let id = &rest[..end];
        if !id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_alphanumeric()) && !out.iter().any(|m| m == id) {
            out.push(id.to_string());
        }
        rest = &rest[end..];
    }
    out
}

fn ci_status(title: &str) -> Option<&'static str> {
    let lower = title.to_ascii_lowercase();
    [("cancel", "cancelled"), ("fail", "failed"), ("succeed", "succeeded"), ("success", "succeeded"), ("pass", "succeeded"), ("skip", "skipped")]
        .into_iter()
        .find(|(word, _)| lower.contains(word))
        .map(|(_, status)| status)
}

pub fn event_fields(event_type: &str, payload: &Value) -> Value {
    let mut fields: Map<String, Value> = payload.as_object().cloned().unwrap_or_default();
    for key in PRIVATE_KEYS {
        fields.remove(*key);
    }
    let source = event_type.split('.').next().unwrap_or(event_type).to_string();
    let get = |k: &str| payload.get(k);
    let body = match source.as_str() {
        "github" => {
            let title = text(get("title"));
            let snippet = text(get("snippet"));
            fields.insert("action".into(), json!(text(get("reason"))));
            fields.insert("author".into(), json!(text(get("actor"))));
            fields.insert("body".into(), json!(snippet));
            if event_type == "github.ci" {
                if let Some(status) = ci_status(title) {
                    fields.insert("ci_status".into(), json!(status));
                }
            }
            joined(&[title, snippet])
        }
        "slack" => {
            let message = text(get("text"));
            let ts = text(get("ts"));
            let thread = text(get("thread_ts"));
            fields.insert("channel".into(), json!(text(get("channel_name"))));
            fields.insert("mentions".into(), json!(slack_mentions(message)));
            fields.insert("is_reply".into(), json!(!thread.is_empty() && thread != ts));
            clip(message)
        }
        _ => {
            let first = ["text", "title", "summary", "message", "name"].into_iter().map(|k| text(get(k))).find(|t| !t.is_empty());
            match first {
                Some(t) => clip(t),
                None => clip(&serde_json::to_string(&Value::Object(fields.clone())).unwrap_or_default()),
            }
        }
    };
    fields.insert("event".into(), json!(event_type));
    fields.insert("source".into(), json!(source));
    fields.insert("text".into(), json!(body));
    Value::Object(fields)
}

pub fn feed_item_fields(feed: &AgentFeed, item: &FeedItem, body: Option<&Value>) -> Value {
    let mut fields = json!({
        "event": crate::feeds::FEED_EVENT,
        "source": feed.source(),
        "feed": feed.name,
        "feed_kind": feed.kind,
        "id": item.id,
        "title": item.title,
        "link": item.link,
        "summary": item.summary,
        "published": item.published,
        "text": joined(&[&item.title, &item.summary, item.link.as_deref().unwrap_or("")]),
    });
    if let Some(body) = body {
        fields["body"] = body.clone();
    }
    fields
}

pub fn outcome_of(event_type: &str, fields: Value) -> CheckOutcome {
    let mut outcome = CheckOutcome::ok(text(fields.get("text")).to_string(), None, None, false);
    outcome.output_hash = state_digest(event_type, &fields);
    outcome.data = Some(fields);
    outcome
}

pub struct GatePass {
    pub woke: bool,
    pub result: Option<TransitionResult>,
}

async fn pass_one(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, sub: Uuid, agent: Uuid, kind: &str, seq: i64, payload: &Value) -> Result<Option<GatePass>> {
    let Some(state) = sqlx::query_as::<_, WakeGateState>(&format!("SELECT {GATE_COLUMNS} FROM agent_subscriptions WHERE id = $1 FOR UPDATE"))
        .bind(sub)
        .fetch_optional(&mut **tx)
        .await?
    else {
        return Ok(None);
    };
    let now = Utc::now();
    let gate = state.gate();
    let outcome = outcome_of(kind, event_fields(kind, payload));
    let result = gate.as_ref().map(|g| g.decide(&state, &outcome, now));
    let woke = result.as_ref().is_none_or(|r| r.action.wakes_agent());
    let matched = result.as_ref().is_none_or(|r| r.matched);
    sqlx::query(
        "UPDATE agent_subscriptions
         SET last_signal_state = COALESCE($2, last_signal_state),
             last_signal_at = CASE WHEN $3 THEN $4 ELSE last_signal_at END,
             last_signal_summary = CASE WHEN $5 THEN $6 ELSE last_signal_summary END,
             last_output_hash = $7,
             events_received = events_received + 1,
             wakes_triggered = wakes_triggered + CASE WHEN $3 THEN 1 ELSE 0 END,
             last_event_at = $4,
             last_wake_at = CASE WHEN $3 THEN $4 ELSE last_wake_at END
         WHERE id = $1",
    )
    .bind(sub)
    .bind(result.as_ref().map(|r| r.next_state.as_str()))
    .bind(woke)
    .bind(now)
    .bind(matched)
    .bind(result.as_ref().map(|r| r.summary.clone()))
    .bind(&outcome.output_hash)
    .execute(&mut **tx)
    .await?;
    if woke {
        let mut payload = payload.clone();
        if let (Some(gate), Some(fields)) = (gate.as_ref(), payload.as_object_mut()) {
            fields.insert("watch_condition".into(), json!(gate.condition.summary()));
        }
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))")
            .bind(agent)
            .bind(seq)
            .execute(&mut **tx)
            .await?;
        sqlx::query(
            "INSERT INTO agent_inbox (agent_id, kind, event_seq, payload)
             SELECT $1, $2, $3, $4
             WHERE NOT EXISTS (SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND event_seq = $3 AND kind = $2)",
        )
        .bind(agent)
        .bind(kind)
        .bind(seq)
        .bind(payload)
        .execute(&mut **tx)
        .await?;
    }
    Ok(Some(GatePass { woke, result }))
}

impl WorldStore {
    pub async fn drain_watch_gate(&self) -> Result<usize> {
        let mut passed = 0;
        loop {
            let mut tx = self.pool().begin().await?;
            let Some((id, sub, agent, kind, seq, payload)) = sqlx::query_as::<_, (i64, Uuid, Uuid, String, i64, Value)>(
                "SELECT id, subscription_id, agent_id, kind, event_seq, payload FROM agent_watch_gate ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED",
            )
            .fetch_optional(&mut *tx)
            .await?
            else {
                return Ok(passed);
            };
            pass_one(&mut tx, sub, agent, &kind, seq, &payload).await?;
            sqlx::query("DELETE FROM agent_watch_gate WHERE id = $1").bind(id).execute(&mut *tx).await?;
            tx.commit().await?;
            passed += 1;
        }
    }

    pub async fn set_watch_gate(&self, agent_id: Uuid, watch_id: Uuid, gate: Option<&WakeGate>) -> Result<bool> {
        let (condition, notify_mode, cooldown) = WakeGate::columns(gate);
        Ok(sqlx::query(
            "UPDATE agent_subscriptions
             SET condition = $3, notify_mode = $4, cooldown_minutes = $5,
                 last_signal_state = 'ok', last_signal_at = NULL, last_output_hash = NULL
             WHERE agent_id = $1 AND id = $2 AND task_id IS NULL AND match <> '{}'::jsonb",
        )
        .bind(agent_id)
        .bind(watch_id)
        .bind(condition)
        .bind(notify_mode)
        .bind(cooldown)
        .execute(self.pool())
        .await?
        .rows_affected()
            > 0)
    }

    pub async fn set_feed_gate(&self, id: Uuid, gate: Option<&WakeGate>) -> Result<Option<AgentFeed>> {
        let (condition, notify_mode, cooldown) = WakeGate::columns(gate);
        Ok(sqlx::query_as::<_, AgentFeed>(&format!(
            "UPDATE agent_feeds
             SET condition = $2, notify_mode = $3, cooldown_minutes = $4,
                 last_signal_state = 'ok', last_signal_at = NULL, last_output_hash = NULL, updated_at = NOW()
             WHERE id = $1 RETURNING {}",
            crate::feeds::FEED_COLUMNS
        ))
        .bind(id)
        .bind(condition)
        .bind(notify_mode)
        .bind(cooldown)
        .fetch_optional(self.pool())
        .await?)
    }
}

pub async fn gate_loop(store: WorldStore, mut wakes: tokio::sync::broadcast::Receiver<crate::world::EventWake>) {
    loop {
        if let Err(e) = store.drain_watch_gate().await {
            tracing::error!(error = %e, "Could not pass watch events through their conditions");
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
        match tokio::time::timeout(std::time::Duration::from_secs(60), wakes.recv()).await {
            Err(_) | Ok(Ok(_)) | Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => {}
            Ok(Err(tokio::sync::broadcast::error::RecvError::Closed)) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gate(condition: Value, mode: Option<&str>, cooldown: Option<i64>) -> WakeGate {
        WakeGate::parse(Some(&condition), mode, cooldown).unwrap().unwrap()
    }

    fn state() -> WakeGateState {
        WakeGateState { notify_mode: "every_match".into(), last_signal_state: "ok".into(), ..Default::default() }
    }

    fn after(state: &mut WakeGateState, result: &TransitionResult, outcome: &CheckOutcome, now: DateTime<Utc>) {
        state.last_signal_state = result.next_state.as_str().into();
        state.last_output_hash = Some(outcome.output_hash.clone());
        if result.action.wakes_agent() {
            state.last_signal_at = Some(now);
        }
    }

    #[test]
    fn github_events_normalize_into_named_fields() {
        let payload = json!({
            "owner_user_id": Uuid::nil(), "notification_id": "9", "repo": "acme/api", "number": 42, "subject_type": "PullRequest",
            "title": "CI workflow run failed for main branch", "reason": "ci_activity", "actor": "octo", "snippet": "build broke",
            "url": "https://github.com/acme/api/pull/42", "branch": "main", "subscribed": true, "watch": { "repo": "acme/api" }
        });
        let fields = event_fields("github.ci", &payload);
        assert_eq!(fields["event"], "github.ci");
        assert_eq!(fields["source"], "github");
        assert_eq!(fields["action"], "ci_activity");
        assert_eq!(fields["author"], "octo");
        assert_eq!(fields["number"], 42);
        assert_eq!(fields["ci_status"], "failed");
        assert_eq!(fields["text"], "CI workflow run failed for main branch\nbuild broke");
        for key in PRIVATE_KEYS {
            assert!(fields.get(*key).is_none(), "{key} stays out of conditions");
        }
    }

    #[test]
    fn slack_events_normalize_mentions_and_replies() {
        let payload = json!({ "kind": "watched", "slack_channel_id": "C1", "channel_name": "incidents", "ts": "2.0", "thread_ts": "1.0", "thread_root": "1.0", "author": "Ana", "text": "<@U123> <@U456|bob> prod is down <@U123>" });
        let fields = event_fields("slack.watched", &payload);
        assert_eq!(fields["channel"], "incidents");
        assert_eq!(fields["mentions"], json!(["U123", "U456"]));
        assert_eq!(fields["is_reply"], true);
        assert_eq!(fields["text"], "<@U123> <@U456|bob> prod is down <@U123>");
    }

    #[test]
    fn other_events_fall_back_to_their_text_or_json() {
        assert_eq!(event_fields("task.finished", &json!({ "title": "Ship it", "status": "done" }))["text"], "Ship it");
        let raw = event_fields("timer.fired", &json!({ "count": 3 }));
        assert_eq!(raw["text"], "{\"count\":3}");
        assert_eq!(raw["source"], "timer");
    }

    #[test]
    fn conditions_match_on_text_and_json_fields() {
        let outcome = outcome_of("github.ci", event_fields("github.ci", &json!({ "repo": "acme/api", "title": "CI workflow run failed for main branch", "reason": "ci_activity" })));
        let check = |c: Value| evaluate_condition(&serde_json::from_value(c).unwrap(), &outcome, None);
        assert!(check(json!({ "type": "starts_with", "value": "CI workflow" })));
        assert!(check(json!({ "type": "regex", "pattern": "failed for (main|release)" })));
        assert!(check(json!({ "type": "json", "path": "$.ci_status", "op": "eq", "value": "failed" })));
        assert!(!check(json!({ "type": "json", "path": "$.repo", "op": "eq", "value": "acme/web" })));
        assert!(check(json!({ "type": "all", "conditions": [
            { "type": "json", "path": "$.source", "op": "eq", "value": "github" },
            { "type": "not", "condition": { "type": "contains", "value": "succeeded" } }
        ] })));
    }

    #[test]
    fn every_match_wakes_each_match_and_cooldown_holds_repeats() {
        let g = gate(json!({ "type": "contains", "value": "down" }), None, Some(30));
        let mut s = state();
        let t0 = Utc::now();
        let hit = outcome_of("slack.watched", event_fields("slack.watched", &json!({ "text": "api down" })));
        let miss = outcome_of("slack.watched", event_fields("slack.watched", &json!({ "text": "all good" })));
        let r = g.decide(&s, &hit, t0);
        assert!(r.matched && r.action.wakes_agent());
        after(&mut s, &r, &hit, t0);
        let r = g.decide(&s, &miss, t0);
        assert!(!r.matched && !r.action.wakes_agent(), "a miss never wakes");
        after(&mut s, &r, &miss, t0);
        let r = g.decide(&s, &hit, t0 + chrono::Duration::minutes(10));
        assert!(r.matched && !r.action.wakes_agent(), "cooldown holds a second match");
        let r = g.decide(&s, &hit, t0 + chrono::Duration::minutes(31));
        assert!(r.action.wakes_agent(), "after the cooldown it wakes again");
    }

    #[test]
    fn on_transition_wakes_once_until_the_condition_stops_matching() {
        let g = gate(json!({ "type": "json", "path": "$.ci_status", "op": "eq", "value": "failed" }), Some("on_transition"), None);
        let mut s = state();
        let now = Utc::now();
        let fail = outcome_of("github.ci", event_fields("github.ci", &json!({ "title": "CI run failed for main branch" })));
        let pass = outcome_of("github.ci", event_fields("github.ci", &json!({ "title": "CI run succeeded for main branch" })));
        let mut wakes = 0;
        for o in [&fail, &fail, &pass, &fail] {
            let r = g.decide(&s, o, now);
            wakes += r.action.wakes_agent() as i32;
            after(&mut s, &r, o, now);
        }
        assert_eq!(wakes, 2, "first failure and the failure after recovery");
    }

    #[test]
    fn feed_batches_keep_only_matching_items() {
        let g = gate(json!({ "type": "contains", "value": "critical", "case_insensitive": true }), None, None);
        let outcomes: Vec<CheckOutcome> = ["CRITICAL disk", "info only", "critical cpu"].iter().map(|t| outcome_of("feed.item", json!({ "text": t }))).collect();
        let (matched, result) = g.decide_batch(&state(), &outcomes, Utc::now());
        assert_eq!(matched, vec![true, false, true]);
        assert!(result.unwrap().action.wakes_agent());
        let (matched, result) = g.decide_batch(&state(), &outcomes[1..2], Utc::now());
        assert_eq!(matched, vec![false]);
        assert!(!result.unwrap().action.wakes_agent());
    }

    #[test]
    fn gates_need_a_valid_condition() {
        assert!(WakeGate::parse(None, None, None).unwrap().is_none(), "no condition keeps the old wake on every event");
        assert!(WakeGate::parse(None, Some("every_match"), None).is_err());
        assert!(WakeGate::parse(Some(&json!({ "type": "regex", "pattern": "(" })), None, None).is_err());
        assert!(WakeGate::parse(Some(&json!({ "type": "non_empty" })), None, Some(0)).is_err());
        assert!(WakeGate::parse(Some(&json!({ "type": "non_empty" })), Some("sometimes"), None).is_err());
        let g = gate(json!({ "type": "non_empty" }), Some("on_transition"), Some(15));
        assert_eq!(g.summary(), "wakes when output is non-empty, only when it starts matching, at most once every 15 min");
    }

    #[tokio::test]
    async fn conditioned_watches_wake_only_on_matching_events() -> Result<()> {
        let Ok(url) = std::env::var("WATCHES_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
            .bind(format!("{}@gate.test", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let slug = format!("g{}", &Uuid::new_v4().simple().to_string()[..10]);
        let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Gate', 'claude', 'opus', $2) RETURNING id")
            .bind(&slug)
            .bind(owner)
            .fetch_one(&pool)
            .await?;
        let repo = format!("acme/{slug}");
        let plain = store.add_watch(agent, "github.", json!({ "repo": repo }), Some(7), None).await?;
        let emit = |title: &str| {
            let store = &store;
            let payload = json!({ "owner_user_id": owner, "repo": repo, "title": title, "reason": "ci_activity" });
            async move { store.emit(crate::world::NewEvent::new("github.ci").actor(Some(owner)).payload(payload), None).await }
        };
        let inbox = || {
            let pool = &pool;
            async move { sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1").bind(agent).fetch_one(pool).await }
        };
        emit("CI run succeeded for main branch").await?;
        assert_eq!(inbox().await?, 1, "a watch with no condition wakes on every event");

        let g = gate(json!({ "type": "json", "path": "$.ci_status", "op": "eq", "value": "failed" }), None, None);
        assert!(store.set_watch_gate(agent, plain.id, Some(&g)).await?);
        emit("CI run succeeded for main branch").await?;
        emit("CI run succeeded for dev branch").await?;
        store.drain_watch_gate().await?;
        assert_eq!(inbox().await?, 1, "events that miss the condition cost no turn");
        emit("CI run failed for main branch").await?;
        store.drain_watch_gate().await?;
        assert_eq!(inbox().await?, 2, "a matching event wakes the agent");
        let woke: Value = sqlx::query_scalar("SELECT payload FROM agent_inbox WHERE agent_id = $1 ORDER BY id DESC LIMIT 1").bind(agent).fetch_one(&pool).await?;
        assert_eq!(woke["watch_condition"], "$.ci_status = \"failed\"");

        let watch = store.watches(agent).await?.into_iter().next().unwrap();
        assert_eq!((watch.gate.events_received, watch.gate.wakes_triggered), (4, 2));
        assert!(watch.gate.last_event_at.is_some() && watch.gate.last_wake_at.is_some());
        assert_eq!(watch.gate.last_signal_state, "triggered");

        let ci = store.add_watch(agent, "github.ci", json!({ "repo": repo }), Some(7), None).await?;
        let failing = gate(json!({ "type": "contains", "value": "failed" }), None, None);
        assert!(store.set_watch_gate(agent, ci.id, Some(&failing)).await?);
        emit("CI run failed for dev branch").await?;
        store.drain_watch_gate().await?;
        assert_eq!(inbox().await?, 3, "two gated watches matching one event wake the agent once");
        let counts: Vec<(i32, i32)> = sqlx::query_as("SELECT events_received, wakes_triggered FROM agent_subscriptions WHERE id = ANY($1) ORDER BY event_type")
            .bind(vec![plain.id, ci.id])
            .fetch_all(&pool)
            .await?;
        assert_eq!(counts, vec![(5, 3), (1, 1)], "every gated watch that matched counts the event");
        emit("CI run succeeded for dev branch").await?;
        store.drain_watch_gate().await?;
        assert_eq!(inbox().await?, 3);
        assert!(store.remove_watch(agent, ci.id).await?);

        assert!(store.set_watch_gate(agent, plain.id, None).await?);
        emit("CI run succeeded for main branch").await?;
        assert_eq!(inbox().await?, 4, "clearing the condition restores every-event wakes");
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_watch_gate WHERE agent_id = $1").bind(agent).fetch_one(&pool).await?;
        assert_eq!(left, 0);
        Ok(())
    }
}
