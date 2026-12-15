#[allow(unused_imports)]
use super::*;

use loka_shared::world::{ChatInputAnchor, DismissAllInputResult, INPUT_RESOLUTION_DISMISSED, InputTag};

pub async fn list_agent_needs_input(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
    Query(q): Query<Limit>,
) -> Result<Json<Vec<ChatInputAnchor>>, StatusCode> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let anchors = state
        .world
        .list_open_input_anchors(id, user.0, limit)
        .await
        .map_err(internal)?;
    Ok(Json(anchors))
}

pub async fn list_needs_input(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Query(q): Query<Limit>,
) -> Result<Json<Vec<ChatInputAnchor>>, StatusCode> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let anchors = state
        .world
        .list_viewer_open_input_anchors(&viewer, limit)
        .await
        .map_err(internal)?;
    Ok(Json(anchors))
}

pub async fn dismiss_message_input(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(message_id): Path<Uuid>,
) -> Result<Json<AgentMessage>, StatusCode> {
    let Some((existing, _)) = state
        .world
        .get_message_for_input_action(message_id, &viewer)
        .await
        .map_err(internal)?
    else {
        return Err(StatusCode::NOT_FOUND);
    };
    if !existing.needs_input {
        return Err(StatusCode::CONFLICT);
    }
    let updated = state
        .world
        .resolve_message_input(message_id, Some(existing.agent_id), INPUT_RESOLUTION_DISMISSED, Some(viewer.user))
        .await
        .map_err(internal)?
        .unwrap_or(existing);
    Ok(Json(updated))
}

pub async fn reopen_message_input(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(message_id): Path<Uuid>,
) -> Result<Json<AgentMessage>, StatusCode> {
    let Some((existing, _)) = state
        .world
        .get_message_for_input_action(message_id, &viewer)
        .await
        .map_err(internal)?
    else {
        return Err(StatusCode::NOT_FOUND);
    };
    if !existing.needs_input {
        return Err(StatusCode::CONFLICT);
    }
    let updated = state
        .world
        .reopen_message_input(message_id, Some(viewer.user))
        .await
        .map_err(internal)?
        .unwrap_or(existing);
    Ok(Json(updated))
}
#[derive(Deserialize, Default)]
pub struct DismissAllInputBody {
    #[serde(default)]
    pub tag: Option<String>,
}

pub async fn dismiss_all_agent_input(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
    body: Option<Json<DismissAllInputBody>>,
) -> Result<Json<DismissAllInputResult>, StatusCode> {
    let tag = body.and_then(|Json(b)| b.tag);
    let result = state
        .world
        .dismiss_all_agent_inputs(id, user.0, tag.as_deref())
        .await
        .map_err(internal)?;
    Ok(Json(result))
}

#[derive(Deserialize)]
pub struct CreateInputTagBody {
    pub label: String,
    #[serde(default)]
    pub slug: Option<String>,
    #[serde(default)]
    pub tone: Option<String>,
}

#[derive(Deserialize)]
pub struct UpdateInputTagBody {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub tone: Option<String>,
    #[serde(default)]
    pub position: Option<i32>,
}

#[derive(Deserialize)]
pub struct ReorderInputTagsBody {
    pub ids: Vec<Uuid>,
}

pub async fn list_input_tags(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
) -> Result<Json<Vec<InputTag>>, StatusCode> {
    let tags = state
        .world
        .list_input_tags(viewer.user, viewer.org)
        .await
        .map_err(internal)?;
    Ok(Json(tags))
}

pub async fn create_input_tag(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<CreateInputTagBody>,
) -> Result<(StatusCode, Json<InputTag>), StatusCode> {
    let created = state
        .world
        .create_input_tag(viewer.user, viewer.org, &body.label, body.slug.as_deref(), body.tone.as_deref())
        .await
        .map_err(|err| {
            if let Some(sqlx::Error::Database(db)) = err.downcast_ref::<sqlx::Error>() {
                if db.code().as_deref() == Some("23505") {
                    return StatusCode::CONFLICT;
                }
            }
            let msg = err.to_string();
            if msg.contains("required") || msg.contains("slug") {
                return StatusCode::BAD_REQUEST;
            }
            internal(err)
        })?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn update_input_tag(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateInputTagBody>,
) -> Result<Json<InputTag>, StatusCode> {
    let updated = state
        .world
        .update_input_tag(viewer.user, id, body.label.as_deref(), body.tone.as_deref(), body.position)
        .await
        .map_err(|err| {
            let msg = err.to_string();
            if msg.contains("empty") || msg.contains("tone must be") {
                return StatusCode::BAD_REQUEST;
            }
            internal(err)
        })?
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(updated))
}

pub async fn reorder_input_tags(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<ReorderInputTagsBody>,
) -> Result<Json<Vec<InputTag>>, StatusCode> {
    let tags = state
        .world
        .reorder_input_tags(viewer.user, &body.ids)
        .await
        .map_err(internal)?;
    Ok(Json(tags))
}

pub async fn delete_input_tag(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, StatusCode> {
    let deleted = state
        .world
        .delete_input_tag(viewer.user, id)
        .await
        .map_err(internal)?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

pub(super) async fn settle_inputs_for_reply(
    state: &AppState,
    agent_id: Uuid,
    viewer: Uuid,
    answers: Option<Uuid>,
    reply_to: Option<Uuid>,
    quote: Option<&Value>,
    text: &str,
) {
    let mut refs: Vec<String> = Vec::new();
    let quoted_source = quote.and_then(|q| q.get("source")).and_then(Value::as_str);
    if let Some(source) = quoted_source {
        if let Some(token) = source.strip_prefix("msg:").or_else(|| source.strip_prefix("MSG:")) {
            if !token.to_ascii_lowercase().starts_with("ch") {
                refs.push(token.to_string());
            }
        }
    }
    for token in loka_shared::links::refs_in(text) {
        if !token.to_ascii_lowercase().starts_with("ch") && !refs.contains(&token) {
            refs.push(token);
        }
    }
    let req = loka_shared::world::ReplyAttention {
        agent_id,
        viewer,
        answers,
        reply_to,
        quoted_msg_refs: refs,
        quoted_source,
        text,
        up_to_seq: None,
    };
    match state.world.settle_reply_attention(req).await {
        Ok(settlement) => {
            if settlement.remaining_open_anchors > 0 && !text.trim().is_empty() {
                crate::input_resolver::schedule(state.world.clone(), agent_id, viewer, text);
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, agent_id = %agent_id, "failed to settle reply attention");
        }
    }
}
