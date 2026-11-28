use std::collections::HashMap;

use chrono::{DateTime, Utc};
use loka_shared::transcripts::{SubmessagePhase, TranscriptBlock};
use serde_json::{json, Value};

use super::{
    clip_json_value, clip_text, SeededTool, MAX_THINKING_CHARS, MAX_TOOL_INPUT_CHARS,
    MAX_TOOL_OUTPUT_CHARS,
};

pub struct OmpParser {
    pending_tools: HashMap<String, (usize, u64)>,
    seeded_tools: HashMap<String, SeededTool>,
}

impl OmpParser {
    pub fn new() -> Self {
        Self {
            pending_tools: HashMap::new(),
            seeded_tools: HashMap::new(),
        }
    }

    pub fn earliest_pending_offset(&self) -> Option<u64> {
        self.pending_tools.values().map(|(_, offset)| *offset).min()
    }

    pub fn is_matching_tool_result_only(&self, entry: &Value) -> bool {
        if self.pending_tools.is_empty() {
            return false;
        }
        if entry.get("type").and_then(Value::as_str) != Some("message") {
            return false;
        }
        let Some(message) = entry.get("message") else {
            return false;
        };
        if message.get("role").and_then(Value::as_str) != Some("toolResult") {
            return false;
        }
        message
            .get("toolCallId")
            .and_then(Value::as_str)
            .is_some_and(|id| self.pending_tools.contains_key(id))
    }

    pub fn seed_from_entry(&mut self, entry: &Value) {
        if entry.get("type").and_then(Value::as_str) != Some("message") {
            return;
        }
        let Some(message) = entry.get("message") else {
            return;
        };
        match message.get("role").and_then(Value::as_str) {
            Some("assistant") => {
                let Some(blocks) = message.get("content").and_then(Value::as_array) else {
                    return;
                };
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) != Some("toolCall") {
                        continue;
                    }
                    let Some(call_id) = block.get("id").and_then(Value::as_str) else {
                        continue;
                    };
                    let tool = block
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string();
                    let raw_input = block
                        .get("arguments")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let intent = block
                        .get("intent")
                        .and_then(Value::as_str)
                        .or_else(|| raw_input.get("intent").and_then(Value::as_str))
                        .map(str::to_string);
                    let (input, truncated) = clip_json_value(raw_input, MAX_TOOL_INPUT_CHARS);
                    self.seeded_tools.insert(
                        call_id.to_string(),
                        SeededTool {
                            tool,
                            intent,
                            input,
                            truncated: truncated.then_some(true),
                        },
                    );
                }
            }
            Some("toolResult") => {
                if let Some(id) = message.get("toolCallId").and_then(Value::as_str) {
                    self.seeded_tools.remove(id);
                }
            }
            _ => {}
        }
    }

    pub fn line_timestamp(entry: &Value) -> Option<String> {
        if let Some(ts) = entry.get("timestamp").and_then(Value::as_str) {
            return Some(ts.to_string());
        }
        let ms = entry
            .get("timestamp")
            .and_then(Value::as_i64)
            .or_else(|| entry.pointer("/message/timestamp").and_then(Value::as_i64))?;
        DateTime::<Utc>::from_timestamp_millis(ms).map(|dt| dt.to_rfc3339())
    }

    pub fn feed(
        &mut self,
        entry: &Value,
        line_offset: u64,
        include_thinking: bool,
        seq: &mut u64,
        out: &mut Vec<TranscriptBlock>,
    ) {
        if entry.get("type").and_then(Value::as_str) != Some("message") {
            return;
        }
        let Some(message) = entry.get("message") else {
            return;
        };
        let ts = Self::line_timestamp(entry);
        let entry_id = entry
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("omp");
        match message.get("role").and_then(Value::as_str) {
            Some("assistant") => {
                if message.get("stopReason").and_then(Value::as_str) == Some("error") {
                    let error = message
                        .get("errorMessage")
                        .and_then(Value::as_str)
                        .unwrap_or("omp model call failed");
                    *seq += 1;
                    out.push(TranscriptBlock::Error {
                        id: format!("{entry_id}-err-{seq}"),
                        seq: *seq,
                        ts: ts.clone(),
                        text: error.to_string(),
                    });
                }
                let Some(blocks) = message.get("content").and_then(Value::as_array) else {
                    return;
                };
                let has_tool_call = blocks
                    .iter()
                    .any(|b| b.get("type").and_then(Value::as_str) == Some("toolCall"));
                for (idx, block) in blocks.iter().enumerate() {
                    match block.get("type").and_then(Value::as_str) {
                        Some("thinking") if include_thinking => {
                            let raw = block
                                .get("thinking")
                                .and_then(Value::as_str)
                                .or_else(|| block.get("text").and_then(Value::as_str))
                                .unwrap_or_default();
                            if raw.trim().is_empty() {
                                continue;
                            }
                            let (text, truncated) = clip_text(raw, MAX_THINKING_CHARS);
                            *seq += 1;
                            out.push(TranscriptBlock::Thinking {
                                id: format!("{entry_id}-th-{idx}"),
                                seq: *seq,
                                ts: ts.clone(),
                                text,
                                duration_ms: block.get("durationMs").and_then(Value::as_u64),
                                truncated: truncated.then_some(true),
                            });
                        }
                        Some("text") => {
                            let raw = block.get("text").and_then(Value::as_str).unwrap_or_default();
                            if raw.trim().is_empty() {
                                continue;
                            }
                            let phase = Some(if has_tool_call {
                                SubmessagePhase::Commentary
                            } else {
                                SubmessagePhase::Final
                            });
                            *seq += 1;
                            out.push(TranscriptBlock::Submessage {
                                id: format!("{entry_id}-tx-{idx}"),
                                seq: *seq,
                                ts: ts.clone(),
                                text: raw.to_string(),
                                phase,
                            });
                        }
                        Some("toolCall") => {
                            let call_id = block
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| format!("{entry_id}-tc-{idx}"));
                            let tool = block
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_string();
                            let raw_input = block
                                .get("arguments")
                                .cloned()
                                .unwrap_or_else(|| json!({}));
                            let intent = block
                                .get("intent")
                                .and_then(Value::as_str)
                                .or_else(|| raw_input.get("intent").and_then(Value::as_str))
                                .map(str::to_string);
                            let (input, input_truncated) =
                                clip_json_value(raw_input, MAX_TOOL_INPUT_CHARS);
                            *seq += 1;
                            let pos = out.len();
                            out.push(TranscriptBlock::Tool {
                                id: call_id.clone(),
                                seq: *seq,
                                ts: ts.clone(),
                                tool,
                                intent,
                                input,
                                output: None,
                                duration_ms: None,
                                is_error: None,
                                truncated: input_truncated.then_some(true),
                            });
                            self.pending_tools.insert(call_id, (pos, line_offset));
                        }
                        _ => {}
                    }
                }
            }
            Some("toolResult") => {
                let call_id = message
                    .get("toolCallId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let raw_output = extract_content(message.get("content"));
                let (output, truncated) = clip_text(&raw_output, MAX_TOOL_OUTPUT_CHARS);
                let is_error = message.get("isError").and_then(Value::as_bool);
                let duration_ms = message.get("durationMs").and_then(Value::as_u64);
                if let Some((pos, _)) = self.pending_tools.remove(call_id) {
                    if let Some(TranscriptBlock::Tool {
                        output: slot_out,
                        duration_ms: slot_dur,
                        is_error: slot_err,
                        truncated: slot_trunc,
                        ..
                    }) = out.get_mut(pos)
                    {
                        *slot_out = Some(output);
                        if duration_ms.is_some() {
                            *slot_dur = duration_ms;
                        }
                        *slot_err = is_error;
                        if truncated {
                            *slot_trunc = Some(true);
                        }
                        return;
                    }
                }
                let seeded = self.seeded_tools.remove(call_id);
                let merged_truncated =
                    truncated || seeded.as_ref().and_then(|s| s.truncated) == Some(true);
                let (tool_name, intent, input) = match seeded {
                    Some(meta) => (meta.tool, meta.intent, meta.input),
                    None => (
                        message
                            .get("toolName")
                            .and_then(Value::as_str)
                            .unwrap_or("tool_result")
                            .to_string(),
                        None,
                        json!({}),
                    ),
                };
                *seq += 1;
                out.push(TranscriptBlock::Tool {
                    id: if call_id.is_empty() {
                        format!("{entry_id}-tr-{seq}")
                    } else {
                        call_id.to_string()
                    },
                    seq: *seq,
                    ts,
                    tool: tool_name,
                    intent,
                    input,
                    output: Some(output),
                    duration_ms,
                    is_error,
                    truncated: merged_truncated.then_some(true),
                });
            }
            _ => {}
        }
    }
}

fn extract_content(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                item.get("text")
                    .and_then(Value::as_str)
                    .or_else(|| item.as_str())
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}
