#[allow(unused_imports)]
use super::*;

#[derive(Serialize)]
pub struct Me {
    id: Uuid,
    name: Option<String>,
    email: Option<String>,
    handle: String,
    role: Role,
    main_agent_id: Option<Uuid>,
    status_emoji: Option<String>,
    status_text: Option<String>,
    mention_wakes_main: bool,
    before_big_work: loka_shared::world::BeforeBigWork,
    new_art: bool,
    onboarding: bool,
    org: Option<MeOrg>,
    avatar: Option<String>,
    progress: loka_shared::onboarding_guide::UserProgress,
}

#[derive(Serialize)]
pub struct MeOrg {
    id: Uuid,
    name: String,
    slug: String,
    role: loka_shared::orgs::OrgRole,
}

pub(super) fn me_view((id, name, email, main_agent_id, status_emoji, status_text, before_big_work): loka_shared::world::MeRow, role: Role) -> Me {
    let base = name.clone().or_else(|| email.as_deref().and_then(|e| e.split('@').next()).map(String::from)).unwrap_or_default();
    let handle: String = base.chars().filter(|c| c.is_alphanumeric()).collect();
    let handle = if handle.is_empty() { "you".to_string() } else { handle };
    Me {
        id,
        name,
        email,
        handle,
        role,
        main_agent_id,
        status_emoji,
        status_text,
        mention_wakes_main: false,
        before_big_work: loka_shared::world::BeforeBigWork::parse(&before_big_work).unwrap_or_default(),
        new_art: false,
        onboarding: false,
        org: None,
        avatar: None,
        progress: loka_shared::onboarding_guide::UserProgress::default(),
    }
}

pub(super) async fn with_org(state: &AppState, me: &mut Me, viewer: &Viewer) -> Result<(), StatusCode> {
    if let (Some(org), Some(role)) = (viewer.org, viewer.org_role) {
        if let Some(found) = state.world.get_org(org).await.map_err(internal)? {
            me.org = Some(MeOrg { id: found.id, name: found.name, slug: found.slug, role });
        }
        me.main_agent_id = state.world.main_agent_in(viewer.user, org).await.map_err(internal)?;
    } else {
        me.main_agent_id = None;
    }
    Ok(())
}

pub async fn get_me(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Extension(viewer): Extension<Viewer>,
) -> Result<Json<Me>, StatusCode> {
    let row = state.world.me(user.0).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    let mut me = me_view(row, role);
    with_org(&state, &mut me, &viewer).await?;
    me.mention_wakes_main = state.world.mention_wakes_main(user.0).await.map_err(internal)?;
    me.new_art = state.world.new_art(user.0).await.map_err(internal)?;
    me.onboarding = role >= Role::Write && state.world.onboarding_pending(user.0).await.map_err(internal)?;
    me.avatar = loka_shared::avatars::avatar_url(user.0, state.world.avatar_at(user.0).await.map_err(internal)?);
    me.progress = state.world.user_progress(user.0, viewer.org).await.map_err(internal)?;
    Ok(Json(me))
}

pub async fn set_avatar(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    headers: axum::http::HeaderMap,
    bytes: axum::body::Bytes,
) -> Result<Json<Value>, StatusCode> {
    let mime = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !loka_shared::avatars::AVATAR_TYPES.contains(&mime.as_str()) {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    if bytes.is_empty() || bytes.len() > loka_shared::avatars::MAX_AVATAR_BYTES {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let at = state.world.set_avatar(user.0, &mime, &bytes).await.map_err(internal)?;
    Ok(Json(json!({ "avatar": loka_shared::avatars::avatar_url(user.0, Some(at)) })))
}

pub async fn clear_avatar(State(state): State<AppState>, Extension(user): Extension<UserId>) -> Result<StatusCode, StatusCode> {
    state.world.clear_avatar(user.0).await.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_avatar(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
) -> Result<axum::response::Response, StatusCode> {
    use axum::http::header;
    let (mime, bytes) = state.world.avatar_for_viewer(id, user.0).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, max-age=31536000, immutable".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        bytes,
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct SetMe {
    name: Option<String>,
    main_agent_id: Option<Uuid>,
    status: Option<SetStatus>,
    mention_wakes_main: Option<bool>,
    before_big_work: Option<loka_shared::world::BeforeBigWork>,
    new_art: Option<bool>,
    teach_me_dismissed: Option<bool>,
}

#[derive(Deserialize)]
pub struct SetStatus {
    emoji: Option<String>,
    text: Option<String>,
}

pub async fn set_me(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<SetMe>,
) -> Result<Json<Me>, StatusCode> {
    if let Some(name) = body.name.as_deref().map(str::trim) {
        if name.is_empty() || name.chars().count() > 40 || !name.chars().any(|c| c.is_alphanumeric()) {
            return Err(StatusCode::BAD_REQUEST);
        }
        state.world.set_user_name(user.0, name).await.map_err(internal)?;
    }
    if let Some(status) = &body.status {
        let emoji = status.emoji.as_deref().map(str::trim).filter(|e| !e.is_empty());
        let text = status.text.as_deref().map(str::trim).filter(|t| !t.is_empty());
        if emoji.is_some_and(|e| e.chars().count() > 16) || text.is_some_and(|t| t.chars().count() > 100) {
            return Err(StatusCode::BAD_REQUEST);
        }
        state.world.set_user_status(user.0, emoji, text).await.map_err(internal)?;
    }
    if let Some(agent_id) = body.main_agent_id {
        if role < Role::Write {
            return Err(StatusCode::FORBIDDEN);
        }
        let agent = load(&state, agent_id).await?;
        if agent.owner_user_id != Some(user.0) || !viewer.in_org(agent.org_id) {
            return Err(StatusCode::FORBIDDEN);
        }
        make_main(&state, user.0, &agent).await?;
    }
    if let Some(on) = body.mention_wakes_main {
        state.world.set_mention_wakes_main(user.0, on).await.map_err(internal)?;
    }
    if let Some(value) = body.before_big_work {
        state.world.set_before_big_work(user.0, value).await.map_err(internal)?;
    }
    if let Some(on) = body.new_art {
        state.world.set_new_art(user.0, on).await.map_err(internal)?;
    }
    if let Some(dismissed) = body.teach_me_dismissed {
        state.world.set_teach_me_dismissed(user.0, dismissed).await.map_err(internal)?;
    }
    let row = state.world.me(user.0).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    let mut me = me_view(row, role);
    with_org(&state, &mut me, &viewer).await?;
    me.mention_wakes_main = state.world.mention_wakes_main(user.0).await.map_err(internal)?;
    me.new_art = state.world.new_art(user.0).await.map_err(internal)?;
    me.onboarding = role >= Role::Write && state.world.onboarding_pending(user.0).await.map_err(internal)?;
    me.avatar = loka_shared::avatars::avatar_url(user.0, state.world.avatar_at(user.0).await.map_err(internal)?);
    me.progress = state.world.user_progress(user.0, viewer.org).await.map_err(internal)?;
    Ok(Json(me))
}
