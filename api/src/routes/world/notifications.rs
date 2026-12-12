#[allow(unused_imports)]
use super::*;

#[derive(Deserialize)]
pub struct BellQuery {
    #[serde(default)]
    cleared: bool,
}

pub async fn notifications(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Query(q): Query<BellQuery>,
) -> Result<Json<loka_shared::world::Notifications>, StatusCode> {
    Ok(Json(state.world.notifications(user.0, viewer.org, 60, q.cleared).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct AwayQuery {
    since: DateTime<Utc>,
}

pub async fn away_summary(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Query(q): Query<AwayQuery>,
) -> Result<Json<loka_shared::away::AwaySummary>, StatusCode> {
    let since = q.since.max(Utc::now() - chrono::Duration::days(7));
    Ok(Json(state.world.away_summary(user.0, viewer.org(), since).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct Seen {
    agent_id: Option<Uuid>,
}

pub async fn notifications_seen(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Json(body): Json<Seen>,
) -> Result<StatusCode, StatusCode> {
    if let Some(agent_id) = body.agent_id {
        state.world.mark_agent_thread_seen(user.0, agent_id).await.map_err(internal)?;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct BellClearBody {
    #[serde(default)]
    ids: Vec<i64>,
    #[serde(default)]
    all: bool,
}

pub async fn notifications_clear(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<BellClearBody>,
) -> Result<StatusCode, StatusCode> {
    let which = if body.all {
        loka_shared::world::BellClear::All
    } else if body.ids.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    } else {
        loka_shared::world::BellClear::Items(body.ids)
    };
    state.world.clear_notifications(user.0, viewer.org, which).await.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}
