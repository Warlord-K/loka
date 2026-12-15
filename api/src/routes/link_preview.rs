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
    PAGES
        .lock()
        .map(|pages| {
            pages.values().any(|(_, p)| {
                p.as_ref()
                    .is_some_and(|p| p.image.as_deref() == Some(url) || p.author_avatar.as_deref() == Some(url))
            })
        })
        .unwrap_or(false)
}

pub async fn link_embed(Extension(_user): Extension<UserId>, Query(q): Query<LinkQuery>) -> Result<Json<LinkPreview>, StatusCode> {
    if q.url.len() > 2048 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let preview = match cached(&q.url) {
        Some(hit) => hit,
        None => {
            let fresh = link_preview::preview(&q.url).await.ok().filter(LinkPreview::has_content);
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

type IconEntry = (Instant, Option<(String, Vec<u8>)>);

static ICONS: LazyLock<Mutex<HashMap<String, IconEntry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
const ICON_ENTRIES: usize = 1000;

#[derive(Deserialize)]
pub struct IconQuery {
    host: String,
}

pub async fn site_icon(Extension(_user): Extension<UserId>, Query(q): Query<IconQuery>) -> Response {
    let Some(host) = link_preview::icon_host(&q.host) else { return StatusCode::BAD_REQUEST.into_response() };
    let hit = ICONS.lock().ok().and_then(|icons| {
        icons.get(&host).and_then(|(at, icon)| (at.elapsed() < if icon.is_some() { KEEP } else { KEEP_MISS }).then(|| icon.clone()))
    });
    let icon = match hit {
        Some(icon) => icon,
        None => {
            let fresh = link_preview::favicon(&host).await.ok();
            if let Ok(mut icons) = ICONS.lock() {
                if icons.len() >= ICON_ENTRIES {
                    icons.clear();
                }
                icons.insert(host.clone(), (Instant::now(), fresh.clone()));
            }
            fresh
        }
    };
    match icon {
        Some((mime, bytes)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=86400".to_string()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
                (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox".to_string()),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
