use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime};

use serde_json::{json, Value};
use uuid::Uuid;

use super::{gzip, RunnerApi};

const KEEP_FOR: Duration = Duration::from_secs(24 * 3600);

pub(super) fn prune(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .ok()
            .filter(|m| m.is_file())
            .and_then(|m| m.modified().ok())
            .and_then(|at| now.duration_since(at).ok())
            .is_some_and(|age| age > KEEP_FOR);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

const CANVAS_FILE_TOOLS: [&str; 2] = ["create_canvas", "canvas_add_items"];
const MAX_CANVAS_FILES: usize = 24;

fn item_files(request: &Value) -> bool {
    request
        .pointer("/params/arguments/items")
        .and_then(Value::as_array)
        .is_some_and(|items| items.iter().any(|item| item.get("file").and_then(Value::as_str).is_some_and(|f| !f.trim().is_empty())))
}

pub(super) fn wants_files(request: &Value) -> bool {
    if request.get("method").and_then(Value::as_str) != Some("tools/call") {
        return false;
    }
    match request.pointer("/params/name").and_then(Value::as_str) {
        Some("show_media") => request.pointer("/params/arguments/files").and_then(Value::as_array).is_some_and(|files| !files.is_empty()),
        Some(name) => CANVAS_FILE_TOOLS.contains(&name) && item_files(request),
        None => false,
    }
}

pub(super) fn wants_upload(request: &Value) -> bool {
    request.get("method").and_then(Value::as_str) == Some("tools/call") && request.pointer("/params/name").and_then(Value::as_str) == Some("get_upload")
}

pub(super) fn upload_id(request: &Value) -> Result<Uuid, String> {
    let raw = request.pointer("/params/arguments/upload_id").and_then(Value::as_str).unwrap_or("").trim();
    raw.trim_start_matches("upload:").parse().map_err(|_| format!("{raw:?} is not an upload id"))
}

pub(super) fn answer(request: &Value, text: String) -> Value {
    json!({ "jsonrpc": "2.0", "id": request.get("id").cloned().unwrap_or(Value::Null), "result": { "content": [{ "type": "text", "text": text }] } })
}

pub(super) async fn save_upload(api: &RunnerApi, lease_id: Uuid, token: &str, roots: &[PathBuf], request: &Value) -> Result<String, String> {
    let id = upload_id(request)?;
    let dir = roots.get(1).ok_or_else(|| "this job has no media folder to save into: get_upload works only in quests on your owner's own device, not on cloud runners".to_string())?;
    let response = api
        .client
        .get(api.lease_url(lease_id, &format!("/uploads/{id}")))
        .header("Authorization", format!("RunnerMcp {token}"))
        .send()
        .await
        .map_err(|e| format!("could not fetch the upload: {e}"))?;
    let status = response.status();
    let answer: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(answer.get("message").and_then(Value::as_str).unwrap_or("the upload could not be fetched").to_string());
    }
    let text = |key: &str| answer.get(key).and_then(Value::as_str).unwrap_or("");
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, text("data_base64")).map_err(|_| "the upload came back unreadable".to_string())?;
    if bytes.len() > loka_shared::media::MAX_VIDEO {
        return Err(format!("the upload is larger than {} MB", loka_shared::media::MAX_VIDEO / (1024 * 1024)));
    }
    let name = loka_shared::media::attachment_file_name(id, text("name"), text("mime"));
    let path = dir.join(&name);
    if path.parent() != Some(dir.as_path()) {
        return Err("the upload name is not usable".into());
    }
    tokio::fs::write(&path, &bytes).await.map_err(|e| format!("could not save the upload: {e}"))?;
    Ok(format!("Saved {} ({}, {} bytes) to {}", text("name"), text("mime"), bytes.len(), path.display()))
}

pub(super) fn refusal(request: &Value, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": request.get("id").cloned().unwrap_or(Value::Null), "result": {
        "content": [{ "type": "text", "text": message }], "isError": true
    }})
}

pub(super) fn resolve(raw: &str, roots: &[PathBuf]) -> Result<PathBuf, String> {
    let raw = raw.trim();
    let path = Path::new(raw);
    let candidate = if path.is_absolute() {
        path.to_path_buf()
    } else {
        roots.first().ok_or_else(|| "this job has no work folder".to_string())?.join(path)
    };
    let real = candidate.canonicalize().map_err(|_| format!("{raw} does not exist"))?;
    let inside = roots.iter().filter_map(|root| root.canonicalize().ok()).any(|root| real.starts_with(&root));
    if !inside {
        return Err(format!("{raw} is outside your work folder and the folder the browser and screen tools save to"));
    }
    let meta = std::fs::metadata(&real).map_err(|_| format!("{raw} cannot be read"))?;
    if !meta.is_file() {
        return Err(format!("{raw} is not a file"));
    }
    if meta.len() > loka_shared::media::MAX_VIDEO as u64 {
        return Err(format!("{raw} is larger than {} MB", loka_shared::media::MAX_VIDEO / (1024 * 1024)));
    }
    Ok(real)
}

type LeaseUploads = HashMap<[u8; 32], Uuid>;
static UPLOAD_CACHE: LazyLock<Mutex<HashMap<Uuid, LeaseUploads>>> = LazyLock::new(Default::default);

pub(super) fn drop_lease_cache(lease_id: Uuid) {
    if let Ok(mut cache) = UPLOAD_CACHE.lock() {
        cache.remove(&lease_id);
    }
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

struct PreparedFile {
    name: String,
    bytes: Vec<u8>,
    hash: [u8; 32],
}

const MAX_CONCURRENT_UPLOADS: usize = 6;

async fn preflight_file(raw: &str, roots: &[PathBuf]) -> Result<PreparedFile, String> {
    let raw = raw.to_string();
    let roots = roots.to_vec();
    let path = tokio::task::spawn_blocking(move || resolve(&raw, &roots))
        .await
        .map_err(|_| "file check failed".to_string())??;
    let bytes = tokio::fs::read(&path).await.map_err(|_| format!("{} cannot be read", path.display()))?;
    let display = path.display().to_string();
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    let (bytes, hash) = tokio::task::spawn_blocking(move || {
        loka_shared::media::checked(&bytes).map_err(|e| format!("{display}: {e}"))?;
        let hash = sha256(&bytes);
        Ok::<_, String>((bytes, hash))
    })
    .await
    .map_err(|_| "file check failed".to_string())??;
    Ok(PreparedFile { name, bytes, hash })
}

fn cached_upload(lease_id: Uuid, hash: &[u8; 32]) -> Option<Uuid> {
    UPLOAD_CACHE.lock().ok()?.get(&lease_id)?.get(hash).copied()
}

fn remember_upload(lease_id: Uuid, hash: [u8; 32], id: Uuid) {
    if let Ok(mut cache) = UPLOAD_CACHE.lock() {
        cache.entry(lease_id).or_default().insert(hash, id);
    }
}

fn evict_uploads(lease_id: Uuid, entries: &[([u8; 32], Uuid)]) {
    if let Ok(mut cache) = UPLOAD_CACHE.lock() {
        if let Some(map) = cache.get_mut(&lease_id) {
            for (hash, id) in entries {
                if map.get(hash) == Some(id) {
                    map.remove(hash);
                }
            }
        }
    }
}

async fn upload_prepared(api: &RunnerApi, lease_id: Uuid, token: &str, file: &PreparedFile) -> Result<(Uuid, bool), String> {
    if let Some(existing) = cached_upload(lease_id, &file.hash) {
        return Ok((existing, false));
    }
    let raw = file.bytes.clone();
    let body = tokio::task::spawn_blocking(move || gzip(&raw))
        .await
        .map_err(|_| "compression failed".to_string())?
        .map_err(|e| e.to_string())?;
    let response = api
        .client
        .post(api.lease_url(lease_id, "/media"))
        .query(&[("name", file.name.as_str())])
        .header("Authorization", format!("RunnerMcp {token}"))
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .header(reqwest::header::CONTENT_ENCODING, "gzip")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("could not upload {}: {e}", file.name))?;
    let status = response.status();
    let answer: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let why = answer.get("message").and_then(Value::as_str).unwrap_or("the upload was refused");
        return Err(format!("{}: {why}", file.name));
    }
    let raw_id = answer.get("id").and_then(Value::as_str).ok_or_else(|| format!("{}: the upload gave no id", file.name))?;
    let id: Uuid = raw_id.parse().map_err(|_| format!("{}: the upload gave an unreadable id", file.name))?;
    remember_upload(lease_id, file.hash, id);
    Ok((id, true))
}

async fn upload_batch(
    api: &RunnerApi,
    lease_id: Uuid,
    token: &str,
    prepared: Vec<(usize, PreparedFile)>,
) -> Result<(Vec<(usize, Uuid)>, Vec<([u8; 32], Uuid)>), String> {
    let mut unique: Vec<PreparedFile> = Vec::new();
    let mut indices_by_hash: HashMap<[u8; 32], Vec<usize>> = HashMap::new();
    for (index, file) in prepared {
        let hash = file.hash;
        let entry = indices_by_hash.entry(hash).or_default();
        if entry.is_empty() {
            unique.push(file);
        }
        entry.push(index);
    }
    let limiter = std::sync::Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_UPLOADS));
    let mut tasks = tokio::task::JoinSet::new();
    for file in unique {
        let permit = limiter.clone().acquire_owned().await.map_err(|_| "upload cancelled".to_string())?;
        let api = api.clone();
        let token = token.to_string();
        tasks.spawn(async move {
            let _permit = permit;
            let hash = file.hash;
            upload_prepared(&api, lease_id, &token, &file).await.map(|(id, created)| (hash, id, created))
        });
    }
    let mut fresh = Vec::new();
    let mut resolved = Vec::new();
    let mut first_err = None;
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(Ok((hash, id, created))) => {
                if created {
                    fresh.push((hash, id));
                }
                if let Some(indices) = indices_by_hash.remove(&hash) {
                    for index in indices {
                        resolved.push((index, id));
                    }
                }
            }
            Ok(Err(err)) => {
                if first_err.is_none() {
                    first_err = Some(err);
                }
            }
            Err(_) => {
                if first_err.is_none() {
                    first_err = Some("upload task failed".to_string());
                }
            }
        }
    }
    if let Some(err) = first_err {
        rollback_fresh(api, lease_id, token, &fresh).await;
        return Err(err);
    }
    resolved.sort_by_key(|(index, _)| *index);
    Ok((resolved, fresh))
}

pub(super) async fn rollback_fresh(api: &RunnerApi, lease_id: Uuid, token: &str, fresh: &[([u8; 32], Uuid)]) {
    if fresh.is_empty() {
        return;
    }
    let ids: Vec<Uuid> = fresh.iter().map(|(_, id)| *id).collect();
    let ok = api
        .client
        .post(api.lease_url(lease_id, "/media/rollback"))
        .header("Authorization", format!("RunnerMcp {token}"))
        .json(&json!({ "ids": ids }))
        .send()
        .await
        .is_ok_and(|resp| resp.status().is_success());
    if ok {
        evict_uploads(lease_id, fresh);
    }
}

pub(super) fn mcp_call_failed(body: &[u8]) -> bool {
    let Ok(parsed) = serde_json::from_slice::<Value>(body) else {
        return false;
    };
    parsed.get("error").is_some_and(|e| !e.is_null())
        || parsed.pointer("/result/isError").and_then(Value::as_bool) == Some(true)
}

async fn upload_item_files(api: &RunnerApi, lease_id: Uuid, token: &str, roots: &[PathBuf], request: &mut Value) -> Result<Vec<([u8; 32], Uuid)>, String> {
    let Some(items) = request.pointer("/params/arguments/items").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    if items.iter().filter(|item| item.get("file").is_some()).count() > MAX_CANVAS_FILES {
        return Err(format!("place at most {MAX_CANVAS_FILES} files at a time"));
    }
    let mut prepared: Vec<(usize, PreparedFile)> = Vec::new();
    for (index, item) in items.iter().enumerate() {
        let Some(fields) = item.as_object() else { continue };
        let Some(file) = fields.get("file") else { continue };
        let file = file.as_str().ok_or_else(|| "file is a path".to_string())?;
        prepared.push((index, preflight_file(file, roots).await?));
    }
    let (resolved_ids, fresh) = upload_batch(api, lease_id, token, prepared).await?;
    if let Some(items) = request.pointer_mut("/params/arguments/items").and_then(Value::as_array_mut) {
        for (index, id) in resolved_ids {
            if let Some(fields) = items.get_mut(index).and_then(Value::as_object_mut) {
                fields.remove("file");
                fields.insert("upload_id".into(), Value::String(id.to_string()));
            }
        }
    }
    Ok(fresh)
}

pub(super) async fn upload_files(api: &RunnerApi, lease_id: Uuid, token: &str, roots: &[PathBuf], request: &mut Value) -> Result<Vec<([u8; 32], Uuid)>, String> {
    if request.pointer("/params/name").and_then(Value::as_str) != Some("show_media") {
        return upload_item_files(api, lease_id, token, roots, request).await;
    }
    let files: Vec<String> = request
        .pointer("/params/arguments/files")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    if files.len() > loka_shared::media::MAX_PER_CALL {
        return Err(format!("show at most {} at a time", loka_shared::media::MAX_PER_CALL));
    }
    let mut prepared = Vec::with_capacity(files.len());
    for (index, file) in files.iter().enumerate() {
        prepared.push((index, preflight_file(file, roots).await?));
    }
    let (resolved, fresh) = upload_batch(api, lease_id, token, prepared).await?;
    let ids: Vec<Value> = resolved.into_iter().map(|(_, id)| Value::String(id.to_string())).collect();
    let Some(args) = request.pointer_mut("/params/arguments").and_then(Value::as_object_mut) else {
        rollback_fresh(api, lease_id, token, &fresh).await;
        return Err("show_media needs arguments".into());
    };
    args.remove("files");
    let mut all = args.get("upload_ids").and_then(Value::as_array).cloned().unwrap_or_default();
    all.extend(ids);
    args.insert("upload_ids".into(), Value::Array(all));
    Ok(fresh)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_must_stay_inside_the_job_roots() {
        let base = std::env::temp_dir().join(format!("loka-media-test-{}", Uuid::new_v4().simple()));
        let work = base.join("work");
        let shots = base.join("media");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&shots).unwrap();
        std::fs::write(work.join("a.png"), b"x").unwrap();
        std::fs::write(shots.join("b.png"), b"x").unwrap();
        std::fs::write(base.join("secret.png"), b"x").unwrap();
        std::os::unix::fs::symlink(base.join("secret.png"), work.join("link.png")).unwrap();
        let roots = vec![work.clone(), shots.clone()];
        assert!(resolve("a.png", &roots).is_ok());
        assert!(resolve(shots.join("b.png").to_str().unwrap(), &roots).is_ok());
        assert!(resolve("../secret.png", &roots).is_err());
        assert!(resolve("link.png", &roots).is_err());
        assert!(resolve(base.join("secret.png").to_str().unwrap(), &roots).is_err());
        assert!(resolve("missing.png", &roots).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn get_upload_calls_are_recognised_and_their_ids_checked() {
        let call = |name: &str, args: Value| json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } });
        let id = Uuid::new_v4();
        assert!(wants_upload(&call("get_upload", json!({ "upload_id": id.to_string() }))));
        assert!(!wants_upload(&call("show_media", json!({ "upload_id": id.to_string() }))));
        assert!(!wants_upload(&json!({ "method": "tools/list", "params": { "name": "get_upload" } })));
        assert_eq!(upload_id(&call("get_upload", json!({ "upload_id": id.to_string() }))), Ok(id));
        assert_eq!(upload_id(&call("get_upload", json!({ "upload_id": format!("upload:{id}") }))), Ok(id));
        assert!(upload_id(&call("get_upload", json!({ "upload_id": "../../etc/passwd" }))).is_err());
        assert!(upload_id(&call("get_upload", json!({}))).is_err());
    }

    #[test]
    fn only_show_media_with_files_is_handled() {
        let call = |args: Value| json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "show_media", "arguments": args } });
        assert!(wants_files(&call(json!({ "files": ["a.png"] }))));
        assert!(!wants_files(&call(json!({ "urls": ["https://x.test/a.png"] }))));
        assert!(!wants_files(&json!({ "method": "tools/call", "params": { "name": "list_tasks", "arguments": { "files": ["a"] } } })));
        let canvas = |name: &str, items: Value| json!({ "method": "tools/call", "params": { "name": name, "arguments": { "items": items } } });
        assert!(wants_files(&canvas("canvas_add_items", json!([{ "kind": "image", "file": "a.png" }]))));
        assert!(wants_files(&canvas("create_canvas", json!([{ "kind": "note", "text": "x" }, { "kind": "model", "file": "m.glb" }]))));
        assert!(!wants_files(&canvas("canvas_add_items", json!([{ "kind": "note", "text": "x" }]))));
        assert!(!wants_files(&canvas("canvas_update_items", json!([{ "id": "a", "file": "a.png" }]))));
    }

    #[test]
    fn detects_mcp_error_and_manages_lease_upload_cache() {
        assert!(mcp_call_failed(br#"{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad"}}"#));
        assert!(mcp_call_failed(br#"{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"bad"}]}}"#));
        assert!(!mcp_call_failed(br#"{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"ok"}]}}"#));
        assert!(!mcp_call_failed(b"not-json"));

        let lease = Uuid::new_v4();
        let hash = sha256(b"fake-png");
        let id = Uuid::new_v4();
        assert_eq!(cached_upload(lease, &hash), None);
        remember_upload(lease, hash, id);
        assert_eq!(cached_upload(lease, &hash), Some(id));
        evict_uploads(lease, &[(hash, id)]);
        assert_eq!(cached_upload(lease, &hash), None);
        remember_upload(lease, hash, id);
        drop_lease_cache(lease);
        assert_eq!(cached_upload(lease, &hash), None);
    }

    #[tokio::test]
    async fn preflight_dedup_and_partial_rollback_avoid_quota_burn() {
        use axum::{routing::post, Json, Router};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let uploads = Arc::new(AtomicUsize::new(0));
        let rollbacks = Arc::new(Mutex::new(Vec::<Uuid>::new()));
        let fail_on = Arc::new(AtomicUsize::new(0));

        let up_count = uploads.clone();
        let fail_at = fail_on.clone();
        let rb_ids = rollbacks.clone();
        let app = Router::new()
            .route(
                "/api/runner/leases/{lease_id}/media",
                post(move || {
                    let up_count = up_count.clone();
                    let fail_at = fail_at.clone();
                    async move {
                        let n = up_count.fetch_add(1, Ordering::SeqCst) + 1;
                        if fail_at.load(Ordering::SeqCst) == n {
                            return (axum::http::StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "message": "boom" })));
                        }
                        (axum::http::StatusCode::CREATED, Json(json!({ "id": Uuid::new_v4(), "mime": "image/png", "name": "a.png" })))
                    }
                }),
            )
            .route(
                "/api/runner/leases/{lease_id}/media/rollback",
                post(move |Json(body): Json<Value>| {
                    let rb_ids = rb_ids.clone();
                    async move {
                        let ids: Vec<Uuid> = body["ids"].as_array().unwrap().iter().filter_map(|v| v.as_str()?.parse().ok()).collect();
                        rb_ids.lock().unwrap().extend(ids);
                        (axum::http::StatusCode::OK, Json(json!({ "rolled_back": 1 })))
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let api = RunnerApi {
            client: reqwest::Client::new(),
            stream_client: reqwest::Client::new(),
            base_url: format!("http://{addr}"),
            runner_id: Uuid::new_v4(),
            token: "runner-tok".into(),
        };
        let dir = std::env::temp_dir().join(format!("loka-media-preflight-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ok1.png"), b"\x89PNG\r\n\x1a\nfirst").unwrap();
        std::fs::write(dir.join("ok1_copy.png"), b"\x89PNG\r\n\x1a\nfirst").unwrap();
        std::fs::write(dir.join("ok2.png"), b"\x89PNG\r\n\x1a\nsecond").unwrap();
        std::fs::write(dir.join("bad.txt"), b"not an image").unwrap();
        let roots = vec![dir.clone()];
        let lease = Uuid::new_v4();

        let mut bad_req = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "create_canvas", "arguments": { "title": "T", "items": [
                { "kind": "image", "file": "ok1.png" },
                { "kind": "image", "file": "bad.txt" }
            ] } }
        });
        assert!(upload_files(&api, lease, "mcp", &roots, &mut bad_req).await.is_err());
        assert_eq!(uploads.load(Ordering::SeqCst), 0, "preflight must reject before uploading any file");

        let mut dup_req = json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": { "name": "create_canvas", "arguments": { "title": "T", "items": [
                { "kind": "image", "file": "ok1.png" },
                { "kind": "image", "file": "ok1_copy.png" }
            ] } }
        });
        let fresh = upload_files(&api, lease, "mcp", &roots, &mut dup_req).await.unwrap();
        assert_eq!(uploads.load(Ordering::SeqCst), 1, "identical content must upload once per lease");
        assert_eq!(fresh.len(), 1);
        let items = dup_req["params"]["arguments"]["items"].as_array().unwrap();
        assert_eq!(items[0]["upload_id"], items[1]["upload_id"]);

        rollback_fresh(&api, lease, "mcp", &fresh).await;
        assert_eq!(rollbacks.lock().unwrap().len(), 1);

        fail_on.store(3, Ordering::SeqCst);
        let mut partial_req = json!({
            "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": { "name": "create_canvas", "arguments": { "title": "T", "items": [
                { "kind": "image", "file": "ok1.png" },
                { "kind": "image", "file": "ok2.png" }
            ] } }
        });
        assert!(upload_files(&api, lease, "mcp", &roots, &mut partial_req).await.is_err());
        assert_eq!(rollbacks.lock().unwrap().len(), 2, "partial upload failure must roll back first upload");

        drop_lease_cache(lease);
        server.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
