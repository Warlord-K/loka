use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use loka_shared::transcripts::{
    valid_cli_session_id, valid_root_blob_id, ReadTranscriptRequest, SubmessagePhase,
    TranscriptBlock, TranscriptResponse, TranscriptState, DEFAULT_TRANSCRIPT_LIMIT,
    MAX_PAGE_BYTES, MAX_TRANSCRIPT_LIMIT,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection};

use super::confinement::{resolve_cursor_store, TranscriptRoots};
use super::redact::Layer1Redactor;
use super::{
    clip_json_value, clip_text, MAX_THINKING_CHARS, MAX_TOOL_INPUT_CHARS, MAX_TOOL_OUTPUT_CHARS,
};

const MAX_CURSOR_BLOBS: usize = 4096;
const BUSY_TIMEOUT_SECS: u64 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum CursorDir {
    Fwd,
    Back,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CursorPageToken {
    i: usize,
    d: CursorDir,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    p: Option<usize>,
}

fn encode_token(token: &CursorPageToken) -> Option<String> {
    serde_json::to_vec(token)
        .ok()
        .map(|bytes| URL_SAFE_NO_PAD.encode(bytes))
}

fn decode_token(raw: &str) -> Option<CursorPageToken> {
    if raw.is_empty() || raw.len() > 256 {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    serde_json::from_slice(&bytes).ok()
}

struct CursorMeta {
    latest_root: Option<String>,
    has_encryption_key: bool,
}

async fn open_store_ro(path: &Path) -> Option<sqlx::SqliteConnection> {
    SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .immutable(false)
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(BUSY_TIMEOUT_SECS))
        .connect()
        .await
        .ok()
}

fn decode_hex_bytes(raw: &str) -> Option<Vec<u8>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.len().is_multiple_of(2) {
        return None;
    }
    (0..trimmed.len())
        .step_by(2)
        .map(|i| trimmed.get(i..i + 2).and_then(|pair| u8::from_str_radix(pair, 16).ok()))
        .collect()
}

fn encode_hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

async fn read_meta(conn: &mut sqlx::SqliteConnection) -> Option<CursorMeta> {
    let raw: String = sqlx::query_scalar("SELECT value FROM meta WHERE key = '0'")
        .fetch_optional(&mut *conn)
        .await
        .ok()??;
    let json_val: Value = if let Some(bytes) = decode_hex_bytes(&raw) {
        serde_json::from_slice(&bytes).ok()?
    } else {
        serde_json::from_str(&raw).ok()?
    };
    let latest_root = json_val
        .get("latestRootBlobId")
        .and_then(Value::as_str)
        .filter(|id| valid_root_blob_id(id))
        .map(|id| id.to_ascii_lowercase());
    let has_encryption_key = json_val
        .get("blobEncryptionKey")
        .is_some_and(|v| !v.is_null() && v.as_str().is_none_or(|s| !s.is_empty()));
    Some(CursorMeta {
        latest_root,
        has_encryption_key,
    })
}

async fn fetch_blob(conn: &mut sqlx::SqliteConnection, id: &str) -> Option<Vec<u8>> {
    sqlx::query_scalar("SELECT data FROM blobs WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await
        .ok()?
}

pub async fn capture_root_in(roots: &TranscriptRoots, cli_session_id: &str) -> Option<String> {
    if !valid_cli_session_id(cli_session_id) {
        return None;
    }
    let store_path = resolve_cursor_store(roots, cli_session_id)?;
    let mut conn = open_store_ro(&store_path).await?;
    let meta = read_meta(&mut conn).await;
    let _ = conn.close().await;
    meta.and_then(|m| m.latest_root)
}

pub(crate) fn decode_protobuf_root_hashes(data: &[u8]) -> Result<Vec<String>, ()> {
    let mut hashes = Vec::new();
    let mut idx = 0usize;
    while idx < data.len() {
        let tag = read_varint(data, &mut idx)?;
        let field_number = tag >> 3;
        let wire_type = tag & 0x07;
        if field_number == 0 {
            return Err(());
        }
        match wire_type {
            0 => {
                let _ = read_varint(data, &mut idx)?;
            }
            1 => {
                if idx + 8 > data.len() {
                    return Err(());
                }
                idx += 8;
            }
            2 => {
                let len = read_varint(data, &mut idx)? as usize;
                if idx.checked_add(len).is_none_or(|end| end > data.len()) {
                    return Err(());
                }
                let slice = &data[idx..idx + len];
                idx += len;
                if field_number == 1 && len == 32 {
                    hashes.push(encode_hex_lower(slice));
                }
            }
            5 => {
                if idx + 4 > data.len() {
                    return Err(());
                }
                idx += 4;
            }
            _ => return Err(()),
        }
    }
    Ok(hashes)
}

fn read_varint(data: &[u8], idx: &mut usize) -> Result<u64, ()> {
    let mut result: u64 = 0;
    let mut shift: u32 = 0;
    while *idx < data.len() {
        let byte = data[*idx];
        *idx += 1;
        if shift >= 64 {
            return Err(());
        }
        result |= u64::from(byte & 0x7f) << shift;
        if (byte & 0x80) == 0 {
            return Ok(result);
        }
        shift += 7;
    }
    Err(())
}

fn diff_root_hashes(start_hashes: &[String], end_hashes: &[String]) -> Vec<String> {
    if end_hashes.len() >= start_hashes.len() && end_hashes[..start_hashes.len()] == *start_hashes {
        return end_hashes[start_hashes.len()..].to_vec();
    }
    let seen: HashSet<&str> = start_hashes.iter().map(String::as_str).collect();
    end_hashes
        .iter()
        .filter(|hash| !seen.contains(hash.as_str()))
        .cloned()
        .collect()
}

fn strip_private_fields(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.remove("providerOptions");
            map.remove("blobEncryptionKey");
            for entry in map.values_mut() {
                strip_private_fields(entry);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_private_fields(item);
            }
        }
        _ => {}
    }
}

fn extract_timestamp(entry: &Value) -> Option<String> {
    for key in ["timestamp", "createdAt", "created_at"] {
        if let Some(s) = entry.get(key).and_then(Value::as_str) {
            return Some(s.to_string());
        }
        if let Some(ms) = entry.get(key).and_then(Value::as_i64) {
            if let Some(dt) = DateTime::<Utc>::from_timestamp_millis(ms) {
                return Some(dt.to_rfc3339());
            }
        }
    }
    None
}

fn extract_tool_result_text(value: Option<&Value>) -> String {
    match value {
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
        Some(Value::Object(map)) => {
            if let Some(text) = map.get("text").and_then(Value::as_str) {
                return text.to_string();
            }
            if let Some(val) = map.get("value") {
                return extract_tool_result_text(Some(val));
            }
            if let Some(val) = map.get("output") {
                return extract_tool_result_text(Some(val));
            }
            Value::Object(map.clone()).to_string()
        }
        Some(other) => other.to_string(),
    }
}

fn feed_cursor_message(
    entry: &mut Value,
    blob_id: &str,
    include_thinking: bool,
    pending_tools: &mut HashMap<String, usize>,
    seq: &mut u64,
    out: &mut Vec<TranscriptBlock>,
) {
    strip_private_fields(entry);
    let ts = extract_timestamp(entry);
    let role = entry.get("role").and_then(Value::as_str).unwrap_or_default();
    let short_id = &blob_id[..blob_id.len().min(12)];

    match role {
        "assistant" => {
            if let Some(text) = entry.get("content").and_then(Value::as_str) {
                if !text.trim().is_empty() {
                    *seq += 1;
                    out.push(TranscriptBlock::Submessage {
                        id: format!("cur-{short_id}-tx-0"),
                        seq: *seq,
                        ts,
                        text: text.to_string(),
                        phase: Some(SubmessagePhase::Final),
                    });
                }
                return;
            }
            let Some(blocks) = entry.get("content").and_then(Value::as_array) else {
                return;
            };
            let has_tool_call = blocks.iter().any(|b| {
                matches!(
                    b.get("type").and_then(Value::as_str),
                    Some("tool-call" | "tool_use" | "toolCall")
                )
            });
            for (idx, block) in blocks.iter().enumerate() {
                match block.get("type").and_then(Value::as_str) {
                    Some("reasoning" | "thinking") if include_thinking => {
                        let raw = block
                            .get("text")
                            .and_then(Value::as_str)
                            .or_else(|| block.get("reasoning").and_then(Value::as_str))
                            .or_else(|| block.get("thinking").and_then(Value::as_str))
                            .unwrap_or_default();
                        if raw.trim().is_empty() {
                            continue;
                        }
                        let (text, truncated) = clip_text(raw, MAX_THINKING_CHARS);
                        let duration_ms = block
                            .get("durationMs")
                            .or_else(|| block.get("duration_ms"))
                            .and_then(Value::as_u64);
                        *seq += 1;
                        out.push(TranscriptBlock::Thinking {
                            id: format!("cur-{short_id}-th-{idx}"),
                            seq: *seq,
                            ts: ts.clone(),
                            text,
                            duration_ms,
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
                            id: format!("cur-{short_id}-tx-{idx}"),
                            seq: *seq,
                            ts: ts.clone(),
                            text: raw.to_string(),
                            phase,
                        });
                    }
                    Some("tool-call" | "tool_use" | "toolCall") => {
                        let call_id = block
                            .get("toolCallId")
                            .or_else(|| block.get("id"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("cur-{short_id}-tc-{idx}"));
                        let tool = block
                            .get("toolName")
                            .or_else(|| block.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_string();
                        let raw_input = block
                            .get("args")
                            .or_else(|| block.get("input"))
                            .or_else(|| block.get("arguments"));
                        let mut parsed_input = match raw_input {
                            Some(Value::String(raw)) => serde_json::from_str::<Value>(raw)
                                .unwrap_or_else(|_| Value::String(raw.clone())),
                            Some(other) => other.clone(),
                            None => json!({}),
                        };
                        strip_private_fields(&mut parsed_input);
                        let (input, input_truncated) =
                            clip_json_value(parsed_input, MAX_TOOL_INPUT_CHARS);
                        let intent = block
                            .get("intent")
                            .and_then(Value::as_str)
                            .map(str::to_string);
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
                        pending_tools.insert(call_id, pos);
                    }
                    _ => {}
                }
            }
        }
        "tool" => {
            let Some(blocks) = entry.get("content").and_then(Value::as_array) else {
                return;
            };
            for (idx, block) in blocks.iter().enumerate() {
                if !matches!(
                    block.get("type").and_then(Value::as_str),
                    Some("tool-result" | "tool_result" | "toolResult")
                ) {
                    continue;
                }
                let call_id = block
                    .get("toolCallId")
                    .or_else(|| block.get("tool_use_id"))
                    .or_else(|| block.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let raw_output = extract_tool_result_text(
                    block
                        .get("result")
                        .or_else(|| block.get("output"))
                        .or_else(|| block.get("content")),
                );
                let (output, truncated) = clip_text(&raw_output, MAX_TOOL_OUTPUT_CHARS);
                let is_error = block
                    .get("isError")
                    .or_else(|| block.get("is_error"))
                    .and_then(Value::as_bool);
                let duration_ms = block
                    .get("durationMs")
                    .or_else(|| block.get("duration_ms"))
                    .and_then(Value::as_u64);
                if let Some(&pos) = pending_tools.get(call_id) {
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
                let tool = block
                    .get("toolName")
                    .or_else(|| block.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool_result")
                    .to_string();
                *seq += 1;
                out.push(TranscriptBlock::Tool {
                    id: if call_id.is_empty() {
                        format!("cur-{short_id}-tr-{idx}")
                    } else {
                        call_id.to_string()
                    },
                    seq: *seq,
                    ts: ts.clone(),
                    tool,
                    intent: None,
                    input: json!({}),
                    output: Some(output),
                    duration_ms,
                    is_error,
                    truncated: truncated.then_some(true),
                });
            }
        }
        "error" => {
            let text = entry
                .get("error")
                .and_then(Value::as_str)
                .or_else(|| entry.get("content").and_then(Value::as_str))
                .unwrap_or("Cursor error");
            if !text.trim().is_empty() {
                *seq += 1;
                out.push(TranscriptBlock::Error {
                    id: format!("cur-{short_id}-err-{seq}"),
                    seq: *seq,
                    ts,
                    text: text.to_string(),
                });
            }
        }
        _ => {}
    }
}

pub async fn read_cursor_transcript_in(
    roots: &TranscriptRoots,
    request: &ReadTranscriptRequest,
    redactor: &Layer1Redactor,
) -> TranscriptResponse {
    if !valid_cli_session_id(&request.cli_session_id) {
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    }
    let Some(store_path) = resolve_cursor_store(roots, &request.cli_session_id) else {
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    };
    let Some(mut conn) = open_store_ro(&store_path).await else {
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    };
    let Some(meta) = read_meta(&mut conn).await else {
        let _ = conn.close().await;
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    };

    let span_end_root = request
        .span
        .as_ref()
        .and_then(|s| s.end_root.as_deref())
        .filter(|id| valid_root_blob_id(id))
        .map(str::to_ascii_lowercase);
    let span_start_root = request
        .span
        .as_ref()
        .and_then(|s| s.start_root.as_deref())
        .filter(|id| valid_root_blob_id(id))
        .map(str::to_ascii_lowercase);

    let (end_root_id, end_root_bytes) = if let Some(candidate) = &span_end_root {
        if let Some(bytes) = fetch_blob(&mut conn, candidate).await {
            (candidate.clone(), bytes)
        } else if let Some(latest) = &meta.latest_root {
            let Some(bytes) = fetch_blob(&mut conn, latest).await else {
                let _ = conn.close().await;
                return TranscriptResponse::empty(TranscriptState::Missing, None);
            };
            (latest.clone(), bytes)
        } else {
            let _ = conn.close().await;
            return TranscriptResponse::empty(TranscriptState::Missing, None);
        }
    } else if let Some(latest) = &meta.latest_root {
        let Some(bytes) = fetch_blob(&mut conn, latest).await else {
            let _ = conn.close().await;
            return TranscriptResponse::empty(TranscriptState::Missing, None);
        };
        (latest.clone(), bytes)
    } else {
        let _ = conn.close().await;
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    };

    let Ok(end_hashes) = decode_protobuf_root_hashes(&end_root_bytes) else {
        let _ = conn.close().await;
        return TranscriptResponse::empty(TranscriptState::Encrypted, None);
    };
    if end_hashes.is_empty() && !end_root_bytes.is_empty() && meta.has_encryption_key {
        let _ = conn.close().await;
        return TranscriptResponse::empty(TranscriptState::Encrypted, None);
    }

    let selected_hashes = if let Some(start_id) = &span_start_root {
        if start_id == &end_root_id {
            Vec::new()
        } else if let Some(start_bytes) = fetch_blob(&mut conn, start_id).await {
            if let Ok(start_hashes) = decode_protobuf_root_hashes(&start_bytes) {
                diff_root_hashes(&start_hashes, &end_hashes)
            } else {
                end_hashes
            }
        } else {
            end_hashes
        }
    } else {
        end_hashes
    };

    let decoded_cursor = request.cursor.as_deref().and_then(decode_token);
    let is_tail_or_back = request.cursor.as_deref() == Some("tail")
        || matches!(decoded_cursor.as_ref().map(|t| t.d), Some(CursorDir::Back));
    let blob_window = select_cursor_blob_window(&selected_hashes, is_tail_or_back, MAX_CURSOR_BLOBS);

    let mut all_blocks: Vec<TranscriptBlock> = Vec::new();
    let mut pending_tools: HashMap<String, usize> = HashMap::new();
    let mut seq: u64 = 0;
    let mut json_blobs: usize = 0;
    let mut non_json_blobs: usize = 0;

    for blob_id in blob_window {
        let Some(bytes) = fetch_blob(&mut conn, blob_id).await else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            non_json_blobs += 1;
            continue;
        };
        let Ok(mut entry) = serde_json::from_str::<Value>(text) else {
            non_json_blobs += 1;
            continue;
        };
        json_blobs += 1;
        feed_cursor_message(
            &mut entry,
            blob_id,
            request.include_thinking,
            &mut pending_tools,
            &mut seq,
            &mut all_blocks,
        );
    }
    let _ = conn.close().await;

    if non_json_blobs > 0 && (meta.has_encryption_key || json_blobs == 0) {
        return TranscriptResponse::empty(TranscriptState::Encrypted, None);
    }

    let limit = if request.limit == 0 {
        DEFAULT_TRANSCRIPT_LIMIT
    } else {
        request.limit.min(MAX_TRANSCRIPT_LIMIT)
    };
    let total = all_blocks.len();

    let mut response = if request.cursor.as_deref() == Some("tail") {
        paginate_backward(&all_blocks, total, limit)
    } else if let Some(token) = decoded_cursor {
        match token.d {
            CursorDir::Back => paginate_backward(&all_blocks, token.i.min(total), limit),
            CursorDir::Fwd => paginate_forward(&all_blocks, token.i.min(total), token.p, limit),
        }
    } else {
        paginate_forward(&all_blocks, 0, None, limit)
    };

    redactor.redact_response(&mut response);
    response
}

pub(crate) fn select_cursor_blob_window(
    hashes: &[String],
    tail_window: bool,
    cap: usize,
) -> &[String] {
    if hashes.len() <= cap {
        return hashes;
    }
    if tail_window {
        &hashes[hashes.len() - cap..]
    } else {
        &hashes[..cap]
    }
}

fn block_wire_size(block: &TranscriptBlock) -> usize {
    serde_json::to_vec(block).map(|v| v.len()).unwrap_or(256)
}

fn paginate_forward(
    all_blocks: &[TranscriptBlock],
    start: usize,
    prev_start: Option<usize>,
    limit: usize,
) -> TranscriptResponse {
    let total = all_blocks.len();
    let mut items = Vec::new();
    let mut bytes = 0usize;
    let mut idx = start;
    while idx < total && items.len() < limit {
        let size = block_wire_size(&all_blocks[idx]);
        if !items.is_empty() && bytes + size > MAX_PAGE_BYTES {
            break;
        }
        bytes += size;
        items.push(all_blocks[idx].clone());
        idx += 1;
    }
    let has_more = idx < total;
    let next_cursor = has_more
        .then(|| {
            encode_token(&CursorPageToken {
                i: idx,
                d: CursorDir::Fwd,
                p: Some(start),
            })
        })
        .flatten();
    let prev_cursor = prev_start
        .and_then(|p| {
            encode_token(&CursorPageToken {
                i: p.min(total),
                d: CursorDir::Fwd,
                p: None,
            })
        });
    TranscriptResponse {
        state: TranscriptState::Ok,
        device: None,
        items,
        next_cursor,
        prev_cursor,
        has_more,
    }
}

fn paginate_backward(
    all_blocks: &[TranscriptBlock],
    end: usize,
    limit: usize,
) -> TranscriptResponse {
    let end = end.min(all_blocks.len());
    let mut selected = Vec::new();
    let mut bytes = 0usize;
    let mut start = end;
    while start > 0 && selected.len() < limit {
        let candidate = &all_blocks[start - 1];
        let size = block_wire_size(candidate);
        if !selected.is_empty() && bytes + size > MAX_PAGE_BYTES {
            break;
        }
        bytes += size;
        selected.push(candidate.clone());
        start -= 1;
    }
    selected.reverse();
    let has_more = start > 0;
    let prev_cursor = has_more
        .then(|| {
            encode_token(&CursorPageToken {
                i: start,
                d: CursorDir::Back,
                p: None,
            })
        })
        .flatten();
    TranscriptResponse {
        state: TranscriptState::Ok,
        device: None,
        items: selected,
        next_cursor: None,
        prev_cursor,
        has_more,
    }
}
