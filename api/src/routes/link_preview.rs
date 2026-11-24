use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::{
    extract::Query,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use loka_shared::link_preview::{self, LinkPreview};
use serde::Deserialize;

use crate::auth::UserId;

const KEEP: Duration = Duration::from_secs(6 * 60 * 60);
const KEEP_MISS: Duration = Duration::from_secs(10 * 60);
const MAX_ENTRIES: usize = 2000;

type Entry = (Instant, Option<LinkPreview>);

static PAGES: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Deserialize)]
pub struct LinkQuery {
    url: String,
}

fn cached(url: &str) -> Option<Option<LinkPreview>> {
    let pages = PAGES.lock().ok()?;
    let (at, preview) = pages.get(url)?;
    let keep = if preview.is_some() { KEEP } else { KEEP_MISS };
    (at.elapsed() < keep).then(|| preview.clone())
}

fn remember(url: &str, preview: Option<LinkPreview>) {
    let Ok(mut pages) = PAGES.lock() else { return };
    if pages.len() >= MAX_ENTRIES {
        pages.retain(|_, (at, p)| at.elapsed() < if p.is_some() { KEEP } else { KEEP_MISS });
        if pages.len() >= MAX_ENTRIES {
            pages.clear();
        }
    }
    pages.insert(url.to_string(), (Instant::now(), preview));
}

fn known_image(url: &str) -> bool {
    PAGES.lock().map(|pages| pages.values().any(|(_, p)| p.as_ref().and_then(|p| p.image.as_deref()) == Some(url))).unwrap_or(false)
}

pub async fn link_embed(Extension(_user): Extension<UserId>, Query(q): Query<LinkQuery>) -> Result<Json<LinkPreview>, StatusCode> {
    if q.url.len() > 2048 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let preview = match cached(&q.url) {
        Some(hit) => hit,
        None => {
            let fresh = link_preview::preview(&q.url).await.ok().filter(|p| p.title.is_some());
            remember(&q.url, fresh.clone());
            fresh
        }
    };
    preview.map(Json).ok_or(StatusCode::NOT_FOUND)
}

pub async fn link_image(Extension(_user): Extension<UserId>, Query(q): Query<LinkQuery>) -> Response {
    if !known_image(&q.url) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match link_preview::image(&q.url).await {
        Ok((mime, bytes)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=21600".to_string()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
                (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox".to_string()),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}
