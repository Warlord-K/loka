#[allow(unused_imports)]
use super::*;

pub const MAX_UPLOAD: usize = 10 * 1024 * 1024;

pub(super) const INLINE_FILE_CHARS: usize = 60_000;

pub(super) const INLINE_TOTAL_CHARS: usize = 150_000;

pub(super) const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

pub(super) fn readable_as_text(mime: &str, name: &str) -> bool {
    const TEXT_TYPES: [&str; 8] = [
        "application/json",
        "application/xml",
        "application/x-yaml",
        "application/yaml",
        "application/toml",
        "application/javascript",
        "application/x-sh",
        "application/sql",
    ];
    const TEXT_EXTENSIONS: [&str; 24] = [
        "txt", "md", "csv", "tsv", "json", "yaml", "yml", "toml", "xml", "html", "css", "js", "ts", "tsx", "jsx", "py", "rs",
        "go", "sh", "sql", "log", "swift", "java", "rb",
    ];
    let ext = name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default();
    mime.starts_with("text/") || TEXT_TYPES.contains(&mime) || TEXT_EXTENSIONS.contains(&ext.as_str())
}

pub(crate) async fn inline_files(state: &AppState, org: Option<Uuid>, attachments: &Value) -> Result<Value, StatusCode> {
    let mut files = Vec::new();
    let mut budget = INLINE_TOTAL_CHARS;
    for attachment in attachments.as_array().into_iter().flatten() {
        let mime = attachment.get("mime").and_then(Value::as_str).unwrap_or("");
        if IMAGE_TYPES.contains(&mime) {
            continue;
        }
        let name = attachment.get("name").and_then(Value::as_str).unwrap_or("file");
        let id = attachment.get("id").and_then(Value::as_str).and_then(|id| id.parse::<Uuid>().ok());
        let mut file = json!({ "name": name, "mime": mime, "id": id, "size": attachment.get("size") });
        if let (true, Some(id)) = (readable_as_text(mime, name) && budget > 0, id) {
            if let Some((_, bytes)) = state.world.get_upload(id, org).await.map_err(internal)? {
                if let Ok(text) = String::from_utf8(bytes) {
                    let limit = INLINE_FILE_CHARS.min(budget);
                    let cut: String = text.chars().take(limit).collect();
                    budget = budget.saturating_sub(cut.chars().count());
                    file["truncated"] = json!(cut.len() < text.len());
                    file["text"] = json!(cut);
                }
            }
        }
        files.push(file);
    }
    Ok(Value::Array(files))
}

#[derive(Deserialize)]
pub struct UploadQuery {
    name: Option<String>,
}

pub async fn upload(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Query(q): Query<UploadQuery>,
    headers: axum::http::HeaderMap,
    bytes: axum::body::Bytes,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    let mime = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let valid = mime.split_once('/').is_some_and(|(kind, sub)| {
        let ok = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c));
        ok(kind) && ok(sub)
    });
    let mime = if valid { mime } else { "application/octet-stream".to_string() };
    if bytes.is_empty() || bytes.len() > MAX_UPLOAD {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let name: String = q.name.unwrap_or_default().chars().take(120).collect();
    let up = state.world.insert_upload(&mime, &name, &bytes, Some(user.0)).await.map_err(internal)?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": up.id, "mime": up.mime, "name": up.name, "url": format!("/api/world/uploads/{}", up.id) })),
    ))
}

pub(super) const MEDIA_CHUNK: usize = 2 * 1024 * 1024;

pub(super) const UPLOAD_ACCESS_TTL: std::time::Duration = std::time::Duration::from_secs(60);

pub(super) type UploadKey = (Uuid, Uuid, bool, Uuid);

pub(super) type UploadAccess = std::collections::HashMap<UploadKey, (String, usize, std::time::Instant)>;

pub(super) fn upload_access_cache() -> std::sync::MutexGuard<'static, UploadAccess> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<UploadAccess>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}
pub fn clear_upload_access_cache() {
    upload_access_cache().clear();
}

pub(super) async fn upload_info(state: &AppState, viewer: &Viewer, id: Uuid) -> Result<Option<(String, usize)>, StatusCode> {
    let Some(org) = viewer.org else { return Ok(None) };
    let key = (viewer.user, org, viewer.role == Role::Admin, id);
    let now = std::time::Instant::now();
    if let Some((mime, len, at)) = upload_access_cache().get(&key) {
        if now.duration_since(*at) < UPLOAD_ACCESS_TTL {
            return Ok(Some((mime.clone(), *len)));
        }
    }
    let Some((mime, len)) = state.world.upload_info_for_viewer(id, viewer).await.map_err(internal)? else {
        return Ok(None);
    };
    let len = usize::try_from(len).unwrap_or(0);
    let mut cache = upload_access_cache();
    if cache.len() > 20_000 {
        cache.retain(|_, (_, _, at)| now.duration_since(*at) < UPLOAD_ACCESS_TTL);
    }
    cache.insert(key, (mime.clone(), len, now));
    Ok(Some((mime, len)))
}

pub fn served_range(range: &str, len: usize) -> Option<(usize, usize)> {
    let (start, end) = loka_shared::media::parse_range(range, len)?;
    Some((start, end.min(start + MEDIA_CHUNK - 1)))
}

pub async fn get_upload(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
    method: axum::http::Method,
    headers: axum::http::HeaderMap,
) -> Result<axum::response::Response, StatusCode> {
    use axum::http::header;
    let (mime, len) = upload_info(&state, &viewer, id).await?.ok_or(StatusCode::NOT_FOUND)?;
    let inline = loka_shared::media::is_media(&mime);
    let common = [
        (header::CONTENT_TYPE, if inline { mime } else { "application/octet-stream".to_string() }),
        (header::CACHE_CONTROL, "private, max-age=31536000, immutable".to_string()),
        (header::CONTENT_DISPOSITION, if inline { "inline".to_string() } else { "attachment".to_string() }),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        (header::ACCEPT_RANGES, "bytes".to_string()),
    ];
    if method == axum::http::Method::HEAD {
        return Ok((common, [(header::CONTENT_LENGTH, len.to_string())]).into_response());
    }
    let slice = |start: usize, end: usize| state.world.upload_slice(id, start as i64, (end + 1 - start) as i64);
    let Some(range) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) else {
        let bytes = if len == 0 { Vec::new() } else { slice(0, len - 1).await.map_err(internal)? };
        return Ok((common, bytes).into_response());
    };
    match served_range(range, len) {
        Some((start, end)) => {
            let bytes = slice(start, end).await.map_err(internal)?;
            Ok((StatusCode::PARTIAL_CONTENT, common, [(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))], bytes).into_response())
        }
        None => Ok((StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{len}"))]).into_response()),
    }
}
