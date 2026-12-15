use axum::body::{Body, Bytes};
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use base64::Engine;
use futures_util::StreamExt;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;
use tracing::warn;

use super::{Hub, Transport, TOKEN_HEADER};

const MAX_BODY: usize = 4 * 1024 * 1024;
const SEP_2243_VERSION: &str = "2026-07-28";
const HEADER_MISMATCH_CODE: i64 = -32020;

fn forwards_request_header(name: &str) -> bool {
    matches!(name, "content-type" | "accept" | "last-event-id") || name.starts_with("mcp-")
}

fn forwards_response_header(name: &str) -> bool {
    matches!(name, "content-type" | "cache-control") || name.starts_with("mcp-")
}

fn is_header_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')
}

fn normalize_param_header_suffix(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    let suffix = if lower.starts_with("mcp-param-") {
        &trimmed["mcp-param-".len()..]
    } else {
        trimmed
    };
    if suffix.is_empty() || !suffix.bytes().all(is_header_token_byte) {
        return None;
    }
    Some(suffix.to_string())
}

pub(super) fn encode_mcp_header_value(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let safe_ascii = bytes.iter().all(|b| (0x20..=0x7E).contains(b))
        && bytes.first() != Some(&b' ')
        && bytes.last() != Some(&b' ')
        && !raw.starts_with("=?base64?");
    if safe_ascii {
        raw.to_string()
    } else {
        format!("=?base64?{}?=", base64::engine::general_purpose::STANDARD.encode(bytes))
    }
}

fn encode_mcp_param_value(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(encode_mcp_header_value(text)),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

pub(super) fn extract_tool_param_headers(value: &Value) -> HashMap<String, Vec<(String, String)>> {
    let mut out = HashMap::new();
    let messages: Vec<&Value> = match value {
        Value::Array(items) => items.iter().collect(),
        other => vec![other],
    };
    for message in messages {
        let Some(tools) = message.pointer("/result/tools").and_then(Value::as_array) else {
            continue;
        };
        for tool in tools {
            let Some(name) = tool.get("name").and_then(Value::as_str) else {
                continue;
            };
            let Some(props) = tool.pointer("/inputSchema/properties").and_then(Value::as_object) else {
                continue;
            };
            let mut mapped = Vec::new();
            for (prop_name, schema) in props {
                let suffix = match schema.get("x-mcp-header") {
                    Some(Value::String(header)) => normalize_param_header_suffix(header),
                    Some(Value::Bool(true)) => normalize_param_header_suffix(prop_name),
                    _ => None,
                };
                if let Some(suffix) = suffix {
                    mapped.push((prop_name.clone(), suffix));
                }
            }
            if !mapped.is_empty() {
                out.insert(name.to_string(), mapped);
            }
        }
    }
    out
}

fn extract_tools_from_sse(text: &str) -> HashMap<String, Vec<(String, String)>> {
    let mut out = HashMap::new();
    let mut data_lines = Vec::new();
    for line in text.lines().chain(std::iter::once("")) {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            if !data_lines.is_empty() {
                let payload = data_lines.join("\n");
                data_lines.clear();
                if let Ok(value) = serde_json::from_str::<Value>(&payload) {
                    out.extend(extract_tool_param_headers(&value));
                }
            }
            continue;
        }
        if let Some(data) = trimmed.strip_prefix("data:") {
            data_lines.push(data.trim_start().to_string());
        }
    }
    out
}

fn has_secret_header(secret_headers: &BTreeMap<String, String>, lower: &str) -> bool {
    secret_headers.keys().any(|key| key.eq_ignore_ascii_case(lower))
}

fn synthesize_mcp_headers(
    hub: &Hub,
    upstream_base: &str,
    protocol_version: Option<&str>,
    parsed_body: &Value,
    sent_headers: &mut HashSet<String>,
    secret_headers: &BTreeMap<String, String>,
) -> Vec<(String, String)> {
    let mut added = Vec::new();
    let Some(rpc_method) = parsed_body.get("method").and_then(Value::as_str) else {
        return added;
    };
    if protocol_version.is_some_and(|version| version >= SEP_2243_VERSION) {
        if !sent_headers.contains("mcp-method") && !has_secret_header(secret_headers, "mcp-method") {
            sent_headers.insert("mcp-method".to_string());
            added.push(("Mcp-Method".to_string(), encode_mcp_header_value(rpc_method)));
        }
        let target_name = match rpc_method {
            "tools/call" | "prompts/get" => parsed_body.pointer("/params/name").and_then(Value::as_str),
            "resources/read" => parsed_body.pointer("/params/uri").and_then(Value::as_str),
            _ => None,
        };
        if let Some(target_name) = target_name {
            if !sent_headers.contains("mcp-name") && !has_secret_header(secret_headers, "mcp-name") {
                sent_headers.insert("mcp-name".to_string());
                added.push(("Mcp-Name".to_string(), encode_mcp_header_value(target_name)));
            }
        }
    }
    if rpc_method == "tools/call" {
        if let (Some(tool_name), Some(arguments)) = (
            parsed_body.pointer("/params/name").and_then(Value::as_str),
            parsed_body.pointer("/params/arguments").and_then(Value::as_object),
        ) {
            for (arg_name, suffix) in hub.tool_param_headers(upstream_base, tool_name) {
                let header_name = format!("Mcp-Param-{suffix}");
                let lower = header_name.to_ascii_lowercase();
                if sent_headers.contains(&lower) || has_secret_header(secret_headers, &lower) {
                    continue;
                }
                if let Some(encoded) = arguments.get(&arg_name).and_then(encode_mcp_param_value) {
                    sent_headers.insert(lower);
                    added.push((header_name, encoded));
                }
            }
        }
    }
    added
}
fn is_header_mismatch_value(value: &Value) -> bool {
    let messages: Vec<&Value> = match value {
        Value::Array(items) => items.iter().collect(),
        other => vec![other],
    };
    messages
        .into_iter()
        .any(|message| message.pointer("/error/code").and_then(Value::as_i64) == Some(HEADER_MISMATCH_CODE))
}

fn is_header_mismatch_response(bytes: &[u8], event_stream: bool) -> bool {
    if !event_stream {
        return serde_json::from_slice::<Value>(bytes)
            .map(|value| is_header_mismatch_value(&value))
            .unwrap_or(false);
    }
    let text = String::from_utf8_lossy(bytes);
    let mut data_lines = Vec::new();
    for line in text.lines().chain(std::iter::once("")) {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            if !data_lines.is_empty() {
                let payload = data_lines.join("\n");
                data_lines.clear();
                if serde_json::from_str::<Value>(&payload)
                    .map(|value| is_header_mismatch_value(&value))
                    .unwrap_or(false)
                {
                    return true;
                }
            }
            continue;
        }
        if let Some(data) = trimmed.strip_prefix("data:") {
            data_lines.push(data.trim_start().to_string());
        }
    }
    false
}

fn copy_response_headers(headers: &reqwest::header::HeaderMap) -> HeaderMap {
    let mut out = HeaderMap::new();
    for (key, value) in headers {
        let lower = key.as_str();
        if !forwards_response_header(lower) {
            continue;
        }
        if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(lower.as_bytes()), HeaderValue::from_bytes(value.as_bytes())) {
            out.append(name, val);
        }
    }
    out
}

fn is_event_stream(headers: &reqwest::header::HeaderMap) -> bool {
    headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"))
}

struct UpstreamCall<'a> {
    hub: &'a Hub,
    client: &'a reqwest::Client,
    target: &'a str,
    upstream_base: &'a str,
    headers: &'a HeaderMap,
    secret_headers: &'a BTreeMap<String, String>,
}

impl<'a> UpstreamCall<'a> {
    fn build(&self, method: Method, parsed_body: Option<&Value>, body: Bytes) -> (reqwest::RequestBuilder, Vec<(String, String)>) {
        let mut request = self.client.request(method, self.target).body(body);
        let mut sent_headers = HashSet::new();
        for (key, value) in self.headers {
            let lower = key.as_str();
            if !forwards_request_header(lower) || has_secret_header(self.secret_headers, lower) {
                continue;
            }
            sent_headers.insert(lower.to_string());
            request = request.header(key, value.clone());
        }
        let synthesized = if let Some(parsed) = parsed_body {
            let protocol_version = self.headers.get("mcp-protocol-version").and_then(|value| value.to_str().ok());
            let added = synthesize_mcp_headers(
                self.hub,
                self.upstream_base,
                protocol_version,
                parsed,
                &mut sent_headers,
                self.secret_headers,
            );
            for (key, value) in &added {
                request = request.header(key, value);
            }
            added
        } else {
            Vec::new()
        };
        for (key, value) in self.secret_headers {
            request = request.header(key, value);
        }
        (request, synthesized)
    }
}

async fn refresh_tool_headers(
    hub: &Hub,
    client: &reqwest::Client,
    target: &str,
    upstream_base: &str,
    headers: &HeaderMap,
    secret_headers: &BTreeMap<String, String>,
) -> bool {
    let payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": "loka-mcp-header-sync",
        "method": "tools/list",
        "params": {}
    });
    let mut request = client
        .post(target)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream");
    for name in ["mcp-session-id", "mcp-protocol-version"] {
        if let Some(value) = headers.get(name) {
            if !has_secret_header(secret_headers, name) {
                request = request.header(name, value.clone());
            }
        }
    }
    if headers
        .get("mcp-protocol-version")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|version| version >= SEP_2243_VERSION)
        && !has_secret_header(secret_headers, "mcp-method")
    {
        request = request.header("Mcp-Method", "tools/list");
    }
    for (key, value) in secret_headers {
        request = request.header(key, value);
    }
    let Ok(resp) = request.json(&payload).send().await else {
        return false;
    };
    if !resp.status().is_success() {
        return false;
    }
    let event_stream = is_event_stream(resp.headers());
    let Ok(bytes) = resp.bytes().await else {
        return false;
    };
    let tools = if event_stream {
        extract_tools_from_sse(&String::from_utf8_lossy(&bytes))
    } else {
        serde_json::from_slice::<Value>(&bytes)
            .map(|value| extract_tool_param_headers(&value))
            .unwrap_or_default()
    };
    let found = !tools.is_empty();
    hub.record_tool_param_headers(upstream_base, tools);
    found
}

pub(super) async fn serve(hub: &'static Hub, listener: tokio::net::TcpListener) {
    let app = Router::new()
        .route("/mcp/{name}", any(forward_root))
        .route("/mcp/{name}/~/{*rest}", any(forward_path))
        .with_state(hub);
    if let Err(error) = axum::serve(listener, app).await {
        warn!(%error, "MCP hub proxy stopped");
    }
}

async fn forward_root(
    State(hub): State<&'static Hub>,
    Path(name): Path<String>,
    RawQuery(query): RawQuery,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    forward(hub, name, None, query, method, headers, body).await
}

async fn forward_path(
    State(hub): State<&'static Hub>,
    Path((name, rest)): Path<(String, String)>,
    RawQuery(query): RawQuery,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    forward(hub, name, Some(rest), query, method, headers, body).await
}

pub(super) fn upstream_url(base: &str, rest: Option<&str>, query: Option<&str>) -> Option<String> {
    let mut url = url::Url::parse(base).ok()?;
    if let Some(rest) = rest {
        url.set_path(&format!("/{}", rest.trim_start_matches('/')));
        url.set_query(query);
    } else if let Some(query) = query {
        let merged = match url.query() {
            Some(existing) => format!("{existing}&{query}"),
            None => query.to_string(),
        };
        url.set_query(Some(&merged));
    }
    Some(url.to_string())
}

pub(super) fn rewrite_endpoint(data: &str, base: &str, name: &str) -> String {
    let Ok(base) = url::Url::parse(base) else {
        return data.to_string();
    };
    let path = if data.starts_with('/') {
        Some(data.to_string())
    } else {
        url::Url::parse(data).ok().filter(|url| url.origin() == base.origin()).map(|url| {
            let mut path = url.path().to_string();
            if let Some(query) = url.query() {
                path.push('?');
                path.push_str(query);
            }
            path
        })
    };
    match path {
        Some(path) => format!("/mcp/{}/~{path}", super::urlencode(name)),
        None => data.to_string(),
    }
}

async fn forward(
    hub: &'static Hub,
    name: String,
    rest: Option<String>,
    query: Option<String>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(token) = headers.get(TOKEN_HEADER).and_then(|value| value.to_str().ok()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some((spec, guest)) = hub.http_target(token, &name).await else {
        return (StatusCode::FORBIDDEN, "This MCP server is only available while the agent is working on a run").into_response();
    };
    let Transport::Http { url, headers: secret_headers, sse } = &spec.transport else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if body.len() > MAX_BODY {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    let Some(target) = upstream_url(url, rest.as_deref(), query.as_deref()) else {
        return StatusCode::BAD_GATEWAY.into_response();
    };
    if guest && !loka_shared::feeds::public_url(&target) {
        return (StatusCode::FORBIDDEN, "MCP servers for shared devices must be on the public internet").into_response();
    }
    let client = if guest { guest_client() } else { client() };
    let parsed_body = if method == Method::POST && !body.is_empty() {
        serde_json::from_slice::<Value>(&body).ok()
    } else {
        None
    };
    let rpc_method = parsed_body
        .as_ref()
        .and_then(|value| value.get("method"))
        .and_then(Value::as_str);
    let is_tools_list = rpc_method == Some("tools/list");
    let retry_body = (rpc_method == Some("tools/call")).then(|| body.clone());
    let call = UpstreamCall {
        hub,
        client,
        target: &target,
        upstream_base: url,
        headers: &headers,
        secret_headers,
    };
    let (request, first_synthesized) = call.build(method.clone(), parsed_body.as_ref(), body);
    let mut upstream = match request.send().await {
        Ok(upstream) => upstream,
        Err(error) => {
            warn!(server = %name, error = %super::redacted(&error.to_string(), &spec), "MCP proxy request failed");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };
    if upstream.status() == reqwest::StatusCode::BAD_REQUEST {
        if let Some(retry_body) = retry_body {
            let err_status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_REQUEST);
            let err_headers = copy_response_headers(upstream.headers());
            let err_sse = is_event_stream(upstream.headers());
            let Ok(err_bytes) = upstream.bytes().await else {
                return StatusCode::BAD_GATEWAY.into_response();
            };
            if is_header_mismatch_response(&err_bytes, err_sse)
                && refresh_tool_headers(hub, client, &target, url, &headers, secret_headers).await
            {
                let (retry_req, retry_synthesized) = call.build(method, parsed_body.as_ref(), retry_body);
                if retry_synthesized != first_synthesized {
                    match retry_req.send().await {
                        Ok(retried) => upstream = retried,
                        Err(error) => {
                            warn!(server = %name, error = %super::redacted(&error.to_string(), &spec), "MCP proxy retry failed");
                            return StatusCode::BAD_GATEWAY.into_response();
                        }
                    }
                } else {
                    let mut response = Response::new(Body::from(err_bytes));
                    *response.status_mut() = err_status;
                    *response.headers_mut() = err_headers;
                    return response;
                }
            } else {
                let mut response = Response::new(Body::from(err_bytes));
                *response.status_mut() = err_status;
                *response.headers_mut() = err_headers;
                return response;
            }
        }
    }
    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let out = copy_response_headers(upstream.headers());
    let event_stream = is_event_stream(upstream.headers());
    let body = if is_tools_list && status.is_success() && !(*sse && event_stream) {
        match upstream.bytes().await {
            Ok(bytes) => {
                if event_stream {
                    let text = String::from_utf8_lossy(&bytes);
                    hub.record_tool_param_headers(url, extract_tools_from_sse(&text));
                } else if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                    hub.record_tool_param_headers(url, extract_tool_param_headers(&value));
                }
                Body::from(bytes)
            }
            Err(error) => {
                warn!(server = %name, error = %super::redacted(&error.to_string(), &spec), "MCP proxy tools/list read failed");
                return StatusCode::BAD_GATEWAY.into_response();
            }
        }
    } else if *sse && event_stream {
        let base = url.clone();
        let server = name.clone();
        let cache_target = is_tools_list.then(|| url.clone());
        let mut captured = String::new();
        let mut pending = String::new();
        let mut endpoint = false;
        let stream = upstream.bytes_stream().map(move |chunk| {
            let chunk = chunk.map_err(std::io::Error::other)?;
            pending.push_str(&String::from_utf8_lossy(&chunk));
            let mut ready = String::new();
            while let Some(index) = pending.find('\n') {
                let line: String = pending.drain(..=index).collect();
                if let Some(target) = cache_target.as_deref() {
                    if captured.len() + line.len() <= MAX_BODY {
                        captured.push_str(&line);
                        if line.trim().is_empty() {
                            let tools = extract_tools_from_sse(&captured);
                            if !tools.is_empty() {
                                hub.record_tool_param_headers(target, tools);
                            }
                            captured.clear();
                        }
                    }
                }
                let trimmed = line.trim_end_matches(['\r', '\n']);
                if let Some(event) = trimmed.strip_prefix("event:") {
                    endpoint = event.trim() == "endpoint";
                    ready.push_str(&line);
                } else if let Some(data) = trimmed.strip_prefix("data:").filter(|_| endpoint) {
                    ready.push_str(&format!("data: {}\n", rewrite_endpoint(data.trim(), &base, &server)));
                } else {
                    if trimmed.is_empty() {
                        endpoint = false;
                    }
                    ready.push_str(&line);
                }
            }
            Ok::<_, std::io::Error>(Bytes::from(ready))
        });
        Body::from_stream(stream)
    } else {
        Body::from_stream(upstream.bytes_stream())
    };
    let mut response = Response::new(body);
    *response.status_mut() = status;
    *response.headers_mut() = out;
    response
}

fn guest_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| loka_shared::feeds::public_only_client(Duration::from_secs(20)).expect("guest proxy client"))
}

fn client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("proxy client")
    })
}
