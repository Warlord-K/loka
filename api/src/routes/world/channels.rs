#[allow(unused_imports)]
use super::*;

#[derive(Serialize)]
pub struct ChannelDetail {
    #[serde(flatten)]
    channel: loka_shared::channels::Channel,
    members: Vec<loka_shared::channels::ChannelMember>,
}

pub async fn list_channels(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
) -> Result<Json<Vec<loka_shared::channels::ChannelSummary>>, StatusCode> {
    Ok(Json(state.world.channels_for_user(viewer.user, viewer.org()).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct NewChannel {
    name: String,
    topic: Option<String>,
    agents: Option<Vec<Uuid>>,
    users: Option<Vec<Uuid>>,
}

pub async fn create_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<NewChannel>,
) -> Result<(StatusCode, Json<ChannelDetail>), StatusCode> {
    for a in body.agents.iter().flatten() {
        let agent = state.world.get_agent(*a).await.map_err(internal)?.ok_or(StatusCode::BAD_REQUEST)?;
        if !access::can_use(&viewer, &agent) {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    for u in body.users.iter().flatten() {
        if !state.world.is_org_member(viewer.org(), *u).await.map_err(internal)? {
            return Err(StatusCode::BAD_REQUEST);
        }
    }
    let channel = state
        .world
        .create_channel(viewer.org, &body.name, body.topic.as_deref().filter(|t| !t.trim().is_empty()), user.0)
        .await
        .map_err(|e| {
            warn!(error = %e, "channel create refused");
            StatusCode::CONFLICT
        })?;
    for a in body.agents.unwrap_or_default() {
        state.world.add_member(channel.id, "agent", a).await.map_err(internal)?;
    }
    for u in body.users.unwrap_or_default() {
        state.world.add_member(channel.id, "user", u).await.map_err(internal)?;
    }
    let members = state.world.channel_members(channel.id).await.map_err(internal)?;
    Ok((StatusCode::CREATED, Json(ChannelDetail { channel, members })))
}

#[derive(Deserialize)]
pub struct OpenDm {
    user_id: Uuid,
}

pub async fn open_dm(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<OpenDm>,
) -> Result<Json<ChannelDetail>, StatusCode> {
    if !state.world.is_org_member(viewer.org(), body.user_id).await.map_err(internal)? {
        return Err(StatusCode::NOT_FOUND);
    }
    let channel = state.world.open_dm(viewer.org(), user.0, body.user_id).await.map_err(internal)?;
    let members = state.world.channel_members(channel.id).await.map_err(internal)?;
    Ok(Json(ChannelDetail { channel, members }))
}

pub(super) async fn visible_channel(state: &AppState, user: Uuid, id: Uuid) -> Result<loka_shared::channels::Channel, StatusCode> {
    let viewer = crate::access::viewer_for(state, user).await?;
    let channel = state.world.get_channel(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    if !viewer.in_org(channel.org_id) {
        return Err(StatusCode::NOT_FOUND);
    }
    if channel.kind != "channel" && !state.world.is_member(id, "user", user).await.map_err(internal)? {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(channel)
}

pub async fn get_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
) -> Result<Json<ChannelDetail>, StatusCode> {
    let channel = visible_channel(&state, user.0, id).await?;
    let members = state.world.channel_members(id).await.map_err(internal)?;
    Ok(Json(ChannelDetail { channel, members }))
}

#[derive(Deserialize)]
pub struct AfterQuery {
    after: Option<i64>,
    before: Option<i64>,
}

pub async fn channel_replies(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path((id, message_id)): Path<(Uuid, i64)>,
) -> Result<Json<Vec<loka_shared::channels::ChannelMessage>>, StatusCode> {
    visible_channel(&state, user.0, id).await?;
    let root = state.world.channel_thread_root(id, message_id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(state.world.channel_thread_with_reply(id, root, loka_shared::channels::THREAD_LIMIT, Some(message_id)).await.map_err(internal)?))
}

pub async fn channel_messages(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
    Query(q): Query<AfterQuery>,
) -> Result<Json<Vec<loka_shared::channels::ChannelMessage>>, StatusCode> {
    visible_channel(&state, user.0, id).await?;
    Ok(Json(state.world.channel_messages_page(id, q.after, q.before, 200).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct PostChannel {
    body: String,
    #[serde(default)]
    attachments: Vec<Uuid>,
    #[serde(default)]
    reply_to: Option<i64>,
    #[serde(default)]
    spoken: bool,
    #[serde(default)]
    quote: Option<Value>,
}

pub async fn post_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
    Json(body): Json<PostChannel>,
) -> Result<(StatusCode, Json<loka_shared::channels::ChannelMessage>), StatusCode> {
    let channel = visible_channel(&state, user.0, id).await?;
    if !state.world.room_poster_ok(channel.id, user.0).await.map_err(internal)? {
        return Err(StatusCode::FORBIDDEN);
    }
    let attachments = attachment_meta(&state, &viewer, &body.attachments).await?;
    let links = visible_links(&state, &viewer, &body.body).await?;
    let msg = state
        .world
        .post_channel_reply(
            &channel,
            loka_shared::channels::Author::User(user.0),
            &body.body,
            {
                let mut meta = json!({ "attachments": attachments, "links": links });
                if body.spoken {
                    meta["spoken"] = json!(true);
                }
                if let Some(mut quote) = state.world.clean_quote(&viewer, body.quote.as_ref()).await.map_err(internal)? {
                    if let Some(org) = viewer.org {
                        state.world.expand_canvas_quote(user.0, org, &mut quote, loka_shared::canvas::QuoteCards::RefsOnly).await.map_err(internal)?;
                        state.world.expand_practice_quote(user.0, loka_shared::access::Role::Write, org, &mut quote).await.map_err(internal)?;
                    }
                    meta["quote"] = quote;
                }
                meta
            },
            body.reply_to,
        )
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    if msg.reply_to.is_none() {
        state.world.mark_channel_read(user.0, id, msg.id).await.map_err(internal)?;
    }
    Ok((StatusCode::CREATED, Json(msg)))
}

pub async fn edit_channel_message(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path((id, message_id)): Path<(Uuid, i64)>,
    Json(body): Json<EditMessage>,
) -> Result<Json<loka_shared::channels::ChannelMessage>, StatusCode> {
    let text = body.body.trim();
    if text.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    visible_channel(&state, user.0, id).await?;
    let msg = state
        .world
        .edit_channel_message(id, message_id, loka_shared::channels::Author::User(user.0), text)
        .await
        .map_err(internal)?
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(msg))
}

pub async fn delete_channel_message(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path((id, message_id)): Path<(Uuid, i64)>,
) -> Result<StatusCode, StatusCode> {
    visible_channel(&state, user.0, id).await?;
    match state.world.delete_channel_message(id, message_id, user.0).await.map_err(internal)? {
        loka_shared::channels::DeleteOutcome::Deleted => Ok(StatusCode::NO_CONTENT),
        loka_shared::channels::DeleteOutcome::NotFound => Err(StatusCode::NOT_FOUND),
        loka_shared::channels::DeleteOutcome::HasReplies => Err(StatusCode::CONFLICT),
    }
}

#[derive(Deserialize)]
pub struct MemberBody {
    kind: String,
    id: Uuid,
}

pub async fn add_channel_member(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
    Json(body): Json<MemberBody>,
) -> Result<StatusCode, StatusCode> {
    let channel = visible_channel(&state, user.0, id).await?;
    if channel.kind != "channel" || !matches!(body.kind.as_str(), "user" | "agent") {
        return Err(StatusCode::BAD_REQUEST);
    }
    if body.kind == "agent" {
        let agent = state.world.get_agent(body.id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
        if !loka_shared::access::can_use(&viewer, &agent) {
            return Err(StatusCode::FORBIDDEN);
        }
    } else if !state.world.is_org_member(viewer.org(), body.id).await.map_err(internal)? {
        return Err(StatusCode::NOT_FOUND);
    }
    state.world.add_member(id, &body.kind, body.id).await.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove_channel_member(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path((id, kind, member)): Path<(Uuid, String, Uuid)>,
) -> Result<StatusCode, StatusCode> {
    visible_channel(&state, user.0, id).await?;
    let role = viewer.role;
    let allowed = role == Role::Admin
        || (kind == "user" && member == user.0)
        || (kind == "agent"
            && state
                .world
                .get_agent(member)
                .await
                .map_err(internal)?
                .is_some_and(|agent| access::can_manage(&viewer, &agent)));
    if !allowed {
        return Err(StatusCode::FORBIDDEN);
    }
    state.world.remove_member(id, &kind, member).await.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ReadBody {
    last_id: i64,
}

pub async fn read_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
    Json(body): Json<ReadBody>,
) -> Result<StatusCode, StatusCode> {
    state.world.mark_channel_read(user.0, id, body.last_id).await.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}
