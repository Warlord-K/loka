use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::redaction::Redactor;

pub const CLI_SESSION_ID_MAX_LEN: usize = 128;
pub const SPAN_ID_MAX_LEN: usize = 256;
pub const DEFAULT_TRANSCRIPT_LIMIT: usize = 50;
pub const MAX_TRANSCRIPT_LIMIT: usize = 200;
pub const MAX_PAGE_BYTES: usize = 256 * 1024;
pub const RPC_CMD_READ_TRANSCRIPT: &str = "transcript_read";

pub fn valid_cli_session_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= CLI_SESSION_ID_MAX_LEN
        && bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranscriptSpan {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_byte: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_byte: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_root: Option<String>,
}

pub fn valid_root_blob_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

impl TranscriptSpan {
    pub fn byte_range(start_byte: u64, end_byte: u64) -> Self {
        Self {
            start_byte: Some(start_byte),
            end_byte: Some(end_byte),
            start_id: None,
            end_id: None,
            start_root: None,
            end_root: None,
        }
    }

    pub fn root_range(start_root: Option<String>, end_root: Option<String>) -> Self {
        Self {
            start_byte: None,
            end_byte: None,
            start_id: None,
            end_id: None,
            start_root,
            end_root,
        }
    }

    pub fn valid(&self) -> bool {
        if let (Some(start), Some(end)) = (self.start_byte, self.end_byte) {
            if start > end {
                return false;
            }
        }
        let valid_id = |id: &Option<String>| {
            id.as_deref().is_none_or(|value| {
                !value.is_empty()
                    && value.len() <= SPAN_ID_MAX_LEN
                    && !value.chars().any(char::is_control)
            })
        };
        let valid_root = |root: &Option<String>| root.as_deref().is_none_or(valid_root_blob_id);
        valid_id(&self.start_id)
            && valid_id(&self.end_id)
            && valid_root(&self.start_root)
            && valid_root(&self.end_root)
    }

    pub fn is_empty(&self) -> bool {
        self.start_byte.is_none()
            && self.end_byte.is_none()
            && self.start_id.is_none()
            && self.end_id.is_none()
            && self.start_root.is_none()
            && self.end_root.is_none()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubmessagePhase {
    Commentary,
    Final,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TranscriptBlock {
    Thinking {
        id: String,
        seq: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ts: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        truncated: Option<bool>,
    },
    Submessage {
        id: String,
        seq: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ts: Option<String>,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        phase: Option<SubmessagePhase>,
    },
    Tool {
        id: String,
        seq: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ts: Option<String>,
        tool: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        intent: Option<String>,
        input: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        is_error: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        truncated: Option<bool>,
    },
    Error {
        id: String,
        seq: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ts: Option<String>,
        text: String,
    },
}

impl TranscriptBlock {
    pub fn redact_with(&mut self, mut f: impl FnMut(&str) -> String) {
        match self {
            TranscriptBlock::Thinking { text, .. } => *text = f(text),
            TranscriptBlock::Submessage { text, .. } => *text = f(text),
            TranscriptBlock::Tool { intent, input, output, .. } => {
                if let Some(value) = intent.as_mut() {
                    *value = f(value);
                }
                redact_json_value(input, &mut f);
                if let Some(value) = output.as_mut() {
                    *value = f(value);
                }
            }
            TranscriptBlock::Error { text, .. } => *text = f(text),
        }
    }

    pub fn redact(&mut self, redactor: &Redactor) {
        self.redact_with(|text| redactor.redact(text));
    }
}

pub fn redact_json_value(value: &mut Value, f: &mut impl FnMut(&str) -> String) {
    match value {
        Value::String(text) => *text = f(text),
        Value::Array(items) => {
            for item in items {
                redact_json_value(item, f);
            }
        }
        Value::Object(map) => {
            for entry in map.values_mut() {
                redact_json_value(entry, f);
            }
        }
        _ => {}
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TranscriptState {
    Ok,
    Offline,
    Missing,
    Encrypted,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranscriptDevice {
    pub id: Uuid,
    pub name: String,
    pub platform: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptResponse {
    pub state: TranscriptState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<TranscriptDevice>,
    #[serde(default)]
    pub items: Vec<TranscriptBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prev_cursor: Option<String>,
    #[serde(default)]
    pub has_more: bool,
}

impl TranscriptResponse {
    pub fn empty(state: TranscriptState, device: Option<TranscriptDevice>) -> Self {
        Self {
            state,
            device,
            items: Vec::new(),
            next_cursor: None,
            prev_cursor: None,
            has_more: false,
        }
    }

    pub fn redact(&mut self, redactor: &Redactor) {
        for item in &mut self.items {
            item.redact(redactor);
        }
    }

    pub fn redact_with(&mut self, mut f: impl FnMut(&str) -> String) {
        for item in &mut self.items {
            item.redact_with(&mut f);
        }
    }
}

fn default_limit() -> usize {
    DEFAULT_TRANSCRIPT_LIMIT
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadTranscriptRequest {
    pub cli_backend: String,
    pub cli_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<TranscriptSpan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default = "default_limit")]
    pub limit: usize,
    #[serde(default = "default_true")]
    pub include_thinking: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_cli_session_ids() {
        assert!(valid_cli_session_id("550e8400-e29b-41d4-a716-446655440000"));
        assert!(valid_cli_session_id("abc_123-XYZ"));
        assert!(!valid_cli_session_id(""));
        assert!(!valid_cli_session_id("../etc/passwd"));
        assert!(!valid_cli_session_id("a/b"));
        assert!(!valid_cli_session_id("a\\b"));
        assert!(!valid_cli_session_id("a.b"));
        assert!(!valid_cli_session_id(&"a".repeat(129)));
        assert!(valid_cli_session_id(&"a".repeat(128)));
    }

    #[test]
    fn validates_transcript_span() {
        assert!(TranscriptSpan::byte_range(0, 100).valid());
        assert!(TranscriptSpan::byte_range(50, 50).valid());
        assert!(!TranscriptSpan::byte_range(101, 100).valid());
        assert!(!TranscriptSpan { start_id: Some("bad\nid".into()), ..Default::default() }.valid());
        let root_a = "a".repeat(64);
        let root_b = "0123456789abcdef".repeat(4);
        assert!(TranscriptSpan::root_range(Some(root_a), Some(root_b)).valid());
        assert!(!TranscriptSpan::root_range(Some("short".into()), None).valid());
        assert!(!TranscriptSpan::root_range(None, Some("z".repeat(64))).valid());
    }

    #[test]
    fn redacts_nested_tool_inputs_and_preserves_uuids() {
        let secret = "super-secret-token-value";
        let uuid = "550e8400-e29b-41d4-a716-446655440000";
        let redactor = Redactor::new([secret]);
        let mut response = TranscriptResponse {
            state: TranscriptState::Ok,
            device: None,
            items: vec![
                TranscriptBlock::Thinking {
                    id: "t1".into(),
                    seq: 1,
                    ts: None,
                    text: format!("checking {uuid} with {secret}"),
                    duration_ms: Some(12),
                    truncated: None,
                },
                TranscriptBlock::Tool {
                    id: "u1".into(),
                    seq: 2,
                    ts: None,
                    tool: "bash".into(),
                    intent: Some(format!("run with {secret}")),
                    input: json!({ "cmd": format!("echo {secret} {uuid}"), "nested": [secret] }),
                    output: Some(format!("ok {secret} {uuid}")),
                    duration_ms: Some(4),
                    is_error: Some(false),
                    truncated: None,
                },
            ],
            next_cursor: None,
            prev_cursor: None,
            has_more: false,
        };
        response.redact(&redactor);
        let serialized = serde_json::to_string(&response).unwrap();
        assert!(!serialized.contains(secret));
        assert!(serialized.contains(uuid));
    }
}
