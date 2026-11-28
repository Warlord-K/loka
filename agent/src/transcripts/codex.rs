use std::collections::HashMap;

use loka_shared::transcripts::{SubmessagePhase, TranscriptBlock};
use serde_json::{json, Value};

use super::{
    clip_json_value, clip_text, SeededTool, MAX_THINKING_CHARS, MAX_TOOL_INPUT_CHARS,
    MAX_TOOL_OUTPUT_CHARS,
};

pub struct CodexParser {
    pending_tools: HashMap<String, (usize, u64)>,
    seeded_tools: HashMap<String, SeededTool>,
    last_thinking: Option<String>,
    last_submessage: Option<String>,
}

impl CodexParser {
    pub fn new() -> Self {
        Self {
            pending_tools: HashMap::new(),
            seeded_tools: HashMap::new(),
            last_thinking: None,
            last_submessage: None,
        }
    }

    pub fn earliest_pending_offset(&self) -> Option<u64> {
        self.pending_tools.values().map(|(_, offset)| *offset).min()
    }

    pub fn is_matching_tool_result_only(&self, entry: &Value) -> bool {
        if self.pending_tools.is_empty() {
            return false;
        }
        if entry.get("type").and_then(Value::as_str) != Some("response_item") {
            return false;
        }
        let Some(payload) = entry.get("payload") else {
            return false;
        };
        if !matches!(
            payload.get("type").and_then(Value::as_str),
            Some("function_call_output" | "custom_tool_call_output")
        ) {
            return false;
        }
        payload
            .get("call_id")
            .and_then(Value::as_str)
            .is_some_and(|id| self.pending_tools.contains_key(id))
    }

    pub fn seed_from_entry(&mut self, entry: &Value) {
        if entry.get("type").and_then(Value::as_str) != Some("response_item") {
            return;
        }
        let Some(payload) = entry.get("payload") else {
            return;
        };
        match payload.get("type").and_then(Value::as_str) {
            Some("function_call" | "custom_tool_call") => {
                let Some(call_id) = payload
                    .get("call_id")
                    .or_else(|| payload.get("id"))
                    .and_then(Value::as_str)
                else {
                    return;
                };
                let tool = payload
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("tool")
                    .to_string();
                let raw_input = payload.get("arguments").or_else(|| payload.get("input"));
                let parsed = match raw_input {
                    Some(Value::String(raw)) => serde_json::from_str::<Value>(raw)
                        .unwrap_or_else(|_| Value::String(raw.clone())),
                    Some(other) => other.clone(),
                    None => json!({}),
                };
                let (input, truncated) = clip_json_value(parsed, MAX_TOOL_INPUT_CHARS);
                self.seeded_tools.insert(
                    call_id.to_string(),
                    SeededTool {
                        tool,
                        intent: None,
                        input,
                        truncated: truncated.then_some(true),
                    },
                );
            }
            Some("function_call_output" | "custom_tool_call_output") => {
                if let Some(id) = payload.get("call_id").and_then(Value::as_str) {
                    self.seeded_tools.remove(id);
                }
            }
            _ => {}
        }
    }

    pub fn line_timestamp(entry: &Value) -> Option<String> {
        entry
            .get("timestamp")
            .and_then(Value::as_str)
            .map(str::to_string)
    }

    pub fn feed(
        &mut self,
        entry: &Value,
        line_offset: u64,
        include_thinking: bool,
        seq: &mut u64,
        out: &mut Vec<TranscriptBlock>,
    ) {
        let Some(entry_type) = entry.get("type").and_then(Value::as_str) else {
            return;
        };
        let ts = Self::line_timestamp(entry);
        let Some(payload) = entry.get("payload") else {
            return;
        };
        match entry_type {
            "response_item" => self.feed_response_item(payload, line_offset, ts, include_thinking, seq, out),
            "event_msg" => self.feed_event_msg(payload, ts, include_thinking, seq, out),
            _ => {}
        }
    }

    fn feed_response_item(
        &mut self,
        payload: &Value,
        line_offset: u64,
        ts: Option<String>,
        include_thinking: bool,
        seq: &mut u64,
        out: &mut Vec<TranscriptBlock>,
    ) {
        let Some(kind) = payload.get("type").and_then(Value::as_str) else {
            return;
        };
        match kind {
            "reasoning" if include_thinking => {
                let summary = payload
                    .get("summary")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                item.get("text")
                                    .and_then(Value::as_str)
                                    .or_else(|| item.as_str())
                            })
                            .filter(|text| !text.trim().is_empty())
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                if summary.trim().is_empty() {
                    return;
                }
                let (text, truncated) = clip_text(&summary, MAX_THINKING_CHARS);
                if self.last_thinking.as_deref() == Some(text.as_str()) {
                    return;
                }
                self.last_thinking = Some(text.clone());
                *seq += 1;
                let id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("codex-th-{seq}"));
                out.push(TranscriptBlock::Thinking {
                    id,
                    seq: *seq,
                    ts,
                    text,
                    duration_ms: None,
                    truncated: truncated.then_some(true),
                });
            }
            "message" => {
                if payload.get("role").and_then(Value::as_str) != Some("assistant") {
                    return;
                }
                let text = payload
                    .get("content")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                let kind = item.get("type").and_then(Value::as_str);
                                if matches!(kind, Some("output_text" | "text") | None) {
                                    item.get("text").and_then(Value::as_str)
                                } else {
                                    None
                                }
                            })
                            .filter(|s| !s.trim().is_empty())
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .or_else(|| payload.get("content").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or_default();
                if text.trim().is_empty() || self.last_submessage.as_deref() == Some(text.as_str()) {
                    return;
                }
                self.last_submessage = Some(text.clone());
                let phase = parse_phase(payload.get("phase").and_then(Value::as_str));
                *seq += 1;
                let id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("codex-msg-{seq}"));
                out.push(TranscriptBlock::Submessage {
                    id,
                    seq: *seq,
                    ts,
                    text,
                    phase,
                });
            }
            "function_call" | "custom_tool_call" => {
                let call_id = payload
                    .get("call_id")
                    .or_else(|| payload.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("codex-call-{}", *seq + 1));
                let tool = payload
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("tool")
                    .to_string();
                let raw_input = payload.get("arguments").or_else(|| payload.get("input"));
                let parsed_input = match raw_input {
                    Some(Value::String(raw)) => serde_json::from_str::<Value>(raw)
                        .unwrap_or_else(|_| Value::String(raw.clone())),
                    Some(other) => other.clone(),
                    None => json!({}),
                };
                let (input, input_truncated) =
                    clip_json_value(parsed_input, MAX_TOOL_INPUT_CHARS);
                *seq += 1;
                let pos = out.len();
                out.push(TranscriptBlock::Tool {
                    id: call_id.clone(),
                    seq: *seq,
                    ts,
                    tool,
                    intent: None,
                    input,
                    output: None,
                    duration_ms: None,
                    is_error: None,
                    truncated: input_truncated.then_some(true),
                });
                self.pending_tools.insert(call_id, (pos, line_offset));
            }
            "function_call_output" | "custom_tool_call_output" => {
                let call_id = payload
                    .get("call_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let raw_output = match payload.get("output") {
                    Some(Value::String(text)) => text.clone(),
                    Some(Value::Null) | None => String::new(),
                    Some(other) => other.to_string(),
                };
                let (output, truncated) = clip_text(&raw_output, MAX_TOOL_OUTPUT_CHARS);
                let is_error = payload
                    .get("is_error")
                    .and_then(Value::as_bool)
                    .or_else(|| {
                        payload
                            .get("status")
                            .and_then(Value::as_str)
                            .map(|status| status == "error" || status == "failed")
                    });
                if let Some((pos, _)) = self.pending_tools.remove(call_id) {
                    if let Some(TranscriptBlock::Tool {
                        output: slot_out,
                        is_error: slot_err,
                        truncated: slot_trunc,
                        ..
                    }) = out.get_mut(pos)
                    {
                        *slot_out = Some(output);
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
                    None => ("tool_result".to_string(), None, json!({})),
                };
                *seq += 1;
                out.push(TranscriptBlock::Tool {
                    id: if call_id.is_empty() {
                        format!("codex-out-{seq}")
                    } else {
                        call_id.to_string()
                    },
                    seq: *seq,
                    ts,
                    tool: tool_name,
                    intent,
                    input,
                    output: Some(output),
                    duration_ms: None,
                    is_error,
                    truncated: merged_truncated.then_some(true),
                });
            }
            _ => {}
        }
    }

    fn feed_event_msg(
        &mut self,
        payload: &Value,
        ts: Option<String>,
        include_thinking: bool,
        seq: &mut u64,
        out: &mut Vec<TranscriptBlock>,
    ) {
        let Some(kind) = payload.get("type").and_then(Value::as_str) else {
            return;
        };
        match kind {
            "agent_reasoning" if include_thinking => {
                let raw = payload.get("text").and_then(Value::as_str).unwrap_or_default();
                if raw.trim().is_empty() {
                    return;
                }
                let (text, truncated) = clip_text(raw, MAX_THINKING_CHARS);
                if self.last_thinking.as_deref() == Some(text.as_str()) {
                    return;
                }
                self.last_thinking = Some(text.clone());
                *seq += 1;
                out.push(TranscriptBlock::Thinking {
                    id: format!("codex-ev-th-{seq}"),
                    seq: *seq,
                    ts,
                    text,
                    duration_ms: None,
                    truncated: truncated.then_some(true),
                });
            }
            "agent_message" => {
                let raw = payload
                    .get("message")
                    .or_else(|| payload.get("text"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if raw.trim().is_empty() || self.last_submessage.as_deref() == Some(raw) {
                    return;
                }
                self.last_submessage = Some(raw.to_string());
                let phase = parse_phase(payload.get("phase").and_then(Value::as_str));
                *seq += 1;
                out.push(TranscriptBlock::Submessage {
                    id: format!("codex-ev-msg-{seq}"),
                    seq: *seq,
                    ts,
                    text: raw.to_string(),
                    phase,
                });
            }
            "error" | "turn_aborted" => {
                let raw = payload
                    .get("message")
                    .or_else(|| payload.get("reason"))
                    .and_then(Value::as_str)
                    .unwrap_or("Codex error");
                if !raw.trim().is_empty() {
                    *seq += 1;
                    out.push(TranscriptBlock::Error {
                        id: format!("codex-ev-err-{seq}"),
                        seq: *seq,
                        ts,
                        text: raw.to_string(),
                    });
                }
            }
            _ => {}
        }
    }
}

fn parse_phase(phase: Option<&str>) -> Option<SubmessagePhase> {
    match phase {
        Some("commentary") => Some(SubmessagePhase::Commentary),
        Some("final_answer" | "final") => Some(SubmessagePhase::Final),
        _ => None,
    }
}
