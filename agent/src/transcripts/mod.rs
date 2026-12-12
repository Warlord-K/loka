pub mod claude;
pub mod codex;
pub mod confinement;
pub mod cursor;
pub mod omp;
pub mod redact;

use std::io::{BufRead, BufReader, Seek, SeekFrom};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, Utc};
use loka_shared::transcripts::{
    valid_cli_session_id, ReadTranscriptRequest, TranscriptBlock, TranscriptResponse,
    TranscriptSpan, TranscriptState, DEFAULT_TRANSCRIPT_LIMIT, MAX_PAGE_BYTES,
    MAX_TRANSCRIPT_LIMIT,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use self::claude::ClaudeParser;
use self::codex::CodexParser;
use self::confinement::{open_transcript, TranscriptRoots};
use self::omp::OmpParser;
use self::redact::Layer1Redactor;

pub const MAX_THINKING_CHARS: usize = 32_768;
pub const MAX_TOOL_INPUT_CHARS: usize = 16_384;
pub const MAX_TOOL_OUTPUT_CHARS: usize = 16_384;
const MAX_LINE_BYTES: usize = 2 * 1024 * 1024;
const WINDOW_PAD_SECS: i64 = 5;
const MAX_WINDOW_SKIP_BYTES: usize = 4 * 1024 * 1024;
const MAX_PAIR_LOOKAHEAD_LINES: usize = 8;
const MAX_BACK_CHUNKS: usize = 4;

pub(crate) struct SeededTool {
    pub tool: String,
    pub intent: Option<String>,
    pub input: Value,
    pub truncated: Option<bool>,
}

pub(crate) fn clip_text(raw: &str, max_chars: usize) -> (String, bool) {
    let mut chars = raw.chars();
    let clipped: String = chars.by_ref().take(max_chars).collect();
    let truncated = chars.next().is_some();
    (clipped, truncated)
}

pub(crate) fn clip_json_value(value: Value, max_chars: usize) -> (Value, bool) {
    if let Ok(serialized) = serde_json::to_string(&value) {
        if serialized.chars().count() <= max_chars {
            return (value, false);
        }
    }
    let mut budget = max_chars.saturating_sub(64);
    let mut truncated = false;
    let clipped = clip_json_walk(value, &mut budget, &mut truncated);
    if let Ok(serialized) = serde_json::to_string(&clipped) {
        if serialized.chars().count() <= max_chars {
            return (clipped, truncated);
        }
        let (raw, _) = clip_text(&serialized, max_chars);
        return (Value::String(raw), true);
    }
    (clipped, true)
}

fn approx_json_len(value: &Value) -> usize {
    match value {
        Value::String(s) => s.len(),
        Value::Array(items) => items.len().saturating_mul(16),
        Value::Object(map) => map.len().saturating_mul(24),
        _ => 8,
    }
}

fn clip_json_walk(value: Value, budget: &mut usize, truncated: &mut bool) -> Value {
    match value {
        Value::String(text) => {
            let len = text.chars().count();
            if len <= *budget {
                *budget = budget.saturating_sub(len + 2);
                Value::String(text)
            } else {
                let take = *budget;
                *budget = 0;
                *truncated = true;
                let (clipped, _) = clip_text(&text, take);
                Value::String(clipped)
            }
        }
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len().min(64));
            for item in items {
                if *budget == 0 {
                    *truncated = true;
                    break;
                }
                *budget = budget.saturating_sub(2);
                out.push(clip_json_walk(item, budget, truncated));
            }
            Value::Array(out)
        }
        Value::Object(map) => {
            let mut entries: Vec<(String, Value)> = map.into_iter().collect();
            entries.sort_by_key(|(_, val)| approx_json_len(val));
            let mut out = serde_json::Map::new();
            for (key, val) in entries {
                let overhead = key.chars().count() + 6;
                if *budget <= overhead {
                    *truncated = true;
                    break;
                }
                *budget = budget.saturating_sub(overhead);
                out.insert(key, clip_json_walk(val, budget, truncated));
            }
            Value::Object(out)
        }
        other => {
            *budget = budget.saturating_sub(8);
            other
        }
    }
}

pub fn supports_jsonl_span(cli_backend: &str) -> bool {
    crate::cli::registry()
        .for_cli(cli_backend)
        .is_some_and(|adapter| adapter.capabilities().transcript_kind == crate::cli::TranscriptKind::Jsonl)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranscriptStart {
    Byte(u64),
    CursorRoot(Option<String>),
}

impl TranscriptStart {
    pub fn initial_span(&self) -> TranscriptSpan {
        match self {
            Self::Byte(start) => TranscriptSpan {
                start_byte: Some(*start),
                ..Default::default()
            },
            Self::CursorRoot(root) => TranscriptSpan {
                start_root: root.clone(),
                ..Default::default()
            },
        }
    }
}

pub async fn capture_start(cli_backend: &str, cli_session_id: Option<&str>) -> Option<TranscriptStart> {
    capture_start_in(&TranscriptRoots::from_env(), cli_backend, cli_session_id).await
}

pub async fn capture_start_in(
    roots: &TranscriptRoots,
    cli_backend: &str,
    cli_session_id: Option<&str>,
) -> Option<TranscriptStart> {
    match crate::cli::registry()
        .for_cli(cli_backend)
        .map(|adapter| adapter.capabilities().transcript_kind)
    {
        Some(crate::cli::TranscriptKind::Jsonl) => {
            capture_start_byte_in(roots, cli_backend, cli_session_id).map(TranscriptStart::Byte)
        }
        Some(crate::cli::TranscriptKind::CursorSqlite) => {
            let root = match cli_session_id.filter(|id| valid_cli_session_id(id)) {
                Some(sid) => cursor::capture_root_in(roots, sid).await,
                None => None,
            };
            Some(TranscriptStart::CursorRoot(root))
        }
        _ => None,
    }
}

pub async fn capture_span_async(
    cli_backend: &str,
    cli_session_id: Option<&str>,
    start: Option<&TranscriptStart>,
) -> Option<TranscriptSpan> {
    capture_span_async_in(&TranscriptRoots::from_env(), cli_backend, cli_session_id, start).await
}

pub async fn capture_span_async_in(
    roots: &TranscriptRoots,
    cli_backend: &str,
    cli_session_id: Option<&str>,
    start: Option<&TranscriptStart>,
) -> Option<TranscriptSpan> {
    match crate::cli::registry()
        .for_cli(cli_backend)
        .map(|adapter| adapter.capabilities().transcript_kind)
    {
        Some(crate::cli::TranscriptKind::Jsonl) => {
            let start_byte = match start {
                Some(TranscriptStart::Byte(byte)) => Some(*byte),
                _ => None,
            };
            capture_span_in(roots, cli_backend, cli_session_id, start_byte)
        }
        Some(crate::cli::TranscriptKind::CursorSqlite) => {
            let sid = cli_session_id.filter(|id| valid_cli_session_id(id))?;
            let end_root = cursor::capture_root_in(roots, sid).await?;
            let start_root = match start {
                Some(TranscriptStart::CursorRoot(root)) => root.clone(),
                _ => None,
            };
            Some(TranscriptSpan::root_range(start_root, Some(end_root)))
        }
        _ => None,
    }
}

pub fn capture_start_byte_in(
    roots: &TranscriptRoots,
    cli_backend: &str,
    cli_session_id: Option<&str>,
) -> Option<u64> {
    if !supports_jsonl_span(cli_backend) {
        return None;
    }
    let Some(sid) = cli_session_id.filter(|id| valid_cli_session_id(id)) else {
        return Some(0);
    };
    Some(
        open_transcript(roots, cli_backend, sid)
            .map(|file| file.len)
            .unwrap_or(0),
    )
}

pub fn capture_span_in(
    roots: &TranscriptRoots,
    cli_backend: &str,
    cli_session_id: Option<&str>,
    start_byte: Option<u64>,
) -> Option<TranscriptSpan> {
    if !supports_jsonl_span(cli_backend) {
        return None;
    }
    let sid = cli_session_id.filter(|id| valid_cli_session_id(id))?;
    let start = start_byte.unwrap_or(0);
    let end = open_transcript(roots, cli_backend, sid)?.len;
    if end >= start {
        Some(TranscriptSpan::byte_range(start, end))
    } else {
        Some(TranscriptSpan::byte_range(0, end))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum CursorMode {
    Span,
    Window,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum PageDir {
    Fwd,
    Back,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PageCursor {
    o: u64,
    s: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    p: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ps: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    po: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    d: Option<PageDir>,
    m: CursorMode,
}

fn encode_cursor(cursor: &PageCursor) -> Option<String> {
    serde_json::to_vec(cursor)
        .ok()
        .map(|bytes| URL_SAFE_NO_PAD.encode(bytes))
}

fn decode_cursor(raw: &str) -> Option<PageCursor> {
    if raw.is_empty() || raw.len() > 256 {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(crate) enum Parser {
    Claude(ClaudeParser),
    Codex(CodexParser),
    Omp(OmpParser),
}

impl Parser {
    pub(crate) fn claude() -> Self {
        Self::Claude(ClaudeParser::new())
    }

    pub(crate) fn codex() -> Self {
        Self::Codex(CodexParser::new())
    }

    pub(crate) fn omp() -> Self {
        Self::Omp(OmpParser::new())
    }

    fn for_backend(backend: &str) -> Option<Self> {
        crate::cli::registry()
            .for_cli(backend)
            .and_then(|adapter| adapter.transcript_parser())
    }

    fn line_timestamp(&self, entry: &Value) -> Option<DateTime<Utc>> {
        let raw = match self {
            Self::Claude(_) => ClaudeParser::line_timestamp(entry),
            Self::Codex(_) => CodexParser::line_timestamp(entry),
            Self::Omp(_) => OmpParser::line_timestamp(entry),
        }?;
        DateTime::parse_from_rfc3339(&raw)
            .ok()
            .map(|dt| dt.with_timezone(&Utc))
    }

    fn earliest_pending_offset(&self) -> Option<u64> {
        match self {
            Self::Claude(parser) => parser.earliest_pending_offset(),
            Self::Codex(parser) => parser.earliest_pending_offset(),
            Self::Omp(parser) => parser.earliest_pending_offset(),
        }
    }

    fn is_matching_tool_result_only(&self, entry: &Value) -> bool {
        match self {
            Self::Claude(parser) => parser.is_matching_tool_result_only(entry),
            Self::Codex(parser) => parser.is_matching_tool_result_only(entry),
            Self::Omp(parser) => parser.is_matching_tool_result_only(entry),
        }
    }

    fn seed_from_entry(&mut self, entry: &Value) {
        match self {
            Self::Claude(parser) => parser.seed_from_entry(entry),
            Self::Codex(parser) => parser.seed_from_entry(entry),
            Self::Omp(parser) => parser.seed_from_entry(entry),
        }
    }

    fn feed(
        &mut self,
        entry: &Value,
        line_offset: u64,
        include_thinking: bool,
        seq: &mut u64,
        out: &mut Vec<TranscriptBlock>,
    ) {
        match self {
            Self::Claude(parser) => parser.feed(entry, line_offset, include_thinking, seq, out),
            Self::Codex(parser) => parser.feed(entry, line_offset, include_thinking, seq, out),
            Self::Omp(parser) => parser.feed(entry, line_offset, include_thinking, seq, out),
        }
    }

    fn finish(
        &mut self,
        include_thinking: bool,
        seq: &mut u64,
        out: &mut Vec<TranscriptBlock>,
    ) -> Option<u64> {
        match self {
            Self::Claude(parser) => parser.finish(include_thinking, seq, out),
            Self::Codex(_) | Self::Omp(_) => None,
        }
    }
}

pub async fn read_transcript_async(
    request: ReadTranscriptRequest,
    runner_token: Option<String>,
) -> TranscriptResponse {
    if crate::cli::registry()
        .for_cli(&request.cli_backend)
        .is_some_and(|adapter| adapter.capabilities().transcript_kind == crate::cli::TranscriptKind::CursorSqlite)
    {
        let roots = TranscriptRoots::from_env();
        let redactor = Layer1Redactor::for_runner(runner_token.as_deref(), &[]);
        return cursor::read_cursor_transcript_in(&roots, &request, &redactor).await;
    }
    tokio::task::spawn_blocking(move || read_transcript(&request, runner_token.as_deref()))
        .await
        .unwrap_or_else(|_| TranscriptResponse::empty(TranscriptState::Missing, None))
}

pub fn read_transcript(
    request: &ReadTranscriptRequest,
    runner_token: Option<&str>,
) -> TranscriptResponse {
    let redactor = Layer1Redactor::for_runner(runner_token, &[]);
    read_transcript_in(&TranscriptRoots::from_env(), request, &redactor)
}

pub fn read_transcript_in(
    roots: &TranscriptRoots,
    request: &ReadTranscriptRequest,
    redactor: &Layer1Redactor,
) -> TranscriptResponse {
    if !supports_jsonl_span(&request.cli_backend) {
        return TranscriptResponse::empty(TranscriptState::Unsupported, None);
    }
    if !valid_cli_session_id(&request.cli_session_id) {
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    }
    let Some(mut parser) = Parser::for_backend(&request.cli_backend) else {
        return TranscriptResponse::empty(TranscriptState::Unsupported, None);
    };
    let Some(opened) = open_transcript(roots, &request.cli_backend, &request.cli_session_id) else {
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    };
    let limit = if request.limit == 0 {
        DEFAULT_TRANSCRIPT_LIMIT
    } else {
        request.limit.min(MAX_TRANSCRIPT_LIMIT)
    };
    let file_len = opened.len;
    let is_tail = request.cursor.as_deref() == Some("tail");
    let decoded_cursor = if is_tail {
        None
    } else {
        request.cursor.as_deref().and_then(decode_cursor)
    };

    let (mode, range_start, range_end) = match request.span.as_ref().and_then(|s| s.start_byte) {
        Some(start) if start <= file_len => {
            let end = request
                .span
                .as_ref()
                .and_then(|s| s.end_byte)
                .map(|end| end.min(file_len))
                .unwrap_or(file_len);
            if start <= end {
                (CursorMode::Span, start, end)
            } else {
                (CursorMode::Window, 0, file_len)
            }
        }
        _ => (CursorMode::Window, 0, file_len),
    };

    let window_start = request
        .started_at
        .map(|ts| ts - Duration::seconds(WINDOW_PAD_SECS));
    let window_end = request
        .finished_at
        .map(|ts| ts + Duration::seconds(WINDOW_PAD_SECS));

    if is_tail || decoded_cursor.as_ref().is_some_and(|c| c.d == Some(PageDir::Back) && c.m == mode) {
        let target_end = decoded_cursor
            .as_ref()
            .map(|c| c.o.clamp(range_start, range_end))
            .unwrap_or(range_end);
        let mut response = read_jsonl_backward(
            opened.file,
            &request.cli_backend,
            mode,
            range_start,
            target_end,
            window_start,
            window_end,
            request.include_thinking,
            limit,
        );
        redactor.redact_response(&mut response);
        return response;
    }

    let (start_offset, mut seq, prev_cursor, pending_seed_offset) = match decoded_cursor {
        Some(cursor) if cursor.m == mode && cursor.o >= range_start && cursor.o <= range_end => {
            let prev = cursor.p.and_then(|prev_offset| {
                encode_cursor(&PageCursor {
                    o: prev_offset,
                    s: cursor.ps.unwrap_or(0),
                    p: None,
                    ps: None,
                    po: None,
                    d: Some(PageDir::Fwd),
                    m: mode,
                })
            });
            let seed = cursor.po.filter(|po| *po >= range_start && *po < cursor.o);
            (cursor.o, cursor.s, prev, seed)
        }
        _ => (range_start, 0, None, None),
    };
    let start_seq = seq;

    let mut reader = BufReader::new(opened.file);
    let mut line_buf = Vec::new();

    if let Some(seed_start) = pending_seed_offset {
        if reader.seek(SeekFrom::Start(seed_start)).is_ok() {
            let mut seed_pos = seed_start;
            let mut seeded_bytes = 0usize;
            while seed_pos < start_offset && seeded_bytes < MAX_PAGE_BYTES {
                line_buf.clear();
                let remaining = (start_offset - seed_pos) as usize;
                let cap = remaining.min(MAX_LINE_BYTES);
                let Ok(read) = read_line_capped(&mut reader, &mut line_buf, cap) else {
                    break;
                };
                if read == 0 {
                    break;
                }
                seed_pos = seed_pos.saturating_add(read as u64);
                seeded_bytes += read;
                if let Ok(line_str) = std::str::from_utf8(&line_buf) {
                    let trimmed = line_str.trim();
                    if !trimmed.is_empty() {
                        if let Ok(entry) = serde_json::from_str::<Value>(trimmed) {
                            parser.seed_from_entry(&entry);
                        }
                    }
                }
            }
        }
    }

    if reader.seek(SeekFrom::Start(start_offset)).is_err() {
        return TranscriptResponse::empty(TranscriptState::Missing, None);
    }

    let mut pos = start_offset;
    let mut page_bytes: usize = 0;
    let mut skipped_bytes: usize = 0;
    let mut items: Vec<TranscriptBlock> = Vec::new();
    let mut hit_window_end = false;

    while pos < range_end {
        if items.len() >= limit {
            break;
        }
        if page_bytes >= MAX_PAGE_BYTES && !items.is_empty() {
            break;
        }
        if mode == CursorMode::Window && skipped_bytes >= MAX_WINDOW_SKIP_BYTES && items.is_empty() {
            break;
        }
        line_buf.clear();
        let remaining = (range_end - pos) as usize;
        let line_cap = remaining.min(MAX_LINE_BYTES);
        let read = match read_line_capped(&mut reader, &mut line_buf, line_cap) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        let line_start = pos;
        pos = pos.saturating_add(read as u64);

        if mode == CursorMode::Span && page_bytes > 0 && page_bytes + read > MAX_PAGE_BYTES {
            pos = line_start;
            break;
        }

        let Ok(line_str) = std::str::from_utf8(&line_buf) else {
            page_bytes += read;
            continue;
        };
        let trimmed = line_str.trim();
        if trimmed.is_empty() {
            page_bytes += read;
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(trimmed) else {
            page_bytes += read;
            continue;
        };

        if mode == CursorMode::Window {
            if let Some(entry_ts) = parser.line_timestamp(&entry) {
                if let Some(ws) = window_start {
                    if entry_ts < ws {
                        skipped_bytes += read;
                        continue;
                    }
                }
                if let Some(we) = window_end {
                    if entry_ts > we {
                        hit_window_end = true;
                        break;
                    }
                }
            }
        }

        page_bytes += read;
        let before = items.len();
        parser.feed(&entry, line_start, request.include_thinking, &mut seq, &mut items);
        if items.len() > before && items.len() >= limit {
            break;
        }
    }
    if items.len() < limit {
        let _ = parser.finish(request.include_thinking, &mut seq, &mut items);
    }
    if !hit_window_end && pos < range_end && parser.earliest_pending_offset().is_some() {
        let mut lookahead_lines = 0usize;
        while pos < range_end
            && lookahead_lines < MAX_PAIR_LOOKAHEAD_LINES
            && parser.earliest_pending_offset().is_some()
        {
            line_buf.clear();
            let remaining = (range_end - pos) as usize;
            let line_cap = remaining.min(MAX_LINE_BYTES);
            let Ok(read) = read_line_capped(&mut reader, &mut line_buf, line_cap) else {
                break;
            };
            if read == 0 {
                break;
            }
            if page_bytes + read > MAX_PAGE_BYTES {
                break;
            }
            let Ok(line_str) = std::str::from_utf8(&line_buf) else {
                break;
            };
            let trimmed = line_str.trim();
            if trimmed.is_empty() {
                pos = pos.saturating_add(read as u64);
                page_bytes += read;
                lookahead_lines += 1;
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(trimmed) else {
                break;
            };
            if !parser.is_matching_tool_result_only(&entry) {
                break;
            }
            let line_start = pos;
            pos = pos.saturating_add(read as u64);
            page_bytes += read;
            lookahead_lines += 1;
            parser.feed(&entry, line_start, request.include_thinking, &mut seq, &mut items);
        }
    }

    let has_more = !hit_window_end && pos < range_end;
    let next_cursor = has_more
        .then(|| {
            encode_cursor(&PageCursor {
                o: pos,
                s: seq,
                p: Some(start_offset),
                ps: Some(start_seq),
                po: parser.earliest_pending_offset(),
                d: Some(PageDir::Fwd),
                m: mode,
            })
        })
        .flatten();

    let mut response = TranscriptResponse {
        state: TranscriptState::Ok,
        device: None,
        items,
        next_cursor,
        prev_cursor,
        has_more,
    };
    redactor.redact_response(&mut response);
    response
}

#[allow(clippy::too_many_arguments)]
fn read_jsonl_backward(
    file: std::fs::File,
    cli_backend: &str,
    mode: CursorMode,
    range_start: u64,
    target_end: u64,
    window_start: Option<DateTime<Utc>>,
    window_end: Option<DateTime<Utc>>,
    include_thinking: bool,
    limit: usize,
) -> TranscriptResponse {
    if target_end <= range_start {
        return TranscriptResponse::empty(TranscriptState::Ok, None);
    }
    let mut reader = BufReader::new(file);
    let mut line_buf = Vec::new();
    let mut chunk_end = target_end;
    let mut chunks_tried = 0usize;
    let mut all_lines: Vec<(u64, Vec<TranscriptBlock>)> = Vec::new();
    let mut scanned_start = range_start;

    while chunk_end > range_start && chunks_tried < MAX_BACK_CHUNKS && all_lines.is_empty() {
        chunks_tried += 1;
        let raw_start = chunk_end
            .saturating_sub(MAX_PAGE_BYTES as u64)
            .max(range_start);
        let mut aligned_start = raw_start;
        if reader.seek(SeekFrom::Start(aligned_start)).is_err() {
            return TranscriptResponse::empty(TranscriptState::Missing, None);
        }
        if aligned_start > range_start {
            line_buf.clear();
            let remaining = (chunk_end - aligned_start) as usize;
            let Ok(discarded) = read_line_capped(&mut reader, &mut line_buf, remaining.min(MAX_LINE_BYTES)) else {
                break;
            };
            aligned_start = aligned_start.saturating_add(discarded as u64);
        }
        scanned_start = aligned_start;
        let Some(mut parser) = Parser::for_backend(cli_backend) else {
            return TranscriptResponse::empty(TranscriptState::Unsupported, None);
        };
        let mut pos = aligned_start;
        let mut seq = 0u64;
        let mut chunk_items: Vec<TranscriptBlock> = Vec::new();
        let mut block_offsets: Vec<u64> = Vec::new();
        while pos < chunk_end {
            line_buf.clear();
            let remaining = (chunk_end - pos) as usize;
            let cap = remaining.min(MAX_LINE_BYTES);
            let Ok(read) = read_line_capped(&mut reader, &mut line_buf, cap) else {
                break;
            };
            if read == 0 {
                break;
            }
            let line_start = pos;
            pos = pos.saturating_add(read as u64);
            let Ok(line_str) = std::str::from_utf8(&line_buf) else {
                continue;
            };
            let trimmed = line_str.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if mode == CursorMode::Window {
                if let Some(entry_ts) = parser.line_timestamp(&entry) {
                    if let Some(ws) = window_start {
                        if entry_ts < ws {
                            continue;
                        }
                    }
                    if let Some(we) = window_end {
                        if entry_ts > we {
                            break;
                        }
                    }
                }
            }
            let before = chunk_items.len();
            parser.feed(&entry, line_start, include_thinking, &mut seq, &mut chunk_items);
            for _ in before..chunk_items.len() {
                block_offsets.push(line_start);
            }
        }
        if let Some(offset) = parser.finish(include_thinking, &mut seq, &mut chunk_items) {
            block_offsets.push(offset);
        }
        for (offset, block) in block_offsets.into_iter().zip(chunk_items) {
            if let Some((last_offset, group)) = all_lines.last_mut() {
                if *last_offset == offset {
                    group.push(block);
                    continue;
                }
            }
            all_lines.push((offset, vec![block]));
        }
        chunk_end = if raw_start > range_start && aligned_start < chunk_end {
            aligned_start
        } else {
            raw_start
        };
    }

    let mut selected_lines: Vec<(u64, Vec<TranscriptBlock>)> = Vec::new();
    let mut selected_count = 0usize;
    let mut wire_bytes = 0usize;
    for (offset, blocks) in all_lines.into_iter().rev() {
        let group_count = blocks.len();
        let group_bytes: usize = blocks
            .iter()
            .map(|block| serde_json::to_vec(block).map(|v| v.len()).unwrap_or(256))
            .sum();
        if !selected_lines.is_empty()
            && (selected_count + group_count > limit || wire_bytes + group_bytes > MAX_PAGE_BYTES)
        {
            break;
        }
        selected_count += group_count;
        wire_bytes += group_bytes;
        selected_lines.push((offset, blocks));
    }
    selected_lines.reverse();

    let earliest_offset = selected_lines.first().map(|(offset, _)| *offset).unwrap_or(scanned_start);

    let selected: Vec<TranscriptBlock> = selected_lines.into_iter().flat_map(|(_, blocks)| blocks).collect();
    let has_more = earliest_offset > range_start;
    let prev_cursor = has_more
        .then(|| {
            encode_cursor(&PageCursor {
                o: earliest_offset,
                s: 0,
                p: None,
                ps: None,
                po: None,
                d: Some(PageDir::Back),
                m: mode,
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
fn read_line_capped<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> std::io::Result<usize> {
    let mut total = 0;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(total);
        }
        let remaining = max_bytes.saturating_sub(total);
        let search_len = available.len().min(remaining);
        if let Some(nl) = available[..search_len].iter().position(|b| *b == b'\n') {
            let take = nl + 1;
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            total += take;
            return Ok(total);
        }
        buf.extend_from_slice(&available[..search_len]);
        reader.consume(search_len);
        total += search_len;
        if total >= max_bytes {
            return Ok(total);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use loka_shared::transcripts::SubmessagePhase;
    use std::fs;
    use std::path::PathBuf;
    use uuid::Uuid;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("loka-tr-{name}-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn base_req(backend: &str, sid: &str) -> ReadTranscriptRequest {
        ReadTranscriptRequest {
            cli_backend: backend.into(),
            cli_session_id: sid.into(),
            span: None,
            started_at: None,
            finished_at: None,
            cursor: None,
            limit: 50,
            include_thinking: true,
        }
    }

    #[test]
    fn parses_claude_strips_signature_and_skips_api_request_entries() {
        let dir = temp_dir("claude");
        let projects = dir.join("projects");
        let proj = projects.join("-Users-test-repo");
        fs::create_dir_all(&proj).unwrap();
        let sid = "550e8400-e29b-41d4-a716-446655440000";
        let file = proj.join(format!("{sid}.jsonl"));
        let lines = [
            json!({"type": "api-request", "headers": {"x-api-key": "sk-ant-leak12345678901234"}}),
            json!({"type": "api-request-error", "error": "should-not-appear"}),
            json!({"type": "serverClassifierRequest", "prompt": "classifier-secret"}),
            json!({
                "type": "assistant",
                "uuid": "m1",
                "timestamp": "2026-12-09T10:00:00Z",
                "thinkingDurationMs": 420,
                "message": {
                    "content": [
                        {"type": "thinking", "thinking": "Checking files", "signature": "sig-secret-xyz"},
                        {"type": "text", "text": "Let me read it."},
                        {"type": "tool_use", "id": "tu-1", "name": "Read", "input": {"file_path": "a.rs"}}
                    ]
                }
            }),
            json!({
                "type": "user",
                "uuid": "u1",
                "timestamp": "2026-12-09T10:00:01Z",
                "toolUseResult": {"durationMs": 15},
                "message": {
                    "content": [
                        {"type": "tool_result", "tool_use_id": "tu-1", "content": "fn main() {}", "is_error": false}
                    ]
                }
            }),
            json!({
                "type": "assistant",
                "uuid": "m2",
                "timestamp": "2026-12-09T10:00:02Z",
                "message": {
                    "content": [
                        {"type": "text", "text": "All set."}
                    ]
                }
            }),
        ];
        let content = lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n";
        fs::write(&file, &content).unwrap();

        let roots = TranscriptRoots {
            claude_projects: Some(projects),
            ..Default::default()
        };
        let resp = read_transcript_in(&roots, &base_req("claude", sid), &Layer1Redactor::new_with_values(Vec::<String>::new()));
        assert_eq!(resp.state, TranscriptState::Ok);
        assert_eq!(resp.items.len(), 4);
        let serialized = serde_json::to_string(&resp).unwrap();
        assert!(!serialized.contains("sig-secret-xyz"));
        assert!(!serialized.contains("should-not-appear"));
        assert!(!serialized.contains("classifier-secret"));
        match &resp.items[0] {
            TranscriptBlock::Thinking { text, duration_ms, .. } => {
                assert_eq!(text, "Checking files");
                assert_eq!(*duration_ms, Some(420));
            }
            other => panic!("expected thinking, got {other:?}"),
        }
        match &resp.items[1] {
            TranscriptBlock::Submessage { phase, .. } => assert_eq!(*phase, Some(SubmessagePhase::Commentary)),
            other => panic!("expected commentary submessage, got {other:?}"),
        }
        match &resp.items[2] {
            TranscriptBlock::Tool { tool, output, duration_ms, is_error, .. } => {
                assert_eq!(tool, "Read");
                assert_eq!(output.as_deref(), Some("fn main() {}"));
                assert_eq!(*duration_ms, Some(15));
                assert_eq!(*is_error, Some(false));
            }
            other => panic!("expected tool, got {other:?}"),
        }
        match &resp.items[3] {
            TranscriptBlock::Submessage { phase, text, .. } => {
                assert_eq!(*phase, Some(SubmessagePhase::Final));
                assert_eq!(text, "All set.");
            }
            other => panic!("expected final submessage, got {other:?}"),
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn parses_codex_strips_encrypted_content_and_pairs_calls() {
        let dir = temp_dir("codex");
        let sessions = dir.join("sessions/2026/12/09");
        fs::create_dir_all(&sessions).unwrap();
        let tid = "11111111-2222-3333-4444-555555555555";
        let file = sessions.join(format!("rollout-2026-12-09T10-00-00-{tid}.jsonl"));
        let lines = [
            json!({
                "timestamp": "2026-12-09T10:00:00Z",
                "type": "response_item",
                "payload": {
                    "type": "reasoning",
                    "summary": [{"type": "summary_text", "text": "Inspecting git status"}],
                    "encrypted_content": "ENCRYPTED_BLOB_MUST_NOT_LEAK"
                }
            }),
            json!({
                "timestamp": "2026-12-09T10:00:01Z",
                "type": "response_item",
                "payload": {
                    "type": "message",
                    "role": "assistant",
                    "phase": "commentary",
                    "content": [{"type": "output_text", "text": "Checking repo"}]
                }
            }),
            json!({
                "timestamp": "2026-12-09T10:00:02Z",
                "type": "response_item",
                "payload": {
                    "type": "function_call",
                    "call_id": "call_1",
                    "name": "exec_command",
                    "arguments": "{\"cmd\":\"git status\"}"
                }
            }),
            json!({
                "timestamp": "2026-12-09T10:00:03Z",
                "type": "response_item",
                "payload": {
                    "type": "function_call_output",
                    "call_id": "call_1",
                    "output": "clean tree"
                }
            }),
            json!({
                "timestamp": "2026-12-09T10:00:04Z",
                "type": "response_item",
                "payload": {
                    "type": "message",
                    "role": "assistant",
                    "phase": "final_answer",
                    "content": [{"type": "output_text", "text": "Done"}]
                }
            }),
        ];
        fs::write(&file, lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n").unwrap();
        let roots = TranscriptRoots {
            codex_sessions: Some(dir.join("sessions")),
            ..Default::default()
        };
        let resp = read_transcript_in(&roots, &base_req("codex", tid), &Layer1Redactor::new_with_values(Vec::<String>::new()));
        assert_eq!(resp.state, TranscriptState::Ok);
        assert_eq!(resp.items.len(), 4);
        assert!(!serde_json::to_string(&resp).unwrap().contains("ENCRYPTED_BLOB_MUST_NOT_LEAK"));
        match &resp.items[1] {
            TranscriptBlock::Submessage { phase, .. } => assert_eq!(*phase, Some(SubmessagePhase::Commentary)),
            other => panic!("unexpected {other:?}"),
        }
        match &resp.items[2] {
            TranscriptBlock::Tool { tool, output, input, .. } => {
                assert_eq!(tool, "exec_command");
                assert_eq!(input["cmd"], "git status");
                assert_eq!(output.as_deref(), Some("clean tree"));
            }
            other => panic!("unexpected {other:?}"),
        }
        match &resp.items[3] {
            TranscriptBlock::Submessage { phase, .. } => assert_eq!(*phase, Some(SubmessagePhase::Final)),
            other => panic!("unexpected {other:?}"),
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn parses_omp_strips_thought_signature_and_keeps_intent() {
        let dir = temp_dir("omp");
        let sessions = dir.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        let sid = "omp-session-42";
        let file = sessions.join(format!("2026-12-09T10-00-00Z_{sid}.jsonl"));
        let lines = [
            json!({"type": "session", "id": sid}),
            json!({
                "type": "message",
                "id": "e1",
                "timestamp": "2026-12-09T10:00:00Z",
                "message": {
                    "role": "assistant",
                    "content": [
                        {"type": "thinking", "thinking": "Weighing options", "thoughtSignature": "THOUGHT_SIG_SECRET"},
                        {"type": "text", "text": "Running check."},
                        {"type": "toolCall", "id": "tc1", "name": "bash", "intent": "Check build", "arguments": {"command": "cargo check"}}
                    ]
                }
            }),
            json!({
                "type": "message",
                "id": "e2",
                "timestamp": "2026-12-09T10:00:01Z",
                "message": {
                    "role": "toolResult",
                    "toolCallId": "tc1",
                    "toolName": "bash",
                    "isError": false,
                    "content": [{"type": "text", "text": "Finished ok"}]
                }
            }),
        ];
        fs::write(&file, lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n").unwrap();
        let roots = TranscriptRoots {
            omp_sessions: Some(sessions),
            ..Default::default()
        };
        let resp = read_transcript_in(&roots, &base_req("omp", sid), &Layer1Redactor::new_with_values(Vec::<String>::new()));
        assert_eq!(resp.state, TranscriptState::Ok);
        assert_eq!(resp.items.len(), 3);
        assert!(!serde_json::to_string(&resp).unwrap().contains("THOUGHT_SIG_SECRET"));
        match &resp.items[2] {
            TranscriptBlock::Tool { tool, intent, output, .. } => {
                assert_eq!(tool, "bash");
                assert_eq!(intent.as_deref(), Some("Check build"));
                assert_eq!(output.as_deref(), Some("Finished ok"));
            }
            other => panic!("unexpected {other:?}"),
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unknown_backend_returns_unsupported_cleanly() {
        let roots = TranscriptRoots::default();
        let resp = read_transcript_in(&roots, &base_req("opencode", "abc-123"), &Layer1Redactor::new_with_values(Vec::<String>::new()));
        assert_eq!(resp.state, TranscriptState::Unsupported);
        assert!(resp.items.is_empty());
    }

    #[test]
    fn byte_span_seeks_o1_paginates_and_falls_back_on_truncation() {
        let dir = temp_dir("span");
        let sessions = dir.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        let sid = "span-session-1";
        let file = sessions.join(format!("2026-12-09_{sid}.jsonl"));

        let earlier = json!({
            "type": "message",
            "id": "old",
            "timestamp": "2026-12-09T09:00:00Z",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "old run text"}]}
        }).to_string() + "\n";
        let run1 = json!({
            "type": "message",
            "id": "r1",
            "timestamp": "2026-12-09T10:00:00Z",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "run slice one"}]}
        }).to_string() + "\n";
        let run2 = json!({
            "type": "message",
            "id": "r2",
            "timestamp": "2026-12-09T10:00:02Z",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "run slice two"}]}
        }).to_string() + "\n";
        let later = json!({
            "type": "message",
            "id": "later",
            "timestamp": "2026-12-09T11:00:00Z",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "later run text"}]}
        }).to_string() + "\n";

        fs::write(&file, &earlier).unwrap();
        let roots = TranscriptRoots { omp_sessions: Some(sessions.clone()), ..Default::default() };
        let start = capture_start_byte_in(&roots, "omp", Some(sid)).unwrap();
        assert_eq!(start, earlier.len() as u64);

        let mut all = earlier.clone();
        all.push_str(&run1);
        all.push_str(&run2);
        fs::write(&file, &all).unwrap();
        let span = capture_span_in(&roots, "omp", Some(sid), Some(start)).unwrap();
        assert_eq!(span, TranscriptSpan::byte_range(start, all.len() as u64));

        all.push_str(&later);
        fs::write(&file, &all).unwrap();

        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let mut req = base_req("omp", sid);
        req.span = Some(span.clone());
        req.limit = 1;
        let page1 = read_transcript_in(&roots, &req, &redactor);
        assert_eq!(page1.state, TranscriptState::Ok);
        assert_eq!(page1.items.len(), 1);
        assert!(page1.has_more);
        assert!(page1.next_cursor.is_some());
        assert!(serde_json::to_string(&page1.items[0]).unwrap().contains("run slice one"));

        req.cursor = page1.next_cursor.clone();
        let page2 = read_transcript_in(&roots, &req, &redactor);
        assert_eq!(page2.items.len(), 1);
        assert!(!page2.has_more);
        assert!(page2.prev_cursor.is_some());
        assert!(serde_json::to_string(&page2.items[0]).unwrap().contains("run slice two"));

        fs::write(&file, format!("{run1}{run2}{later}")).unwrap();
        let mut fallback_req = base_req("omp", sid);
        fallback_req.span = Some(TranscriptSpan::byte_range(999_999, 1_000_500));
        fallback_req.started_at = Some(DateTime::parse_from_rfc3339("2026-12-09T10:00:00Z").unwrap().with_timezone(&Utc));
        fallback_req.finished_at = Some(DateTime::parse_from_rfc3339("2026-12-09T10:00:02Z").unwrap().with_timezone(&Utc));
        let fallback = read_transcript_in(&roots, &fallback_req, &redactor);
        assert_eq!(fallback.state, TranscriptState::Ok);
        assert_eq!(fallback.items.len(), 2);
        let serialized = serde_json::to_string(&fallback).unwrap();
        assert!(serialized.contains("run slice one"));
        assert!(serialized.contains("run slice two"));
        assert!(!serialized.contains("later run text"));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn confinement_rejects_symlinks_traversal_and_credential_files() {
        let dir = temp_dir("confine");
        let projects = dir.join("projects");
        let proj = projects.join("p1");
        let outside = dir.join("outside");
        let private = dir.join("private");
        fs::create_dir_all(&proj).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(&private).unwrap();

        let secret_file = outside.join("secret.jsonl");
        fs::write(&secret_file, r#"{"type":"assistant","message":{"content":[{"type":"text","text":"leaked"}]}}"#).unwrap();
        fs::write(proj.join("settings.json"), r#"{"secret":true}"#).unwrap();
        fs::write(proj.join(".credentials.json"), r#"{"token":"x"}"#).unwrap();
        fs::write(private.join("priv.jsonl"), r#"{"secret":true}"#).unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret_file, proj.join("sym-sid.jsonl")).unwrap();
            std::os::unix::fs::symlink(&outside, projects.join("sym-dir")).unwrap();
        }

        let roots = TranscriptRoots {
            claude_projects: Some(projects.clone()),
            forbidden_prefixes: vec![private.clone()],
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());

        assert_eq!(read_transcript_in(&roots, &base_req("claude", "../outside/secret"), &redactor).state, TranscriptState::Missing);
        assert_eq!(read_transcript_in(&roots, &base_req("claude", "sym-sid"), &redactor).state, TranscriptState::Missing);
        assert_eq!(read_transcript_in(&roots, &base_req("claude", "secret"), &redactor).state, TranscriptState::Missing);
        assert!(confinement::open_confined(&projects, &proj.join("settings.json"), &[]).is_none());
        assert!(confinement::open_confined(&projects, &proj.join(".credentials.json"), &[]).is_none());
        assert!(confinement::open_confined(&private, &private.join("priv.jsonl"), std::slice::from_ref(&private)).is_none());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn layer1_redacts_all_secret_patterns_and_preserves_uuids() {
        let uuid = "550e8400-e29b-41d4-a716-446655440000";
        let redactor = Layer1Redactor::new_with_values(["runner-token-secret-9999", uuid]);
        let input = format!(
            "uuid={uuid} tok=runner-token-secret-9999 ant=sk-ant-api03-abcdefghijkl12345 \
             oai=sk-proj-abcdefghijkl12345 gh1=ghp_1234567890abcdefghij1234 \
             gh2=gho_1234567890abcdefghij1234 gh3=github_pat_1234567890abcdefghij1234 \
             sl1=xoxb-1234567890-abcdef sl2=xoxp-1234567890-abcdef \
             gcp=AIzaSyA1234567890abcdefghij12345 aws=AKIAIOSFODNN7EXAMPLE \
             auth=Bearer supersecrettokenvalue123456 \
             jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c \
             pem=-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
        );
        let out = redactor.redact(&input);
        assert!(out.contains(uuid), "plain UUID must remain intact: {out}");
        for leaked in [
            "runner-token-secret-9999",
            "sk-ant-api03-abcdefghijkl12345",
            "sk-proj-abcdefghijkl12345",
            "ghp_1234567890abcdefghij1234",
            "gho_1234567890abcdefghij1234",
            "github_pat_1234567890abcdefghij1234",
            "xoxb-1234567890-abcdef",
            "xoxp-1234567890-abcdef",
            "AIzaSyA1234567890abcdefghij12345",
            "AKIAIOSFODNN7EXAMPLE",
            "supersecrettokenvalue123456",
            "eyJhbGciOiJIUzI1NiJ9",
            "MIIEpAIBAAKCAQEA",
        ] {
            assert!(!out.contains(leaked), "leaked {leaked} in {out}");
        }
    }

    #[test]
    fn claude_cross_page_tool_pairing_avoids_orphan_tool_result() {
        let dir = temp_dir("claude-pair");
        let projects = dir.join("projects");
        let proj = projects.join("-Users-test-repo");
        fs::create_dir_all(&proj).unwrap();
        let sid = "pair-session-1";
        let file = proj.join(format!("{sid}.jsonl"));
        let lines = [
            json!({
                "type": "assistant",
                "uuid": "a1",
                "timestamp": "2026-12-09T10:00:00Z",
                "message": {"content": [{"type": "tool_use", "id": "tu-1", "name": "Read", "input": {"file_path": "lib.rs"}}]}
            }),
            json!({
                "type": "user",
                "uuid": "u1",
                "timestamp": "2026-12-09T10:00:01Z",
                "toolUseResult": {"durationMs": 22},
                "message": {"content": [{"type": "tool_result", "tool_use_id": "tu-1", "content": "pub fn ok() {}", "is_error": false}]}
            }),
            json!({
                "type": "assistant",
                "uuid": "a2",
                "timestamp": "2026-12-09T10:00:02Z",
                "message": {"content": [{"type": "text", "text": "Read complete."}]}
            }),
        ];
        let content = lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n";
        fs::write(&file, &content).unwrap();
        let roots = TranscriptRoots {
            claude_projects: Some(projects),
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let mut req = base_req("claude", sid);
        req.limit = 1;
        let page1 = read_transcript_in(&roots, &req, &redactor);
        assert_eq!(page1.state, TranscriptState::Ok);
        assert_eq!(page1.items.len(), 1);
        match &page1.items[0] {
            TranscriptBlock::Tool { tool, input, output, duration_ms, .. } => {
                assert_eq!(tool, "Read");
                assert_eq!(input["file_path"], "lib.rs");
                assert_eq!(output.as_deref(), Some("pub fn ok() {}"));
                assert_eq!(*duration_ms, Some(22));
            }
            other => panic!("expected paired tool on page 1, got {other:?}"),
        }
        assert!(page1.has_more);
        req.cursor = page1.next_cursor.clone();
        let page2 = read_transcript_in(&roots, &req, &redactor);
        assert_eq!(page2.items.len(), 1);
        match &page2.items[0] {
            TranscriptBlock::Submessage { text, .. } => assert_eq!(text, "Read complete."),
            other => panic!("expected submessage on page 2, got {other:?}"),
        }

        let mut tail_req = base_req("claude", sid);
        tail_req.cursor = Some("tail".into());
        tail_req.limit = 1;
        let tail_page = read_transcript_in(&roots, &tail_req, &redactor);
        assert_eq!(tail_page.items.len(), 1);
        assert!(tail_page.has_more);
        assert!(tail_page.prev_cursor.is_some());
        match &tail_page.items[0] {
            TranscriptBlock::Submessage { text, .. } => assert_eq!(text, "Read complete."),
            other => panic!("expected newest submessage on tail page, got {other:?}"),
        }
        tail_req.cursor = tail_page.prev_cursor.clone();
        let earlier_page = read_transcript_in(&roots, &tail_req, &redactor);
        assert_eq!(earlier_page.items.len(), 1);
        assert!(!earlier_page.has_more);
        match &earlier_page.items[0] {
            TranscriptBlock::Tool { tool, output, .. } => {
                assert_eq!(tool, "Read");
                assert_eq!(output.as_deref(), Some("pub fn ok() {}"));
            }
            other => panic!("expected earlier paired tool, got {other:?}"),
        }

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn claude_cross_page_seeding_preserves_tool_name_and_input_on_forced_split() {
        let dir = temp_dir("claude-seed");
        let projects = dir.join("projects");
        let proj = projects.join("-Users-test-repo");
        fs::create_dir_all(&proj).unwrap();
        let sid = "seed-session-1";
        let file = proj.join(format!("{sid}.jsonl"));
        let line0 = json!({
            "type": "assistant",
            "uuid": "a1",
            "timestamp": "2026-12-09T10:00:00Z",
            "message": {"content": [{"type": "tool_use", "id": "tu-split", "name": "Bash", "input": {"command": "cargo test"}}]}
        }).to_string() + "\n";
        let line1 = json!({
            "type": "assistant",
            "uuid": "a2",
            "timestamp": "2026-12-09T10:00:01Z",
            "message": {"content": [{"type": "text", "text": "Waiting on tool."}]}
        }).to_string() + "\n";
        let line2 = json!({
            "type": "user",
            "uuid": "u1",
            "timestamp": "2026-12-09T10:00:02Z",
            "message": {"content": [{"type": "tool_result", "tool_use_id": "tu-split", "content": "ok 12 passed", "is_error": false}]}
        }).to_string() + "\n";
        fs::write(&file, format!("{line0}{line1}{line2}")).unwrap();
        let roots = TranscriptRoots {
            claude_projects: Some(projects),
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let mut req = base_req("claude", sid);
        req.limit = 1;
        let page1 = read_transcript_in(&roots, &req, &redactor);
        assert_eq!(page1.items.len(), 1);
        assert!(page1.has_more);

        req.cursor = page1.next_cursor.clone();
        req.limit = 10;
        let page2 = read_transcript_in(&roots, &req, &redactor);
        assert_eq!(page2.items.len(), 2);
        match &page2.items[1] {
            TranscriptBlock::Tool { id, tool, input, output, .. } => {
                assert_eq!(id, "tu-split");
                assert_eq!(tool, "Bash");
                assert_eq!(input["command"], "cargo test");
                assert_eq!(output.as_deref(), Some("ok 12 passed"));
            }
            other => panic!("expected seeded tool on page 2, got {other:?}"),
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn clips_oversized_tool_inputs_and_marks_truncated() {
        let dir = temp_dir("clip-input");
        let projects = dir.join("projects");
        let proj = projects.join("-Users-test-repo");
        fs::create_dir_all(&proj).unwrap();
        let sid = "clip-session-1";
        let file = proj.join(format!("{sid}.jsonl"));
        let huge = "x".repeat(MAX_TOOL_INPUT_CHARS + 5_000);
        let line = json!({
            "type": "assistant",
            "uuid": "a1",
            "timestamp": "2026-12-09T10:00:00Z",
            "message": {"content": [{"type": "tool_use", "id": "tu-big", "name": "Write", "input": {"file_path": "big.txt", "content": huge}}]}
        }).to_string() + "\n";
        fs::write(&file, line).unwrap();
        let roots = TranscriptRoots {
            claude_projects: Some(projects),
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let resp = read_transcript_in(&roots, &base_req("claude", sid), &redactor);
        assert_eq!(resp.state, TranscriptState::Ok);
        assert_eq!(resp.items.len(), 1);
        match &resp.items[0] {
            TranscriptBlock::Tool { tool, input, truncated, .. } => {
                assert_eq!(tool, "Write");
                assert_eq!(*truncated, Some(true));
                assert_eq!(input["file_path"], "big.txt");
                let serialized = serde_json::to_string(input).unwrap();
                assert!(serialized.chars().count() <= MAX_TOOL_INPUT_CHARS);
            }
            other => panic!("expected clipped tool block, got {other:?}"),
        }
        let _ = fs::remove_dir_all(dir);
    }

    fn encode_cursor_root_protobuf(blob_ids: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        for id in blob_ids {
            let raw: Vec<u8> = (0..id.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&id[i..i + 2], 16).unwrap())
                .collect();
            assert_eq!(raw.len(), 32);
            out.push(0x0a);
            out.push(32);
            out.extend_from_slice(&raw);
        }
        out
    }

    fn hex_encode(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[tokio::test]
    async fn cursor_sqlite_reads_protobuf_dag_diffs_roots_strips_private_and_paginates() {
        use sqlx::sqlite::SqliteConnectOptions;
        use sqlx::{ConnectOptions, Connection};

        let dir = temp_dir("cursor-dag");
        let sid = "cursor-chat-1";
        let chat_dir = dir.join("chats").join("deadbeef").join(sid);
        fs::create_dir_all(&chat_dir).unwrap();
        let db_path = chat_dir.join("store.db");

        let b1 = "11".repeat(32);
        let b2 = "22".repeat(32);
        let b3 = "33".repeat(32);
        let b4 = "44".repeat(32);
        let root_start = "aa".repeat(32);
        let root_end = "bb".repeat(32);

        let mut conn = SqliteConnectOptions::new()
            .filename(&db_path)
            .create_if_missing(true)
            .connect()
            .await
            .unwrap();
        sqlx::query("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)")
            .execute(&mut conn)
            .await
            .unwrap();

        let old_msg = json!({
            "role": "assistant",
            "content": [{"type": "text", "text": "earlier run output"}]
        })
        .to_string();
        let assistant_msg = json!({
            "role": "assistant",
            "timestamp": "2026-12-09T10:00:00Z",
            "providerOptions": {"secretOpt": "PROVIDER_OPT_LEAK"},
            "content": [
                {"type": "reasoning", "text": "Checking cursor files", "providerOptions": {"sig": "PROVIDER_OPT_LEAK"}},
                {"type": "text", "text": "Reading store."},
                {"type": "tool-call", "toolCallId": "tc-1", "toolName": "Read", "args": {"path": "store.rs", "providerOptions": {"x": "PROVIDER_OPT_LEAK"}}}
            ]
        })
        .to_string();
        let tool_msg = json!({
            "role": "tool",
            "timestamp": "2026-12-09T10:00:01Z",
            "content": [
                {"type": "tool-result", "toolCallId": "tc-1", "toolName": "Read", "result": "fn store() {}", "isError": false}
            ]
        })
        .to_string();
        let final_msg = json!({
            "role": "assistant",
            "timestamp": "2026-12-09T10:00:02Z",
            "content": [{"type": "text", "text": "Finished checking."}]
        })
        .to_string();

        let root_start_bytes = encode_cursor_root_protobuf(&[&b1]);
        let root_end_bytes = encode_cursor_root_protobuf(&[&b1, &b2, &b3, &b4]);

        for (id, data) in [
            (b1.as_str(), old_msg.as_bytes()),
            (b2.as_str(), assistant_msg.as_bytes()),
            (b3.as_str(), tool_msg.as_bytes()),
            (b4.as_str(), final_msg.as_bytes()),
            (root_start.as_str(), root_start_bytes.as_slice()),
            (root_end.as_str(), root_end_bytes.as_slice()),
        ] {
            sqlx::query("INSERT INTO blobs (id, data) VALUES (?, ?)")
                .bind(id)
                .bind(data)
                .execute(&mut conn)
                .await
                .unwrap();
        }
        let meta1 = json!({
            "agentId": sid,
            "latestRootBlobId": root_start,
            "blobEncryptionKey": "TOP_SECRET_ENC_KEY"
        });
        sqlx::query("INSERT INTO meta (key, value) VALUES ('0', ?)")
            .bind(hex_encode(meta1.to_string().as_bytes()))
            .execute(&mut conn)
            .await
            .unwrap();

        let roots = TranscriptRoots {
            cursor_dir: Some(dir.clone()),
            ..Default::default()
        };
        let start = capture_start_in(&roots, "cursor", Some(sid)).await.unwrap();
        assert_eq!(start, TranscriptStart::CursorRoot(Some(root_start.clone())));

        let meta2 = json!({
            "agentId": sid,
            "latestRootBlobId": root_end,
            "blobEncryptionKey": "TOP_SECRET_ENC_KEY"
        });
        sqlx::query("UPDATE meta SET value = ? WHERE key = '0'")
            .bind(hex_encode(meta2.to_string().as_bytes()))
            .execute(&mut conn)
            .await
            .unwrap();
        conn.close().await.unwrap();

        let span = capture_span_async_in(&roots, "cursor", Some(sid), Some(&start))
            .await
            .unwrap();
        assert_eq!(span, TranscriptSpan::root_range(Some(root_start), Some(root_end)));

        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let mut req = base_req("cursor", sid);
        req.span = Some(span.clone());
        let resp = cursor::read_cursor_transcript_in(&roots, &req, &redactor).await;
        assert_eq!(resp.state, TranscriptState::Ok);
        assert_eq!(resp.items.len(), 4);
        let serialized = serde_json::to_string(&resp).unwrap();
        assert!(!serialized.contains("earlier run output"));
        assert!(!serialized.contains("PROVIDER_OPT_LEAK"));
        assert!(!serialized.contains("TOP_SECRET_ENC_KEY"));
        match &resp.items[0] {
            TranscriptBlock::Thinking { text, .. } => assert_eq!(text, "Checking cursor files"),
            other => panic!("expected thinking, got {other:?}"),
        }
        match &resp.items[2] {
            TranscriptBlock::Tool { tool, output, input, .. } => {
                assert_eq!(tool, "Read");
                assert_eq!(input["path"], "store.rs");
                assert_eq!(output.as_deref(), Some("fn store() {}"));
            }
            other => panic!("expected paired cursor tool, got {other:?}"),
        }
        match &resp.items[3] {
            TranscriptBlock::Submessage { text, phase, .. } => {
                assert_eq!(text, "Finished checking.");
                assert_eq!(*phase, Some(SubmessagePhase::Final));
            }
            other => panic!("expected final submessage, got {other:?}"),
        }

        let mut tail_req = base_req("cursor", sid);
        tail_req.span = Some(span);
        tail_req.cursor = Some("tail".into());
        tail_req.limit = 2;
        let newest = cursor::read_cursor_transcript_in(&roots, &tail_req, &redactor).await;
        assert_eq!(newest.items.len(), 2);
        assert!(newest.has_more);
        assert!(newest.prev_cursor.is_some());
        tail_req.cursor = newest.prev_cursor.clone();
        let earlier = cursor::read_cursor_transcript_in(&roots, &tail_req, &redactor).await;
        assert_eq!(earlier.items.len(), 2);
        assert!(!earlier.has_more);

        let _ = fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn cursor_sqlite_returns_encrypted_and_rejects_symlinks() {
        use sqlx::sqlite::SqliteConnectOptions;
        use sqlx::{ConnectOptions, Connection};

        let dir = temp_dir("cursor-enc");
        let sid = "enc-chat-1";
        let acp_dir = dir.join("acp-sessions").join(sid);
        let outside = dir.join("outside");
        fs::create_dir_all(&acp_dir).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let blob_id = "cc".repeat(32);
        let root_id = "dd".repeat(32);
        let root_bytes = encode_cursor_root_protobuf(&[&blob_id]);

        let mut conn = SqliteConnectOptions::new()
            .filename(acp_dir.join("store.db"))
            .create_if_missing(true)
            .connect()
            .await
            .unwrap();
        sqlx::query("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)")
            .execute(&mut conn)
            .await
            .unwrap();
        sqlx::query("INSERT INTO blobs (id, data) VALUES (?, ?), (?, ?)")
            .bind(&blob_id)
            .bind(&[0xffu8, 0xfe, 0x00, 0x91, 0x82][..])
            .bind(&root_id)
            .bind(&root_bytes[..])
            .execute(&mut conn)
            .await
            .unwrap();
        let meta = json!({
            "agentId": sid,
            "latestRootBlobId": root_id,
            "blobEncryptionKey": "SECRET_KEY_VALUE"
        });
        sqlx::query("INSERT INTO meta (key, value) VALUES ('0', ?)")
            .bind(hex_encode(meta.to_string().as_bytes()))
            .execute(&mut conn)
            .await
            .unwrap();
        conn.close().await.unwrap();

        let outside_db = outside.join("store.db");
        fs::copy(acp_dir.join("store.db"), &outside_db).unwrap();
        let sym_chat = dir.join("acp-sessions").join("sym-chat");
        fs::create_dir_all(&sym_chat).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside_db, sym_chat.join("store.db")).unwrap();

        let roots = TranscriptRoots {
            cursor_dir: Some(dir.clone()),
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let resp = cursor::read_cursor_transcript_in(&roots, &base_req("cursor", sid), &redactor).await;
        assert_eq!(resp.state, TranscriptState::Encrypted);
        assert!(resp.items.is_empty());
        assert!(!serde_json::to_string(&resp).unwrap().contains("SECRET_KEY_VALUE"));

        assert_eq!(
            cursor::read_cursor_transcript_in(&roots, &base_req("cursor", "sym-chat"), &redactor)
                .await
                .state,
            TranscriptState::Missing
        );
        assert_eq!(
            cursor::read_cursor_transcript_in(&roots, &base_req("cursor", "../outside"), &redactor)
                .await
                .state,
            TranscriptState::Missing
        );

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn backward_pagination_preserves_multi_block_lines_without_drops() {
        let dir = temp_dir("back-multi");
        let proj = dir.join("proj");
        fs::create_dir_all(&proj).unwrap();
        let sid = "back-multi-1";
        let path = proj.join(format!("{sid}.jsonl"));
        let lines = [
            json!({
                "uuid": "u1",
                "type": "assistant",
                "timestamp": "2026-12-09T10:00:01Z",
                "message": {
                    "content": [
                        { "type": "thinking", "thinking": "first thought" },
                        { "type": "text", "text": "first note" }
                    ]
                }
            })
            .to_string(),
            json!({
                "uuid": "u2",
                "type": "assistant",
                "timestamp": "2026-12-09T10:00:02Z",
                "message": {
                    "content": [
                        { "type": "thinking", "thinking": "second thought" },
                        { "type": "text", "text": "second note" },
                        { "type": "tool_use", "id": "tu-multi", "name": "Read", "input": { "file_path": "a.rs" } }
                    ]
                }
            })
            .to_string(),
            json!({
                "uuid": "u3",
                "type": "assistant",
                "timestamp": "2026-12-09T10:00:03Z",
                "message": {
                    "content": [
                        { "type": "text", "text": "final reply" }
                    ]
                }
            })
            .to_string(),
        ];
        fs::write(&path, format!("{}\n", lines.join("\n"))).unwrap();

        let roots = TranscriptRoots {
            claude_projects: Some(dir.clone()),
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(Vec::<String>::new());
        let mut cursor = Some("tail".to_string());
        let mut collected: Vec<TranscriptBlock> = Vec::new();
        let mut pages = 0usize;
        while let Some(c) = cursor {
            pages += 1;
            assert!(pages <= 5);
            let mut req = base_req("claude", sid);
            req.cursor = Some(c);
            req.limit = 2;
            let page = read_transcript_in(&roots, &req, &redactor);
            assert_eq!(page.state, TranscriptState::Ok);
            let mut next = page.items;
            next.extend(collected);
            collected = next;
            cursor = page.prev_cursor;
        }

        assert_eq!(collected.len(), 6);
        let ids: std::collections::HashSet<&str> = collected
            .iter()
            .map(|b| match b {
                TranscriptBlock::Thinking { id, .. }
                | TranscriptBlock::Submessage { id, .. }
                | TranscriptBlock::Tool { id, .. }
                | TranscriptBlock::Error { id, .. } => id.as_str(),
            })
            .collect();
        assert_eq!(ids.len(), 6);
        assert!(matches!(&collected[0], TranscriptBlock::Thinking { text, .. } if text == "first thought"));
        assert!(matches!(&collected[2], TranscriptBlock::Thinking { text, .. } if text == "second thought"));
        assert!(matches!(&collected[3], TranscriptBlock::Submessage { text, .. } if text == "second note"));
        assert!(matches!(&collected[4], TranscriptBlock::Tool { id, .. } if id == "tu-multi"));
        assert!(matches!(&collected[5], TranscriptBlock::Submessage { text, .. } if text == "final reply"));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cursor_blob_window_keeps_newest_blobs_for_tail_reads() {
        let hashes: Vec<String> = (0..10).map(|i| format!("b{i}")).collect();
        assert_eq!(cursor::select_cursor_blob_window(&hashes, true, 4), &hashes[6..10]);
        assert_eq!(cursor::select_cursor_blob_window(&hashes, false, 4), &hashes[0..4]);
        assert_eq!(cursor::select_cursor_blob_window(&hashes, true, 20), &hashes[..]);
    }

    #[test]
    fn parses_claude_split_thinking_redacted_streaming_and_redacts_secrets() {
        let dir = temp_dir("claude-thinking-variants");
        let projects = dir.join("projects");
        let proj = projects.join("-Users-test-repo");
        fs::create_dir_all(&proj).unwrap();
        let sid = "550e8400-e29b-41d4-a716-446655440099";
        let file = proj.join(format!("{sid}.jsonl"));
        let lines = [
            json!({
                "type": "assistant",
                "uuid": "u-redacted",
                "timestamp": "2026-12-09T10:00:00Z",
                "apiBlockIndex": 0,
                "message": {
                    "id": "msg_1",
                    "content": [
                        {"type": "redacted_thinking", "data": "EoMBSecretEncryptedBlob999=="}
                    ]
                }
            }),
            json!({
                "type": "stream_event",
                "uuid": "u-se-start",
                "timestamp": "2026-12-09T10:00:01Z",
                "event": {"type": "content_block_start", "index": 1, "content_block": {"type": "thinking", "thinking": "Inspecting "}}
            }),
            json!({
                "type": "stream_event",
                "uuid": "u-se-delta",
                "timestamp": "2026-12-09T10:00:01Z",
                "event": {"type": "content_block_delta", "index": 1, "delta": {"type": "thinking_delta", "thinking": "token sk-ant-secret1234567890123456."}}
            }),
            json!({
                "type": "assistant",
                "uuid": "u-think",
                "timestamp": "2026-12-09T10:00:02Z",
                "thinking_duration_ms": 1350,
                "apiBlockIndex": 1,
                "message": {
                    "id": "msg_1",
                    "content": [
                        {"type": "thinking", "thinking": "Inspecting token sk-ant-secret1234567890123456.", "signature": "sig-must-not-leak"}
                    ]
                }
            }),
            json!({
                "type": "stream_event",
                "uuid": "u-se-stop",
                "timestamp": "2026-12-09T10:00:02Z",
                "event": {"type": "content_block_stop", "index": 1}
            }),
            json!({
                "type": "stream_event",
                "uuid": "u-se-partial-1",
                "timestamp": "2026-12-09T10:00:03Z",
                "event": {"type": "content_block_start", "index": 2, "content_block": {"type": "thinking", "thinking": ""}}
            }),
            json!({
                "type": "stream_event",
                "uuid": "u-se-partial-2",
                "timestamp": "2026-12-09T10:00:03Z",
                "event": {"type": "content_block_delta", "index": 2, "delta": {"type": "thinking_delta", "thinking": "Trailing partial thought"}}
            }),
        ];
        let content = lines.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n";
        fs::write(&file, &content).unwrap();

        let roots = TranscriptRoots {
            claude_projects: Some(projects),
            ..Default::default()
        };
        let redactor = Layer1Redactor::new_with_values(["sk-ant-secret1234567890123456"]);
        let resp = read_transcript_in(&roots, &base_req("claude", sid), &redactor);
        assert_eq!(resp.state, TranscriptState::Ok);
        let serialized = serde_json::to_string(&resp).unwrap();
        assert!(!serialized.contains("EoMBSecretEncryptedBlob999"));
        assert!(!serialized.contains("sig-must-not-leak"));
        assert!(!serialized.contains("sk-ant-secret1234567890123456"));
        assert_eq!(resp.items.len(), 3);
        assert!(matches!(&resp.items[0], TranscriptBlock::Thinking { text, .. } if text == "[Redacted thinking]"));
        assert!(matches!(&resp.items[1], TranscriptBlock::Thinking { text, duration_ms: Some(1350), .. } if text == "Inspecting token [REDACTED]."));
        assert!(matches!(&resp.items[2], TranscriptBlock::Thinking { text, .. } if text == "Trailing partial thought"));

        let mut tail_req = base_req("claude", sid);
        tail_req.cursor = Some("tail".into());
        let tail_resp = read_transcript_in(&roots, &tail_req, &redactor);
        assert_eq!(tail_resp.state, TranscriptState::Ok);
        assert_eq!(tail_resp.items.len(), 3);
        assert!(matches!(&tail_resp.items[2], TranscriptBlock::Thinking { text, .. } if text == "Trailing partial thought"));

        let mut no_think = base_req("claude", sid);
        no_think.include_thinking = false;
        let no_think_resp = read_transcript_in(&roots, &no_think, &redactor);
        assert_eq!(no_think_resp.items.len(), 0);

        let _ = fs::remove_dir_all(dir);
    }
}
