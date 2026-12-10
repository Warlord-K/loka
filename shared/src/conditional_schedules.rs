use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;

use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Duration, Utc};
use regex_lite::RegexBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::environment;
use crate::feeds::public_ip;
use crate::redaction::Redactor;
use crate::script_schedules::{output_hash, ScriptResult, ScriptSpec, MAX_OUTPUT_BYTES};
use crate::world::{AgentSchedule, NewEvent, WorldStore};

pub const CHECK_RUN_KIND: &str = "check";
pub const KIND_SCRIPT: &str = "script";
pub const KIND_HTTP: &str = "http";
pub const KIND_TOOL: &str = "tool";
pub const SHARED_DEVICE: &str = "Conditional schedules only run on your own device or cloud worker, not a shared device.";

pub const DEFAULT_HTTP_TIMEOUT_SECS: u64 = 30;
pub const MIN_HTTP_TIMEOUT_SECS: u64 = 5;
pub const MAX_HTTP_TIMEOUT_SECS: u64 = 120;
pub const DEFAULT_TOOL_TIMEOUT_SECS: u64 = 60;
pub const MIN_TOOL_TIMEOUT_SECS: u64 = 5;
pub const MAX_TOOL_TIMEOUT_SECS: u64 = 180;
pub const MAX_HTTP_BODY_BYTES: usize = 65_536;
pub const MAX_HTTP_URL_CHARS: usize = 2048;
pub const MAX_HTTP_HEADERS: usize = 32;
pub const MAX_CONDITION_DEPTH: usize = 8;
pub const MAX_CONDITION_NODES: usize = 32;
pub const MAX_REGEX_CHARS: usize = 512;
pub const MAX_REGEX_SIZE_BYTES: usize = 65_536;
pub const MAX_SUMMARY_CHARS: usize = 400;
pub const MAX_COOLDOWN_MINUTES: i32 = 10_080;

fn default_http_method() -> String {
    "GET".to_string()
}

fn default_http_timeout() -> u64 {
    DEFAULT_HTTP_TIMEOUT_SECS
}

fn default_tool_timeout() -> u64 {
    DEFAULT_TOOL_TIMEOUT_SECS
}

fn default_true() -> bool {
    true
}

fn default_empty_object() -> Value {
    json!({})
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotifyMode {
    #[default]
    OnTransition,
    EveryMatch,
}

impl NotifyMode {
    pub fn as_str(self) -> &'static str {
        match self {
            NotifyMode::OnTransition => "on_transition",
            NotifyMode::EveryMatch => "every_match",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "on_transition" | "transition" => Ok(NotifyMode::OnTransition),
            "every_match" | "always" => Ok(NotifyMode::EveryMatch),
            other => bail!("unknown notify_mode {other}; use on_transition or every_match"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignalState {
    #[default]
    Ok,
    Triggered,
    Error,
}

impl SignalState {
    pub fn as_str(self) -> &'static str {
        match self {
            SignalState::Ok => "ok",
            SignalState::Triggered => "triggered",
            SignalState::Error => "error",
        }
    }

    pub fn parse_lossy(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("triggered") => SignalState::Triggered,
            Some("error") => SignalState::Error,
            _ => SignalState::Ok,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpSpec {
    pub url: String,
    #[serde(default = "default_http_method")]
    pub method: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub headers: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default = "default_http_timeout")]
    pub timeout_secs: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

impl HttpSpec {
    pub fn validated(
        url: &str,
        method: Option<&str>,
        headers: BTreeMap<String, String>,
        body: Option<&str>,
        timeout_secs: Option<u64>,
        label: Option<&str>,
        cloud_only: bool,
    ) -> Result<Self> {
        let url = url.trim();
        if url.is_empty() || url.len() > MAX_HTTP_URL_CHARS {
            bail!("http schedule requires a URL up to {MAX_HTTP_URL_CHARS} characters");
        }
        let parsed = check_http_url(url, !cloud_only)?;
        let method = method
            .map(|m| m.trim().to_ascii_uppercase())
            .filter(|m| !m.is_empty())
            .unwrap_or_else(default_http_method);
        if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD") {
            bail!("http method must be GET, POST, PUT, PATCH, DELETE or HEAD");
        }
        if headers.len() > MAX_HTTP_HEADERS {
            bail!("http schedule allows at most {MAX_HTTP_HEADERS} headers");
        }
        let mut clean_headers = BTreeMap::new();
        for (name, value) in headers {
            let name = name.trim();
            if name.is_empty() || name.len() > 128 {
                bail!("http header name is invalid");
            }
            reqwest::header::HeaderName::from_bytes(name.as_bytes())
                .map_err(|_| anyhow!("invalid http header name {name}"))?;
            if value.contains('\r') || value.contains('\n') || value.contains('\0') {
                bail!("http header value for {name} cannot contain line breaks or NUL bytes");
            }
            if value.len() > 4096 {
                bail!("http header value for {name} is too long");
            }
            let _ = secret_refs_in_text(&value)?;
            clean_headers.insert(name.to_string(), value);
        }
        let body = match body {
            Some(text) if text.len() > MAX_HTTP_BODY_BYTES => {
                bail!("http request body must be at most {MAX_HTTP_BODY_BYTES} bytes");
            }
            Some(text) => Some(text.to_string()),
            None => None,
        };
        let timeout_secs = match timeout_secs {
            None => DEFAULT_HTTP_TIMEOUT_SECS,
            Some(secs) if (MIN_HTTP_TIMEOUT_SECS..=MAX_HTTP_TIMEOUT_SECS).contains(&secs) => secs,
            Some(_) => bail!("timeout_secs must be between {MIN_HTTP_TIMEOUT_SECS} and {MAX_HTTP_TIMEOUT_SECS}"),
        };
        let label = label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(120).collect::<String>());
        Ok(Self {
            url: parsed.to_string(),
            method,
            headers: clean_headers,
            body,
            timeout_secs,
            label,
        })
    }

    pub fn secret_names(&self) -> Result<BTreeSet<String>> {
        let mut names = BTreeSet::new();
        for value in self.headers.values() {
            names.extend(secret_refs_in_text(value)?);
        }
        Ok(names)
    }

    pub fn display_label(&self) -> String {
        if let Some(label) = self.label.as_deref().filter(|l| !l.is_empty()) {
            return label.to_string();
        }
        let short_url: String = self.url.chars().take(60).collect();
        format!("{} {short_url}", self.method)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolSpec {
    pub tool_name: String,
    #[serde(default = "default_empty_object")]
    pub tool_args: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_server: Option<String>,
    #[serde(default = "default_tool_timeout")]
    pub timeout_secs: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

impl ToolSpec {
    pub fn validated(
        tool_name: &str,
        tool_args: Option<Value>,
        mcp_server: Option<&str>,
        timeout_secs: Option<u64>,
        label: Option<&str>,
    ) -> Result<Self> {
        let tool_name = tool_name.trim();
        if tool_name.is_empty() || tool_name.len() > 200 {
            bail!("tool schedule requires a tool_name up to 200 characters");
        }
        if tool_name.chars().any(|c| c.is_control() || c.is_whitespace()) {
            bail!("tool_name cannot contain whitespace or control characters");
        }
        let tool_args = match tool_args {
            None | Some(Value::Null) => json!({}),
            Some(v) if v.is_object() => {
                if serde_json::to_string(&v)?.len() > MAX_HTTP_BODY_BYTES {
                    bail!("tool_args is too large");
                }
                v
            }
            Some(_) => bail!("tool_args must be a JSON object"),
        };
        let mcp_server = mcp_server
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.len() > 120 || s.chars().any(|c| c.is_control()) {
                    bail!("mcp_server name is invalid");
                }
                Ok(s.to_string())
            })
            .transpose()?;
        let timeout_secs = match timeout_secs {
            None => DEFAULT_TOOL_TIMEOUT_SECS,
            Some(secs) if (MIN_TOOL_TIMEOUT_SECS..=MAX_TOOL_TIMEOUT_SECS).contains(&secs) => secs,
            Some(_) => bail!("timeout_secs must be between {MIN_TOOL_TIMEOUT_SECS} and {MAX_TOOL_TIMEOUT_SECS}"),
        };
        let label = label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(120).collect::<String>());
        Ok(Self {
            tool_name: tool_name.to_string(),
            tool_args,
            mcp_server,
            timeout_secs,
            label,
        })
    }

    pub fn display_label(&self) -> String {
        if let Some(label) = self.label.as_deref().filter(|l| !l.is_empty()) {
            return label.to_string();
        }
        match self.mcp_server.as_deref() {
            Some(server) if server != "world" => format!("{server}:{}", self.tool_name),
            _ => self.tool_name.clone(),
        }
    }

    pub fn is_world_tool(&self) -> bool {
        self.mcp_server.as_deref().is_none_or(|s| s == "world")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum CheckConfig {
    Http(HttpSpec),
    Tool(ToolSpec),
}

impl CheckConfig {
    pub fn kind(&self) -> &'static str {
        match self {
            CheckConfig::Http(_) => KIND_HTTP,
            CheckConfig::Tool(_) => KIND_TOOL,
        }
    }

    pub fn timeout_secs(&self) -> u64 {
        match self {
            CheckConfig::Http(spec) => spec.timeout_secs,
            CheckConfig::Tool(spec) => spec.timeout_secs,
        }
    }

    pub fn display_label(&self) -> String {
        match self {
            CheckConfig::Http(spec) => spec.display_label(),
            CheckConfig::Tool(spec) => spec.display_label(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JsonOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    NotContains,
    Exists,
    Empty,
    NonEmpty,
    Matches,
    StartsWith,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Condition {
    OnChange,
    NonEmpty,
    StartsWith {
        value: String,
        #[serde(default)]
        case_insensitive: bool,
        #[serde(default = "default_true")]
        trim: bool,
    },
    Contains {
        value: String,
        #[serde(default)]
        case_insensitive: bool,
    },
    Regex {
        pattern: String,
        #[serde(default)]
        case_insensitive: bool,
    },
    Json {
        path: String,
        op: JsonOp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<Value>,
    },
    StatusCode {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        op: Option<CompareOp>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<u16>,
    },
    NonZeroExit,
    All {
        conditions: Vec<Condition>,
    },
    Any {
        conditions: Vec<Condition>,
    },
    Not {
        condition: Box<Condition>,
    },
}

impl Condition {
    pub fn validate(&self) -> Result<()> {
        let mut nodes = 0usize;
        self.validate_node(0, &mut nodes)
    }

    fn validate_node(&self, depth: usize, nodes: &mut usize) -> Result<()> {
        if depth > MAX_CONDITION_DEPTH {
            bail!("condition nesting depth exceeds {MAX_CONDITION_DEPTH}");
        }
        *nodes += 1;
        if *nodes > MAX_CONDITION_NODES {
            bail!("condition has more than {MAX_CONDITION_NODES} predicates");
        }
        match self {
            Condition::OnChange | Condition::NonEmpty | Condition::NonZeroExit => Ok(()),
            Condition::StartsWith { value, .. } | Condition::Contains { value, .. } => {
                if value.is_empty() || value.len() > 512 {
                    bail!("text condition value must be 1 to 512 bytes");
                }
                Ok(())
            }
            Condition::Regex { pattern, case_insensitive } => {
                compile_regex(pattern, *case_insensitive)?;
                Ok(())
            }
            Condition::Json { path, op, value } => {
                let segments = parse_json_path(path)?;
                if segments.is_empty() {
                    bail!("json condition path is empty");
                }
                match op {
                    JsonOp::Exists | JsonOp::Empty | JsonOp::NonEmpty => Ok(()),
                    JsonOp::Matches => {
                        let pat = value
                            .as_ref()
                            .and_then(Value::as_str)
                            .ok_or_else(|| anyhow!("json matches operator requires a string regex value"))?;
                        compile_regex(pat, false)?;
                        Ok(())
                    }
                    JsonOp::Eq
                    | JsonOp::Ne
                    | JsonOp::Gt
                    | JsonOp::Gte
                    | JsonOp::Lt
                    | JsonOp::Lte
                    | JsonOp::Contains
                    | JsonOp::NotContains
                    | JsonOp::StartsWith => {
                        if value.is_none() {
                            bail!("json operator {op:?} requires a comparison value");
                        }
                        Ok(())
                    }
                }
            }
            Condition::StatusCode { op, value, min, max } => {
                if value.is_none() && min.is_none() && max.is_none() {
                    bail!("status_code condition requires value or min/max range");
                }
                if value.is_some() && (min.is_some() || max.is_some()) {
                    bail!("status_code condition takes either value or min/max, not both");
                }
                if let (Some(lo), Some(hi)) = (min, max) {
                    if lo > hi {
                        bail!("status_code min cannot be greater than max");
                    }
                }
                if op.is_some() && value.is_none() {
                    bail!("status_code op requires value");
                }
                Ok(())
            }
            Condition::All { conditions } | Condition::Any { conditions } => {
                if conditions.is_empty() {
                    bail!("all/any combinator must include at least one condition");
                }
                for child in conditions {
                    child.validate_node(depth + 1, nodes)?;
                }
                Ok(())
            }
            Condition::Not { condition } => condition.validate_node(depth + 1, nodes),
        }
    }

    pub fn default_for(kind: &str) -> Self {
        match kind {
            KIND_HTTP => Condition::Any {
                conditions: vec![
                    Condition::StatusCode { op: Some(CompareOp::Gte), value: Some(400), min: None, max: None },
                    Condition::OnChange,
                ],
            },
            KIND_TOOL => Condition::OnChange,
            _ => Condition::Any {
                conditions: vec![Condition::NonZeroExit, Condition::OnChange],
            },
        }
    }

    pub fn summary(&self) -> String {
        match self {
            Condition::OnChange => "output changes".into(),
            Condition::NonEmpty => "output is non-empty".into(),
            Condition::StartsWith { value, .. } => format!("starts with \"{value}\""),
            Condition::Contains { value, .. } => format!("contains \"{value}\""),
            Condition::Regex { pattern, .. } => format!("matches /{pattern}/"),
            Condition::Json { path, op, value } => {
                let op_label = match op {
                    JsonOp::Eq => "=",
                    JsonOp::Ne => "!=",
                    JsonOp::Gt => ">",
                    JsonOp::Gte => ">=",
                    JsonOp::Lt => "<",
                    JsonOp::Lte => "<=",
                    JsonOp::Contains => "contains",
                    JsonOp::NotContains => "does not contain",
                    JsonOp::Exists => "exists",
                    JsonOp::Empty => "is empty",
                    JsonOp::NonEmpty => "is non-empty",
                    JsonOp::Matches => "matches",
                    JsonOp::StartsWith => "starts with",
                };
                match value {
                    Some(v) => format!("{path} {op_label} {v}"),
                    None => format!("{path} {op_label}"),
                }
            }
            Condition::StatusCode { op, value, min, max } => {
                if let Some(code) = value {
                    let sym = match op.unwrap_or(CompareOp::Eq) {
                        CompareOp::Eq => "=",
                        CompareOp::Ne => "!=",
                        CompareOp::Gt => ">",
                        CompareOp::Gte => ">=",
                        CompareOp::Lt => "<",
                        CompareOp::Lte => "<=",
                    };
                    format!("HTTP status {sym} {code}")
                } else {
                    format!("HTTP status {}..={}", min.unwrap_or(100), max.unwrap_or(599))
                }
            }
            Condition::NonZeroExit => "exit code != 0".into(),
            Condition::All { conditions } => conditions.iter().map(Condition::summary).collect::<Vec<_>>().join(" AND "),
            Condition::Any { conditions } => conditions.iter().map(Condition::summary).collect::<Vec<_>>().join(" OR "),
            Condition::Not { condition } => format!("NOT ({})", condition.summary()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckOutcome {
    pub ok: bool,
    pub output: String,
    pub output_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_code: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub timed_out: bool,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl CheckOutcome {
    pub fn ok(output: String, status_code: Option<u16>, exit_code: Option<i32>, truncated: bool) -> Self {
        let output_hash = output_hash(&output);
        Self {
            ok: true,
            output,
            output_hash,
            status_code,
            exit_code,
            timed_out: false,
            truncated,
            error: None,
            data: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            output: String::new(),
            output_hash: output_hash(""),
            status_code: None,
            exit_code: None,
            timed_out: false,
            truncated: false,
            error: Some(message.into()),
            data: None,
        }
    }

    pub fn from_script(result: &ScriptResult) -> Self {
        Self {
            ok: !result.timed_out && result.error.is_none(),
            output: result.output.clone(),
            output_hash: result.output_hash.clone(),
            status_code: None,
            exit_code: Some(result.exit_code),
            timed_out: result.timed_out,
            truncated: result.truncated,
            error: result.error.clone(),
            data: None,
        }
    }

    pub fn from_output(raw: &str) -> Option<Self> {
        serde_json::from_str(raw).ok()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CheckJob {
    pub schedule_id: Uuid,
    pub kind: String,
    pub config: CheckConfig,
    #[serde(default)]
    pub is_cloud: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub resolved_headers: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_definition: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub redact_secrets: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionAction {
    Silent,
    Triggered,
    Recovered,
    Failed,
}

impl TransitionAction {
    pub fn wakes_agent(self) -> bool {
        !matches!(self, TransitionAction::Silent)
    }

    pub fn event(self) -> &'static str {
        match self {
            TransitionAction::Silent => "schedule.checked",
            TransitionAction::Triggered => "schedule.triggered",
            TransitionAction::Recovered => "schedule.recovered",
            TransitionAction::Failed => "schedule.failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransitionResult {
    pub next_state: SignalState,
    pub action: TransitionAction,
    pub matched: bool,
    pub summary: String,
}

#[derive(Debug, Clone)]
pub struct TransitionInput<'a> {
    pub previous_state: SignalState,
    pub previous_hash: Option<&'a str>,
    pub last_signal_at: Option<DateTime<Utc>>,
    pub condition: &'a Condition,
    pub notify_mode: NotifyMode,
    pub notify_recovery: bool,
    pub cooldown_minutes: Option<i32>,
    pub now: DateTime<Utc>,
    pub outcome: &'a CheckOutcome,
}

pub fn cooldown_elapsed(last_signal_at: Option<DateTime<Utc>>, cooldown_minutes: Option<i32>, now: DateTime<Utc>) -> bool {
    let Some(minutes) = cooldown_minutes else {
        return false;
    };
    match last_signal_at {
        None => true,
        Some(at) => now.signed_duration_since(at) >= Duration::minutes(i64::from(minutes)),
    }
}

pub fn evaluate_transition(input: &TransitionInput<'_>) -> TransitionResult {
    let outcome = input.outcome;
    let is_exec_error = !outcome.ok || outcome.timed_out || outcome.error.is_some();
    if is_exec_error {
        let summary = compact_summary(
            outcome.error.as_deref().unwrap_or(&outcome.output),
            outcome.status_code,
            outcome.exit_code,
            true,
        );
        let wake = match input.notify_mode {
            NotifyMode::EveryMatch => {
                input.cooldown_minutes.is_none()
                    || cooldown_elapsed(input.last_signal_at, input.cooldown_minutes, input.now)
            }
            NotifyMode::OnTransition => {
                input.previous_state != SignalState::Error
                    || cooldown_elapsed(input.last_signal_at, input.cooldown_minutes, input.now)
            }
        };
        return TransitionResult {
            next_state: SignalState::Error,
            action: if wake { TransitionAction::Failed } else { TransitionAction::Silent },
            matched: false,
            summary,
        };
    }

    let matched = evaluate_condition(input.condition, outcome, input.previous_hash);
    settle_match(input, matched)
}

pub fn settle_match(input: &TransitionInput<'_>, matched: bool) -> TransitionResult {
    let outcome = input.outcome;
    let summary = compact_summary(&outcome.output, outcome.status_code, outcome.exit_code, false);

    if matched {
        let wake = match input.notify_mode {
            NotifyMode::EveryMatch => {
                input.cooldown_minutes.is_none()
                    || cooldown_elapsed(input.last_signal_at, input.cooldown_minutes, input.now)
            }
            NotifyMode::OnTransition => {
                input.previous_state != SignalState::Triggered
                    || cooldown_elapsed(input.last_signal_at, input.cooldown_minutes, input.now)
            }
        };
        TransitionResult {
            next_state: SignalState::Triggered,
            action: if wake { TransitionAction::Triggered } else { TransitionAction::Silent },
            matched: true,
            summary,
        }
    } else {
        let recovered = input.notify_recovery
            && matches!(input.previous_state, SignalState::Triggered | SignalState::Error);
        TransitionResult {
            next_state: SignalState::Ok,
            action: if recovered { TransitionAction::Recovered } else { TransitionAction::Silent },
            matched: false,
            summary,
        }
    }
}

pub fn evaluate_condition(condition: &Condition, outcome: &CheckOutcome, previous_hash: Option<&str>) -> bool {
    match condition {
        Condition::OnChange => match previous_hash {
            None => false,
            Some(prev) => prev != outcome.output_hash,
        },
        Condition::NonEmpty => is_non_empty_output(&outcome.output),
        Condition::StartsWith { value, case_insensitive, trim } => {
            let text = if *trim { outcome.output.trim_start() } else { outcome.output.as_str() };
            if *case_insensitive {
                text.to_ascii_lowercase().starts_with(&value.to_ascii_lowercase())
            } else {
                text.starts_with(value.as_str())
            }
        }
        Condition::Contains { value, case_insensitive } => {
            if *case_insensitive {
                outcome.output.to_ascii_lowercase().contains(&value.to_ascii_lowercase())
            } else {
                outcome.output.contains(value.as_str())
            }
        }
        Condition::Regex { pattern, case_insensitive } => {
            compile_regex(pattern, *case_insensitive).is_ok_and(|re| re.is_match(&outcome.output))
        }
        Condition::Json { path, op, value } => {
            let parsed = match &outcome.data {
                Some(data) => std::borrow::Cow::Borrowed(data),
                None => match serde_json::from_str::<Value>(outcome.output.trim()) {
                    Ok(parsed) => std::borrow::Cow::Owned(parsed),
                    Err(_) => return matches!(op, JsonOp::Empty),
                },
            };
            let Ok(segments) = parse_json_path(path) else {
                return false;
            };
            let extracted = extract_json_values(&parsed, &segments);
            evaluate_json_op(&extracted, *op, value.as_ref())
        }
        Condition::StatusCode { op, value, min, max } => {
            let Some(code) = outcome.status_code else {
                return false;
            };
            if let Some(target) = value {
                compare_u16(code, op.unwrap_or(CompareOp::Eq), *target)
            } else {
                let lo = min.unwrap_or(100);
                let hi = max.unwrap_or(599);
                code >= lo && code <= hi
            }
        }
        Condition::NonZeroExit => outcome.exit_code.is_some_and(|code| code != 0),
        Condition::All { conditions } => conditions.iter().all(|c| evaluate_condition(c, outcome, previous_hash)),
        Condition::Any { conditions } => conditions.iter().any(|c| evaluate_condition(c, outcome, previous_hash)),
        Condition::Not { condition } => !evaluate_condition(condition, outcome, previous_hash),
    }
}

fn is_non_empty_output(output: &str) -> bool {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
        return !json_value_empty(&parsed);
    }
    true
}

fn json_value_empty(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => s.trim().is_empty(),
        Value::Array(arr) => arr.is_empty(),
        Value::Object(map) => map.is_empty(),
        Value::Bool(_) | Value::Number(_) => false,
    }
}

fn compare_u16(left: u16, op: CompareOp, right: u16) -> bool {
    match op {
        CompareOp::Eq => left == right,
        CompareOp::Ne => left != right,
        CompareOp::Gt => left > right,
        CompareOp::Gte => left >= right,
        CompareOp::Lt => left < right,
        CompareOp::Lte => left <= right,
    }
}

fn compile_regex(pattern: &str, case_insensitive: bool) -> Result<regex_lite::Regex> {
    if pattern.is_empty() || pattern.len() > MAX_REGEX_CHARS {
        bail!("regex pattern must be 1 to {MAX_REGEX_CHARS} bytes");
    }
    RegexBuilder::new(pattern)
        .case_insensitive(case_insensitive)
        .size_limit(MAX_REGEX_SIZE_BYTES)
        .build()
        .map_err(|e| anyhow!("invalid regex: {e}"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PathSegment {
    Field(String),
    Index(usize),
    Wildcard,
    Length,
}

fn parse_json_path(raw: &str) -> Result<Vec<PathSegment>> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 256 {
        bail!("json path must be 1 to 256 characters");
    }
    let rest = raw.strip_prefix("$.").or_else(|| raw.strip_prefix('$')).unwrap_or(raw);
    if rest.is_empty() {
        return Ok(vec![]);
    }
    let bytes = rest.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        match bytes[i] {
            b'.' => {
                i += 1;
            }
            b'[' => {
                i += 1;
                let start = i;
                while i < bytes.len() && bytes[i] != b']' {
                    i += 1;
                }
                if i >= bytes.len() {
                    bail!("unclosed '[' in json path {raw}");
                }
                let inside = rest[start..i].trim();
                i += 1;
                if inside == "*" {
                    out.push(PathSegment::Wildcard);
                } else if let Ok(idx) = inside.parse::<usize>() {
                    out.push(PathSegment::Index(idx));
                } else {
                    let unquoted = inside
                        .strip_prefix('\'')
                        .and_then(|s| s.strip_suffix('\''))
                        .or_else(|| inside.strip_prefix('"').and_then(|s| s.strip_suffix('"')))
                        .ok_or_else(|| anyhow!("invalid bracket segment [{inside}] in json path"))?;
                    if unquoted.is_empty() {
                        bail!("empty bracket field in json path");
                    }
                    out.push(PathSegment::Field(unquoted.to_string()));
                }
            }
            _ => {
                let start = i;
                while i < bytes.len() && bytes[i] != b'.' && bytes[i] != b'[' {
                    i += 1;
                }
                let token = rest[start..i].trim();
                if token.is_empty() {
                    bail!("empty segment in json path {raw}");
                }
                if token == "*" {
                    out.push(PathSegment::Wildcard);
                } else if token == "length" {
                    out.push(PathSegment::Length);
                } else {
                    out.push(PathSegment::Field(token.to_string()));
                }
            }
        }
    }
    Ok(out)
}

fn extract_json_values(root: &Value, segments: &[PathSegment]) -> Vec<Value> {
    let mut current: Vec<Value> = vec![root.clone()];
    for seg in segments {
        let mut next = Vec::new();
        for val in current {
            match seg {
                PathSegment::Field(name) => {
                    if let Some(child) = val.as_object().and_then(|m| m.get(name)) {
                        next.push(child.clone());
                    }
                }
                PathSegment::Index(idx) => {
                    if let Some(child) = val.as_array().and_then(|a| a.get(*idx)) {
                        next.push(child.clone());
                    }
                }
                PathSegment::Wildcard => match val {
                    Value::Array(items) => next.extend(items),
                    Value::Object(map) => next.extend(map.into_values()),
                    _ => {}
                },
                PathSegment::Length => {
                    if let Some(child) = val.as_object().and_then(|m| m.get("length")) {
                        next.push(child.clone());
                    } else {
                        match val {
                            Value::Array(a) => next.push(json!(a.len())),
                            Value::Object(m) => next.push(json!(m.len())),
                            Value::String(s) => next.push(json!(s.chars().count())),
                            _ => {}
                        }
                    }
                }
            }
        }
        current = next;
        if current.is_empty() {
            break;
        }
    }
    current
}

fn evaluate_json_op(values: &[Value], op: JsonOp, expected: Option<&Value>) -> bool {
    match op {
        JsonOp::Exists => values.iter().any(|v| !v.is_null()),
        JsonOp::Empty => values.is_empty() || values.iter().all(json_value_empty),
        JsonOp::NonEmpty => values.iter().any(|v| !json_value_empty(v)),
        JsonOp::Eq => expected.is_some_and(|exp| values.iter().any(|v| json_eq(v, exp))),
        JsonOp::Ne => expected.is_some_and(|exp| values.iter().any(|v| !json_eq(v, exp))),
        JsonOp::Gt => expected.and_then(json_num).is_some_and(|exp| values.iter().any(|v| json_num(v).is_some_and(|n| n > exp))),
        JsonOp::Gte => expected.and_then(json_num).is_some_and(|exp| values.iter().any(|v| json_num(v).is_some_and(|n| n >= exp))),
        JsonOp::Lt => expected.and_then(json_num).is_some_and(|exp| values.iter().any(|v| json_num(v).is_some_and(|n| n < exp))),
        JsonOp::Lte => expected.and_then(json_num).is_some_and(|exp| values.iter().any(|v| json_num(v).is_some_and(|n| n <= exp))),
        JsonOp::Contains => expected.is_some_and(|exp| values.iter().any(|v| json_contains(v, exp))),
        JsonOp::NotContains => expected.is_some_and(|exp| !values.is_empty() && values.iter().all(|v| !json_contains(v, exp))),
        JsonOp::Matches => expected
            .and_then(Value::as_str)
            .and_then(|pat| compile_regex(pat, false).ok())
            .is_some_and(|re| values.iter().any(|v| json_as_text(v).is_some_and(|t| re.is_match(&t)))),
        JsonOp::StartsWith => expected
            .and_then(Value::as_str)
            .is_some_and(|prefix| values.iter().any(|v| json_as_text(v).is_some_and(|t| t.trim_start().starts_with(prefix)))),
    }
}

fn json_num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
}

fn json_eq(a: &Value, b: &Value) -> bool {
    if a == b {
        return true;
    }
    if let (Some(na), Some(nb)) = (a.as_f64(), b.as_f64()) {
        return (na - nb).abs() < f64::EPSILON;
    }
    false
}

fn json_as_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn json_contains(val: &Value, expected: &Value) -> bool {
    match (val, expected) {
        (Value::String(hay), Value::String(needle)) => hay.contains(needle.as_str()),
        (Value::Array(items), needle) => items.iter().any(|item| json_eq(item, needle)),
        (Value::Object(map), Value::String(key)) => map.contains_key(key),
        _ => false,
    }
}

pub fn is_metadata_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4.is_link_local();
            }
            let seg = v6.segments();
            (seg[0] & 0xffc0) == 0xfe80 || (seg[0] == 0xfd00 && seg[1..4] == [0x0ec2, 0, 0])
        }
    }
}

pub fn host_is_cloud_safe(url: &reqwest::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => public_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => public_ip(IpAddr::V6(ip)),
        Some(url::Host::Domain(d)) => {
            let lower = d.to_ascii_lowercase();
            let clean = lower.trim_end_matches('.');
            !matches!(clean, "localhost" | "metadata.google.internal" | "metadata")
                && !clean.ends_with(".localhost")
                && !clean.ends_with(".internal")
                && !clean.ends_with(".local")
                && !clean.ends_with(".home.arpa")
        }
        None => false,
    }
}

pub fn host_is_device_safe(url: &reqwest::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => !is_metadata_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => !is_metadata_ip(IpAddr::V6(ip)),
        Some(url::Host::Domain(d)) => {
            let lower = d.to_ascii_lowercase();
            let clean = lower.trim_end_matches('.');
            !matches!(clean, "metadata.google.internal" | "metadata")
        }
        None => false,
    }
}

pub fn check_http_url(raw: &str, allow_private: bool) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|e| anyhow!("{raw:?} is not a valid URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        bail!("only http or https URLs are allowed");
    }
    if !url.username().is_empty() || url.password().is_some() {
        bail!("URLs with embedded credentials are not allowed; use headers with ${{secret:KEY}}");
    }
    if allow_private {
        if !host_is_device_safe(&url) {
            bail!("cloud metadata addresses are blocked");
        }
    } else if !host_is_cloud_safe(&url) {
        bail!("cloud HTTP checks cannot reach loopback, private, link-local or internal addresses");
    }
    Ok(url)
}

pub fn secret_refs_in_text(mut text: &str) -> Result<BTreeSet<String>> {
    let mut names = BTreeSet::new();
    while let Some(start) = text.find("${secret:") {
        let rest = &text[start + 9..];
        let end = rest
            .find('}')
            .ok_or_else(|| anyhow!("unclosed ${{secret:...}} reference"))?;
        let name = &rest[..end];
        if !environment::valid_name(name) {
            bail!("invalid secret key name {name}");
        }
        names.insert(name.to_string());
        text = &rest[end + 1..];
    }
    Ok(names)
}

pub fn resolve_headers(
    headers: &BTreeMap<String, String>,
    environment: &BTreeMap<String, String>,
) -> Result<(BTreeMap<String, String>, Vec<String>)> {
    let mut resolved = BTreeMap::new();
    let mut secrets = Vec::new();
    for (key, template) in headers {
        let mut out = String::with_capacity(template.len());
        let mut rest = template.as_str();
        while let Some(start) = rest.find("${secret:") {
            out.push_str(&rest[..start]);
            let after = &rest[start + 9..];
            let end = after
                .find('}')
                .ok_or_else(|| anyhow!("unclosed ${{secret:...}} reference in header {key}"))?;
            let name = &after[..end];
            if !environment::valid_name(name) {
                bail!("invalid secret key name {name} in header {key}");
            }
            let val = environment
                .get(name)
                .ok_or_else(|| anyhow!("secret key {name} is not granted to this agent"))?;
            if val.contains('\r') || val.contains('\n') || val.contains('\0') {
                bail!("secret key {name} contains invalid header characters");
            }
            out.push_str(val);
            if !val.is_empty() {
                secrets.push(val.clone());
            }
            rest = &after[end + 1..];
        }
        out.push_str(rest);
        resolved.insert(key.clone(), out);
    }
    Ok((resolved, secrets))
}

pub fn redact_text(text: &str, secrets: &[String]) -> String {
    if secrets.is_empty() {
        return text.to_string();
    }
    Redactor::new(secrets.to_vec()).redact(text)
}

pub fn compact_summary(text: &str, status_code: Option<u16>, exit_code: Option<i32>, is_error: bool) -> String {
    let flat = crate::outside::one_line(text, MAX_SUMMARY_CHARS);
    let prefix = match (status_code, exit_code) {
        (Some(code), _) => format!("HTTP {code}"),
        (None, Some(code)) if code != 0 || is_error => format!("exit {code}"),
        _ => String::new(),
    };
    match (prefix.is_empty(), flat.is_empty()) {
        (true, true) => if is_error { "check failed".into() } else { "ok".into() },
        (true, false) => flat,
        (false, true) => prefix,
        (false, false) => {
            let combined = format!("{prefix}: {flat}");
            combined.chars().take(MAX_SUMMARY_CHARS).collect()
        }
    }
}

pub fn parse_condition(raw: Option<&Value>) -> Result<Option<Condition>> {
    let Some(val) = raw.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let cond: Condition = serde_json::from_value(val.clone())
        .map_err(|e| anyhow!("invalid condition: {e}"))?;
    cond.validate()?;
    Ok(Some(cond))
}

pub fn effective_condition(schedule: &AgentSchedule) -> Condition {
    schedule
        .condition
        .as_ref()
        .and_then(|v| serde_json::from_value::<Condition>(v.clone()).ok())
        .unwrap_or_else(|| Condition::default_for(&schedule.kind))
}

pub fn validate_cooldown(cooldown_minutes: Option<i32>) -> Result<Option<i32>> {
    match cooldown_minutes {
        None => Ok(None),
        Some(m) if (1..=MAX_COOLDOWN_MINUTES).contains(&m) => Ok(Some(m)),
        Some(_) => bail!("cooldown_minutes must be between 1 and {MAX_COOLDOWN_MINUTES}"),
    }
}

pub fn truncate_output(text: &str) -> (String, bool) {
    if text.len() <= MAX_OUTPUT_BYTES {
        return (text.to_string(), false);
    }
    let mut end = MAX_OUTPUT_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_string(), true)
}

pub fn schedule_uses_cloud_ssrf(runner_platform: Option<&str>) -> bool {
    runner_platform != Some("macos")
}

pub fn check_tool_approval(approval_mode: &str, spec: &ToolSpec) -> Result<()> {
    if approval_mode == "read_only" && !spec.is_world_tool() {
        bail!("read_only agents cannot schedule external MCP server tools unattended; switch approval mode or use a read-only Loka tool, HTTP or script check");
    }
    Ok(())
}

pub struct NewConditionalSchedule<'a> {
    pub user_id: Uuid,
    pub agent_id: Uuid,
    pub name: &'a str,
    pub prompt: &'a str,
    pub cron_expression: Option<&'a str>,
    pub run_at: Option<DateTime<Utc>>,
    pub kind: &'a str,
    pub script: Option<&'a ScriptSpec>,
    pub check_config: Option<&'a CheckConfig>,
    pub condition: Option<&'a Condition>,
    pub notify_mode: NotifyMode,
    pub notify_recovery: bool,
    pub cooldown_minutes: Option<i32>,
}

pub struct ConditionalSchedulePatch<'a> {
    pub prompt: Option<&'a str>,
    pub cron_expression: Option<&'a str>,
    pub condition: Option<Option<&'a Condition>>,
    pub notify_mode: Option<NotifyMode>,
    pub notify_recovery: Option<bool>,
    pub cooldown_minutes: Option<Option<i32>>,
    pub check_config: Option<&'a CheckConfig>,
    pub script: Option<&'a ScriptSpec>,
}

impl WorldStore {
    pub async fn agent_is_cloud_http(&self, runner_id: Option<Uuid>) -> Result<bool> {
        let Some(rid) = runner_id else {
            return Ok(true);
        };
        let platform: Option<String> = sqlx::query_scalar("SELECT platform FROM world_runners WHERE id = $1")
            .bind(rid)
            .fetch_optional(self.pool())
            .await?;
        Ok(schedule_uses_cloud_ssrf(platform.as_deref()))
    }

    pub async fn create_conditional_schedule(&self, input: NewConditionalSchedule<'_>) -> Result<AgentSchedule> {
        if input.cron_expression.is_none() && input.run_at.is_none() {
            bail!("conditional schedule needs cron_expression or run_at");
        }
        let cooldown = validate_cooldown(input.cooldown_minutes)?;
        if let Some(cond) = input.condition {
            cond.validate()?;
        }
        let (script_json, config_json) = match input.kind {
            KIND_SCRIPT => {
                let spec = input.script.ok_or_else(|| anyhow!("script schedule needs command spec"))?;
                (Some(serde_json::to_value(spec)?), None)
            }
            KIND_HTTP | KIND_TOOL => {
                let cfg = input.check_config.ok_or_else(|| anyhow!("{0} schedule needs check_config", input.kind))?;
                if cfg.kind() != input.kind {
                    bail!("check_config source does not match schedule kind {}", input.kind);
                }
                (None, Some(serde_json::to_value(cfg)?))
            }
            other => bail!("unsupported conditional schedule kind {other}"),
        };
        let cond_json = input.condition.map(serde_json::to_value).transpose()?;
        let prompt = if input.prompt.trim().is_empty() {
            format!("Conditional schedule \"{}\" triggered.", input.name.trim())
        } else {
            input.prompt.trim().to_string()
        };
        Ok(sqlx::query_as::<_, AgentSchedule>(
            "INSERT INTO schedules (
               user_id, agent_id, name, prompt, cron_expression, run_at, next_run_at, enabled,
               kind, script, check_config, condition, notify_mode, notify_recovery, cooldown_minutes
             )
             VALUES ($1, $2, $3, $4, $5, $6, $6, TRUE, $7, $8, $9, $10, $11, $12, $13)
             RETURNING id, agent_id, name, prompt, cron_expression, run_at, next_run_at, enabled, kind, task_id, expires_at,
                       action, on_event, fired, outcome, run_id, script, last_output_hash, consecutive_unchanged,
                       check_config, condition, notify_mode, notify_recovery, cooldown_minutes,
                       last_checked_at, last_signal_state, last_signal_at, last_signal_summary, checks_run, wakes_triggered",
        )
        .bind(input.user_id)
        .bind(input.agent_id)
        .bind(input.name.trim())
        .bind(&prompt)
        .bind(input.cron_expression)
        .bind(input.run_at)
        .bind(input.kind)
        .bind(script_json)
        .bind(config_json)
        .bind(cond_json)
        .bind(input.notify_mode.as_str())
        .bind(input.notify_recovery)
        .bind(cooldown)
        .fetch_one(self.pool())
        .await?)
    }

    pub async fn update_conditional_schedule(
        &self,
        agent_id: Uuid,
        id: Uuid,
        patch: ConditionalSchedulePatch<'_>,
    ) -> Result<bool> {
        let mut tx = self.pool().begin().await?;
        let existing = sqlx::query_as::<_, AgentSchedule>(
            "SELECT id, agent_id, name, prompt, cron_expression, run_at, next_run_at, enabled, kind, task_id, expires_at,
                    action, on_event, fired, outcome, run_id, script, last_output_hash, consecutive_unchanged,
                    check_config, condition, notify_mode, notify_recovery, cooldown_minutes,
                    last_checked_at, last_signal_state, last_signal_at, last_signal_summary, checks_run, wakes_triggered
             FROM schedules
             WHERE id = $2 AND agent_id = $1 AND kind <> 'action'
             FOR UPDATE",
        )
        .bind(agent_id)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(existing) = existing else {
            return Ok(false);
        };
        let next_condition = match patch.condition {
            None => existing.condition.clone(),
            Some(None) => None,
            Some(Some(cond)) => {
                cond.validate()?;
                Some(serde_json::to_value(cond)?)
            }
        };
        let next_cooldown = match patch.cooldown_minutes {
            None => existing.cooldown_minutes,
            Some(val) => validate_cooldown(val)?,
        };
        let next_script = match patch.script {
            Some(spec) if existing.kind == KIND_SCRIPT => Some(serde_json::to_value(spec)?),
            Some(_) => bail!("cannot set script spec on a {} schedule", existing.kind),
            None => existing.script.clone(),
        };
        let next_config = match patch.check_config {
            Some(cfg) if cfg.kind() == existing.kind => Some(serde_json::to_value(cfg)?),
            Some(cfg) => bail!("cannot set {} check_config on a {} schedule", cfg.kind(), existing.kind),
            None => existing.check_config.clone(),
        };
        let next_notify_mode = patch
            .notify_mode
            .map(|m| m.as_str().to_string())
            .unwrap_or_else(|| existing.notify_mode.clone());
        let next_notify_recovery = patch.notify_recovery.unwrap_or(existing.notify_recovery);
        let done = sqlx::query(
            "UPDATE schedules
             SET prompt = COALESCE($3, prompt),
                 cron_expression = CASE WHEN $4::TEXT IS NULL THEN cron_expression ELSE $4 END,
                 run_at = CASE WHEN $4::TEXT IS NULL THEN run_at ELSE NULL END,
                 next_run_at = CASE WHEN $4::TEXT IS NULL THEN next_run_at ELSE NULL END,
                 condition = $5,
                 notify_mode = $6,
                 notify_recovery = $7,
                 cooldown_minutes = $8,
                 script = $9,
                 check_config = $10
             WHERE id = $2 AND agent_id = $1",
        )
        .bind(agent_id)
        .bind(id)
        .bind(patch.prompt)
        .bind(patch.cron_expression)
        .bind(next_condition)
        .bind(next_notify_mode)
        .bind(next_notify_recovery)
        .bind(next_cooldown)
        .bind(next_script)
        .bind(next_config)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(done.rows_affected() > 0)
    }

    pub async fn queue_conditional_schedule(&self, schedule: &AgentSchedule) -> Result<Option<Uuid>> {
        let mut tx = self.pool().begin().await?;
        let row = sqlx::query_as::<_, (Uuid, String, Value)>(
            "SELECT agent_id, kind, check_config FROM schedules
             WHERE id = $1 AND kind IN ('http', 'tool') AND enabled = TRUE AND run_id IS NULL AND check_config IS NOT NULL
             FOR UPDATE",
        )
        .bind(schedule.id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((agent_id, kind, raw_config)) = row else {
            return Ok(None);
        };
        let cfg: CheckConfig = serde_json::from_value(raw_config)?;
        let session_id = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, status)
             VALUES ($1, 'check', 'check', 'check', 'active')
             RETURNING id",
        )
        .bind(agent_id)
        .fetch_one(&mut *tx)
        .await?;
        let label = cfg.display_label();
        let run_id = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO session_runs (session_id, agent_id, task_id, kind, status, prompt, timeout_secs, activity)
             VALUES ($1, $2, NULL, 'check', 'queued', $3, $4, $5)
             RETURNING id",
        )
        .bind(session_id)
        .bind(agent_id)
        .bind(format!("{kind}: {label}"))
        .bind(cfg.timeout_secs() as i32)
        .bind(format!("Checking {kind}: {label}"))
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("UPDATE schedules SET run_id = $2 WHERE id = $1")
            .bind(schedule.id)
            .bind(run_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(Some(run_id))
    }

    pub async fn conditional_schedule_of_run(&self, run_id: Uuid) -> Result<Option<AgentSchedule>> {
        Ok(sqlx::query_as::<_, AgentSchedule>(
            "SELECT id, agent_id, name, prompt, cron_expression, run_at, next_run_at, enabled, kind, task_id, expires_at,
                    action, on_event, fired, outcome, run_id, script, last_output_hash, consecutive_unchanged,
                    check_config, condition, notify_mode, notify_recovery, cooldown_minutes,
                    last_checked_at, last_signal_state, last_signal_at, last_signal_summary, checks_run, wakes_triggered
             FROM schedules WHERE run_id = $1 AND kind IN ('script', 'http', 'tool')",
        )
        .bind(run_id)
        .fetch_optional(self.pool())
        .await?)
    }

    pub async fn settle_conditional_schedule(
        &self,
        run_id: Uuid,
        outcome: &CheckOutcome,
    ) -> Result<Option<TransitionResult>> {
        let mut tx = self.pool().begin().await?;
        let schedule = sqlx::query_as::<_, AgentSchedule>(
            "SELECT id, agent_id, name, prompt, cron_expression, run_at, next_run_at, enabled, kind, task_id, expires_at,
                    action, on_event, fired, outcome, run_id, script, last_output_hash, consecutive_unchanged,
                    check_config, condition, notify_mode, notify_recovery, cooldown_minutes,
                    last_checked_at, last_signal_state, last_signal_at, last_signal_summary, checks_run, wakes_triggered
             FROM schedules
             WHERE run_id = $1 AND kind IN ('script', 'http', 'tool')
             FOR UPDATE",
        )
        .bind(run_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(schedule) = schedule else {
            return Ok(None);
        };
        let condition = match schedule.condition.as_ref() {
            Some(raw) => serde_json::from_value::<Condition>(raw.clone()).unwrap_or_else(|_| Condition::default_for(&schedule.kind)),
            None => Condition::default_for(&schedule.kind),
        };
        let notify_mode = NotifyMode::parse(&schedule.notify_mode).unwrap_or_default();
        let prev_state = SignalState::parse_lossy(Some(&schedule.last_signal_state));
        let now = Utc::now();
        let result = evaluate_transition(&TransitionInput {
            previous_state: prev_state,
            previous_hash: schedule.last_output_hash.as_deref(),
            last_signal_at: schedule.last_signal_at,
            condition: &condition,
            notify_mode,
            notify_recovery: schedule.notify_recovery,
            cooldown_minutes: schedule.cooldown_minutes,
            now,
            outcome,
        });
        let unchanged_hash = outcome.ok
            && schedule.last_output_hash.as_deref() == Some(outcome.output_hash.as_str());
        let next_hash = if outcome.ok {
            Some(outcome.output_hash.as_str())
        } else {
            schedule.last_output_hash.as_deref()
        };
        let wakes_delta = if result.action.wakes_agent() { 1 } else { 0 };
        let next_signal_at = if result.action.wakes_agent() {
            Some(now)
        } else {
            schedule.last_signal_at
        };
        sqlx::query(
            "UPDATE schedules
             SET run_id = NULL,
                 last_output_hash = $2,
                 consecutive_unchanged = CASE WHEN $3 THEN consecutive_unchanged + 1 ELSE 0 END,
                 last_checked_at = $4,
                 last_signal_state = $5,
                 last_signal_at = $6,
                 last_signal_summary = $7,
                 checks_run = checks_run + 1,
                 wakes_triggered = wakes_triggered + $8
             WHERE id = $1",
        )
        .bind(schedule.id)
        .bind(next_hash)
        .bind(unchanged_hash)
        .bind(now)
        .bind(result.next_state.as_str())
        .bind(next_signal_at)
        .bind(&result.summary)
        .bind(wakes_delta)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE agent_sessions SET status = 'archived', updated_at = NOW()
             WHERE id = (SELECT session_id FROM session_runs WHERE id = $1) AND role IN ('script', 'check')",
        )
        .bind(run_id)
        .execute(&mut *tx)
        .await?;

        let source_label = match schedule.kind.as_str() {
            KIND_SCRIPT => schedule
                .script
                .as_ref()
                .and_then(|v| serde_json::from_value::<ScriptSpec>(v.clone()).ok())
                .map(|s| s.display_label())
                .unwrap_or_else(|| schedule.name.clone()),
            _ => schedule
                .check_config
                .as_ref()
                .and_then(|v| serde_json::from_value::<CheckConfig>(v.clone()).ok())
                .map(|c| c.display_label())
                .unwrap_or_else(|| schedule.name.clone()),
        };

        let mut payload = json!({
            "schedule_id": schedule.id,
            "name": schedule.name,
            "kind": schedule.kind,
            "label": source_label,
            "prompt": schedule.prompt,
            "condition": condition.summary(),
            "signal_state": result.next_state.as_str(),
            "previous_state": prev_state.as_str(),
            "matched": result.matched,
            "summary": result.summary,
            "status_code": outcome.status_code,
            "exit_code": outcome.exit_code,
            "timed_out": outcome.timed_out,
            "truncated": outcome.truncated,
            "output_hash": outcome.output_hash,
            "checks_run": schedule.checks_run + 1,
            "wakes_triggered": schedule.wakes_triggered + wakes_delta,
        });
        if result.action.wakes_agent() {
            payload["output"] = json!(outcome.output);
            if let Some(err) = &outcome.error {
                payload["error"] = json!(err);
            }
        } else {
            payload["quiet"] = json!(true);
        }
        let event_name = result.action.event();
        let event = NewEvent::new(event_name)
            .agent(schedule.agent_id)
            .run(run_id)
            .payload(payload);
        let wake = result.action.wakes_agent().then_some((schedule.agent_id, event_name));
        crate::world::emit_in(&mut tx, &event, wake).await?;
        tx.commit().await?;
        Ok(Some(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conditions_cover_every_predicate_and_combinator() {
        let prev = output_hash("old");
        let text_out = CheckOutcome::ok("  FAIL: canary 2 unhealthy\n".into(), Some(200), Some(0), false);

        assert!(evaluate_condition(
            &Condition::StartsWith { value: "FAIL".into(), case_insensitive: false, trim: true },
            &text_out,
            Some(&prev),
        ));
        assert!(!evaluate_condition(
            &Condition::StartsWith { value: "FAIL".into(), case_insensitive: false, trim: false },
            &text_out,
            Some(&prev),
        ));
        assert!(evaluate_condition(
            &Condition::StartsWith { value: "fail".into(), case_insensitive: true, trim: true },
            &text_out,
            Some(&prev),
        ));
        assert!(evaluate_condition(
            &Condition::Contains { value: "canary 2".into(), case_insensitive: false },
            &text_out,
            Some(&prev),
        ));
        assert!(evaluate_condition(
            &Condition::Contains { value: "UNHEALTHY".into(), case_insensitive: true },
            &text_out,
            Some(&prev),
        ));
        assert!(evaluate_condition(&Condition::NonEmpty, &text_out, Some(&prev)));
        assert!(!evaluate_condition(&Condition::NonEmpty, &CheckOutcome::ok("   \n".into(), None, None, false), None));
        assert!(!evaluate_condition(&Condition::NonEmpty, &CheckOutcome::ok("[]".into(), None, None, false), None));
        assert!(!evaluate_condition(&Condition::OnChange, &text_out, None));
        assert!(evaluate_condition(&Condition::OnChange, &text_out, Some(&prev)));
        assert!(!evaluate_condition(&Condition::OnChange, &text_out, Some(&text_out.output_hash)));
        assert!(evaluate_condition(
            &Condition::Regex { pattern: r"canary\s+\d+\s+unhealthy".into(), case_insensitive: false },
            &text_out,
            None,
        ));
        assert!(evaluate_condition(
            &Condition::StatusCode { op: Some(CompareOp::Eq), value: Some(200), min: None, max: None },
            &text_out,
            None,
        ));
        assert!(evaluate_condition(
            &Condition::StatusCode { op: None, value: None, min: Some(200), max: Some(299) },
            &text_out,
            None,
        ));
        assert!(!evaluate_condition(&Condition::NonZeroExit, &text_out, None));
        let failed_exit = CheckOutcome::ok("err".into(), None, Some(2), false);
        assert!(evaluate_condition(&Condition::NonZeroExit, &failed_exit, None));

        let json_out = CheckOutcome::ok(
            r#"{"status":"degraded","error_rate":0.15,"items":[{"name":"a","state":"ok"},{"name":"b","state":"failing"}],"tags":["prod","canary"]}"#.into(),
            Some(503),
            None,
            false,
        );
        assert!(evaluate_condition(&Condition::Json { path: "$.status".into(), op: JsonOp::Eq, value: Some(json!("degraded")) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.status".into(), op: JsonOp::Ne, value: Some(json!("ok")) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.error_rate".into(), op: JsonOp::Gt, value: Some(json!(0.1)) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.error_rate".into(), op: JsonOp::Gte, value: Some(json!(0.15)) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.error_rate".into(), op: JsonOp::Lt, value: Some(json!(0.2)) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.error_rate".into(), op: JsonOp::Lte, value: Some(json!(0.15)) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.items.length".into(), op: JsonOp::Eq, value: Some(json!(2)) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.items[*].state".into(), op: JsonOp::Eq, value: Some(json!("failing")) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.tags".into(), op: JsonOp::Contains, value: Some(json!("canary")) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.tags".into(), op: JsonOp::NotContains, value: Some(json!("staging")) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.status".into(), op: JsonOp::Exists, value: None }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.missing".into(), op: JsonOp::Empty, value: None }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.items".into(), op: JsonOp::NonEmpty, value: None }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.status".into(), op: JsonOp::Matches, value: Some(json!("^deg")) }, &json_out, None));
        assert!(evaluate_condition(&Condition::Json { path: "$.status".into(), op: JsonOp::StartsWith, value: Some(json!("deg")) }, &json_out, None));

        let combo = Condition::All {
            conditions: vec![
                Condition::Any {
                    conditions: vec![
                        Condition::StatusCode { op: Some(CompareOp::Gte), value: Some(500), min: None, max: None },
                        Condition::Json { path: "$.items[*].state".into(), op: JsonOp::Eq, value: Some(json!("failing")) },
                    ],
                },
                Condition::Not {
                    condition: Box::new(Condition::Json { path: "$.status".into(), op: JsonOp::Eq, value: Some(json!("maintenance")) }),
                },
            ],
        };
        assert!(combo.validate().is_ok());
        assert!(evaluate_condition(&combo, &json_out, None));
    }

    #[test]
    fn canary_starts_with_fail_lifecycle_transitions_cooldown_and_recovery() {
        let cond = Condition::StartsWith {
            value: "FAIL".into(),
            case_insensitive: false,
            trim: true,
        };
        let t0 = Utc::now();

        let ok1 = CheckOutcome::ok("OK: all canaries green".into(), None, None, false);
        let r1 = evaluate_transition(&TransitionInput {
            previous_state: SignalState::Ok,
            previous_hash: None,
            last_signal_at: None,
            condition: &cond,
            notify_mode: NotifyMode::OnTransition,
            notify_recovery: true,
            cooldown_minutes: Some(60),
            now: t0,
            outcome: &ok1,
        });
        assert_eq!(r1.next_state, SignalState::Ok);
        assert_eq!(r1.action, TransitionAction::Silent);
        assert!(!r1.action.wakes_agent());

        let fail1 = CheckOutcome::ok("FAIL: canary 2 unhealthy".into(), None, None, false);
        let r2 = evaluate_transition(&TransitionInput {
            previous_state: r1.next_state,
            previous_hash: Some(&ok1.output_hash),
            last_signal_at: None,
            condition: &cond,
            notify_mode: NotifyMode::OnTransition,
            notify_recovery: true,
            cooldown_minutes: Some(60),
            now: t0 + Duration::minutes(10),
            outcome: &fail1,
        });
        assert_eq!(r2.next_state, SignalState::Triggered);
        assert_eq!(r2.action, TransitionAction::Triggered);
        assert!(r2.action.wakes_agent());
        let signal_at = Some(t0 + Duration::minutes(10));

        let fail2 = CheckOutcome::ok("FAIL: canary 2 still unhealthy".into(), None, None, false);
        let r3 = evaluate_transition(&TransitionInput {
            previous_state: r2.next_state,
            previous_hash: Some(&fail1.output_hash),
            last_signal_at: signal_at,
            condition: &cond,
            notify_mode: NotifyMode::OnTransition,
            notify_recovery: true,
            cooldown_minutes: Some(60),
            now: t0 + Duration::minutes(30),
            outcome: &fail2,
        });
        assert_eq!(r3.next_state, SignalState::Triggered);
        assert_eq!(r3.action, TransitionAction::Silent);
        assert!(!r3.action.wakes_agent());

        let r4 = evaluate_transition(&TransitionInput {
            previous_state: r3.next_state,
            previous_hash: Some(&fail2.output_hash),
            last_signal_at: signal_at,
            condition: &cond,
            notify_mode: NotifyMode::OnTransition,
            notify_recovery: true,
            cooldown_minutes: Some(60),
            now: t0 + Duration::minutes(75),
            outcome: &fail2,
        });
        assert_eq!(r4.next_state, SignalState::Triggered);
        assert_eq!(r4.action, TransitionAction::Triggered);
        assert!(r4.action.wakes_agent());

        let ok2 = CheckOutcome::ok("OK: all canaries green".into(), None, None, false);
        let r5 = evaluate_transition(&TransitionInput {
            previous_state: r4.next_state,
            previous_hash: Some(&fail2.output_hash),
            last_signal_at: Some(t0 + Duration::minutes(75)),
            condition: &cond,
            notify_mode: NotifyMode::OnTransition,
            notify_recovery: true,
            cooldown_minutes: Some(60),
            now: t0 + Duration::minutes(85),
            outcome: &ok2,
        });
        assert_eq!(r5.next_state, SignalState::Ok);
        assert_eq!(r5.action, TransitionAction::Recovered);
        assert!(r5.action.wakes_agent());

        let r6 = evaluate_transition(&TransitionInput {
            previous_state: SignalState::Triggered,
            previous_hash: Some(&fail2.output_hash),
            last_signal_at: Some(t0 + Duration::minutes(75)),
            condition: &cond,
            notify_mode: NotifyMode::OnTransition,
            notify_recovery: false,
            cooldown_minutes: Some(60),
            now: t0 + Duration::minutes(85),
            outcome: &ok2,
        });
        assert_eq!(r6.next_state, SignalState::Ok);
        assert_eq!(r6.action, TransitionAction::Silent);
    }

    #[test]
    fn ssrf_blocks_private_loopback_metadata_and_redacts_secrets() {
        for bad in [
            "http://127.0.0.1:8080/health",
            "http://localhost/status",
            "http://api.localhost/status",
            "http://10.0.0.5/metrics",
            "http://172.16.0.1/metrics",
            "http://192.168.1.10/status",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/health",
            "http://[::ffff:127.0.0.1]/health",
            "http://[fd00:ec2::254]/latest",
            "http://service.internal/health",
            "http://metadata.google.internal/computeMetadata/v1/",
            "file:///etc/passwd",
            "https://user:pass@example.com/api",
        ] {
            assert!(check_http_url(bad, false).is_err(), "{bad} must be blocked on cloud");
        }
        assert!(check_http_url("https://api.example.com/health", false).is_ok());
        assert!(check_http_url("http://127.0.0.1:3000/health", true).is_ok());
        assert!(check_http_url("http://192.168.1.10/status", true).is_ok());
        assert!(check_http_url("http://169.254.169.254/latest/meta-data/", true).is_err());
        assert!(check_http_url("http://metadata.google.internal/", true).is_err());

        let mut headers = BTreeMap::new();
        headers.insert("Authorization".into(), "Bearer ${secret:API_TOKEN}".into());
        let mut env = BTreeMap::new();
        env.insert("API_TOKEN".into(), "super-secret-token-999".into());
        let (resolved, secrets) = resolve_headers(&headers, &env).unwrap();
        assert_eq!(resolved.get("Authorization").map(String::as_str), Some("Bearer super-secret-token-999"));
        assert_eq!(secrets, vec!["super-secret-token-999".to_string()]);
        let leaked = "failed calling api with super-secret-token-999";
        let safe = redact_text(leaked, &secrets);
        assert!(!safe.contains("super-secret-token-999"));
        assert!(safe.contains("[REDACTED]"));

        assert!(resolve_headers(&headers, &BTreeMap::new()).is_err());
    }

    #[test]
    fn device_vs_cloud_ssrf_policy_follows_runner_platform() {
        assert!(schedule_uses_cloud_ssrf(None));
        assert!(schedule_uses_cloud_ssrf(Some("linux")));
        assert!(!schedule_uses_cloud_ssrf(Some("macos")));
        let private_url = "http://127.0.0.1:8080/health";
        assert!(HttpSpec::validated(private_url, None, BTreeMap::new(), None, None, None, schedule_uses_cloud_ssrf(None)).is_err());
        assert!(HttpSpec::validated(private_url, None, BTreeMap::new(), None, None, None, schedule_uses_cloud_ssrf(Some("linux"))).is_err());
        assert!(HttpSpec::validated(private_url, None, BTreeMap::new(), None, None, None, schedule_uses_cloud_ssrf(Some("macos"))).is_ok());
    }

    #[test]
    fn tool_approval_blocks_external_mcp_on_read_only_agents() {
        let mcp_spec = ToolSpec::validated("slack_post", None, Some("slack"), None, None).unwrap();
        let world_spec = ToolSpec::validated("list_tasks", None, None, None, None).unwrap();
        assert!(check_tool_approval("read_only", &mcp_spec).is_err());
        assert!(check_tool_approval("read_only", &world_spec).is_ok());
        assert!(check_tool_approval("auto", &mcp_spec).is_ok());
        assert!(check_tool_approval("full", &mcp_spec).is_ok());
    }

    #[test]
    fn check_config_serializes_with_source_tag() {
        let http = CheckConfig::Http(HttpSpec::validated("https://api.example.com/health", Some("GET"), BTreeMap::new(), None, Some(15), None, true).unwrap());
        let http_json = serde_json::to_value(&http).unwrap();
        assert_eq!(http_json["source"], json!("http"));
        assert_eq!(http_json["url"], json!("https://api.example.com/health"));

        let tool = CheckConfig::Tool(ToolSpec::validated("canary_status", Some(json!({"env": "prod"})), Some("fal2d2"), Some(30), None).unwrap());
        let tool_json = serde_json::to_value(&tool).unwrap();
        assert_eq!(tool_json["source"], json!("tool"));
        assert_eq!(tool_json["mcp_server"], json!("fal2d2"));
        assert_eq!(tool_json["tool_name"], json!("canary_status"));
    }
    #[test]
    fn condition_validation_rejects_malformed_and_deep_trees() {
        assert!(Condition::All { conditions: vec![] }.validate().is_err());
        assert!(Condition::Regex { pattern: "[unclosed".into(), case_insensitive: false }.validate().is_err());
        assert!(Condition::StartsWith { value: "".into(), case_insensitive: false, trim: true }.validate().is_err());
        assert!(Condition::Json { path: "$.x".into(), op: JsonOp::Eq, value: None }.validate().is_err());
        assert!(Condition::StatusCode { op: None, value: None, min: Some(500), max: Some(400) }.validate().is_err());
        let mut deep = Condition::NonEmpty;
        for _ in 0..10 {
            deep = Condition::Not { condition: Box::new(deep) };
        }
        assert!(deep.validate().is_err());
    }
}
