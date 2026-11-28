use std::collections::HashMap;

use loka_shared::transcripts::{SubmessagePhase, TranscriptBlock};
use serde_json::{json, Value};

use super::{
    clip_json_value, clip_text, SeededTool, MAX_THINKING_CHARS, MAX_TOOL_INPUT_CHARS,
    MAX_TOOL_OUTPUT_CHARS,
};

pub struct ClaudeParser {
    pending_tools: HashMap<String, (usize, u64)>,
    seeded_tools: HashMap<String, SeededTool>,
}

impl ClaudeParser {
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
        if entry.get("type").and_then(Value::as_str) != Some("user") {
            return false;
        }
        let Some(blocks) = entry.pointer("/message/content").and_then(Value::as_array) else {
            return false;
        };
        let mut matched = 0usize;
        for block in blocks {
            if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                continue;
            }
            let id = block
                .get("tool_use_id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            if !self.pending_tools.contains_key(id) {
                return false;
            }
            matched += 1;
        }
        matched > 0
    }

    pub fn seed_from_entry(&mut self, entry: &Value) {
        match entry.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                let Some(blocks) = entry.pointer("/message/content").and_then(Value::as_array) else {
                    return;
                };
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
                        continue;
                    }
                    let Some(tool_id) = block.get("id").and_then(Value::as_str) else {
                        continue;
                    };
                    let tool = block
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string();
                    let raw_input = block.get("input").cloned().unwrap_or_else(|| json!({}));
                    let (input, truncated) = clip_json_value(raw_input, MAX_TOOL_INPUT_CHARS);
                    self.seeded_tools.insert(
                        tool_id.to_string(),
                        SeededTool {
                            tool,
                            intent: None,
                            input,
                            truncated: truncated.then_some(true),
                        },
                    );
                }
            }
            Some("user") => {
                let Some(blocks) = entry.pointer("/message/content").and_then(Value::as_array) else {
                    return;
                };
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        if let Some(id) = block.get("tool_use_id").and_then(Value::as_str) {
                            self.seeded_tools.remove(id);
                        }
                    }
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
        if entry_type.starts_with("api-request") || entry_type == "serverClassifierRequest" {
            return;
        }
        let ts = Self::line_timestamp(entry);
        let entry_id = entry
            .get("uuid")
            .and_then(Value::as_str)
            .or_else(|| entry.pointer("/message/id").and_then(Value::as_str))
            .unwrap_or("claude");

        if entry_type == "error" || entry.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true) {
            let text = entry
                .pointer("/error/message")
                .and_then(Value::as_str)
                .or_else(|| entry.get("error").and_then(Value::as_str))
                .or_else(|| entry.pointer("/message/content").and_then(Value::as_str))
                .unwrap_or("Claude Code error");
            if !text.trim().is_empty() {
                *seq += 1;
                out.push(TranscriptBlock::Error {
                    id: format!("{entry_id}-err-{seq}"),
                    seq: *seq,
                    ts,
                    text: text.to_string(),
                });
            }
            return;
        }

        match entry_type {
            "assistant" => {
                let Some(blocks) = entry.pointer("/message/content").and_then(Value::as_array) else {
                    return;
                };
                let thinking_duration_ms = entry
                    .get("thinkingDurationMs")
                    .and_then(Value::as_u64)
                    .or_else(|| entry.pointer("/message/thinkingDurationMs").and_then(Value::as_u64))
                    .or_else(|| entry.pointer("/thinkingMetadata/durationMs").and_then(Value::as_u64));
                let has_tool_use = blocks
                    .iter()
                    .any(|b| b.get("type").and_then(Value::as_str) == Some("tool_use"));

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
                                duration_ms: thinking_duration_ms,
                                truncated: truncated.then_some(true),
                            });
                        }
                        Some("text") => {
                            let raw = block.get("text").and_then(Value::as_str).unwrap_or_default();
                            if raw.trim().is_empty() {
                                continue;
                            }
                            let phase = Some(if has_tool_use {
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
                        Some("tool_use") => {
                            let tool_id = block
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| format!("{entry_id}-tu-{idx}"));
                            let tool = block
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_string();
                            let raw_input = block.get("input").cloned().unwrap_or_else(|| json!({}));
                            let (input, input_truncated) =
                                clip_json_value(raw_input, MAX_TOOL_INPUT_CHARS);
                            *seq += 1;
                            let out_idx = out.len();
                            out.push(TranscriptBlock::Tool {
                                id: tool_id.clone(),
                                seq: *seq,
                                ts: ts.clone(),
                                tool,
                                intent: None,
                                input,
                                output: None,
                                duration_ms: None,
                                is_error: None,
                                truncated: input_truncated.then_some(true),
                            });
                            self.pending_tools.insert(tool_id, (out_idx, line_offset));
                        }
                        _ => {}
                    }
                }
            }
            "user" => {
                let Some(blocks) = entry.pointer("/message/content").and_then(Value::as_array) else {
                    return;
                };
                let duration_ms = entry
                    .pointer("/toolUseResult/durationMs")
                    .and_then(Value::as_u64);
                for (idx, block) in blocks.iter().enumerate() {
                    if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                        continue;
                    }
                    let tool_use_id = block
                        .get("tool_use_id")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let raw_output = extract_tool_result_text(block.get("content"));
                    let (output, truncated) = clip_text(&raw_output, MAX_TOOL_OUTPUT_CHARS);
                    let is_error = block.get("is_error").and_then(Value::as_bool);
                    if let Some((pos, _)) = self.pending_tools.remove(tool_use_id) {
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
                            continue;
                        }
                    }
                    let seeded = self.seeded_tools.remove(tool_use_id);
                    let merged_truncated =
                        truncated || seeded.as_ref().and_then(|s| s.truncated) == Some(true);
                    let (tool_name, intent, input) = match seeded {
                        Some(meta) => (meta.tool, meta.intent, meta.input),
                        None => ("tool_result".to_string(), None, json!({})),
                    };
                    *seq += 1;
                    out.push(TranscriptBlock::Tool {
                        id: if tool_use_id.is_empty() {
                            format!("{entry_id}-tr-{idx}")
                        } else {
                            tool_use_id.to_string()
                        },
                        seq: *seq,
                        ts: ts.clone(),
                        tool: tool_name,
                        intent,
                        input,
                        output: Some(output),
                        duration_ms,
                        is_error,
                        truncated: merged_truncated.then_some(true),
                    });
                }
            }
            _ => {}
        }
    }
}

fn extract_tool_result_text(content: Option<&Value>) -> String {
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
