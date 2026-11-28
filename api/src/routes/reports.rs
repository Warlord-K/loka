use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Extension, Json,
};
use loka_shared::access::Role;
use loka_shared::canvas::{self, Canvas, Mark, NewMark};
use loka_shared::reports::{self, MemberChange, MemberRole, NewReport, Report, ReportActor, ReportBrief, ReportFilter, ReportMember, ReportPatch, Revision, RevisionBrief, StaleReport};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tracing::error;
use uuid::Uuid;

use crate::auth::UserId;
use crate::AppState;

fn internal(e: anyhow::Error) -> StatusCode {
    error!(error = %e, "report route failed");
    StatusCode::INTERNAL_SERVER_ERROR
}

fn invalid(e: anyhow::Error) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, e.to_string())
}

fn status(code: StatusCode) -> (StatusCode, String) {
    (code, String::new())
}

async fn org_of(state: &AppState, user: Uuid) -> Result<Uuid, StatusCode> {
    crate::access::viewer_for(state, user).await?.org.ok_or(StatusCode::FORBIDDEN)
}

async fn readable_as(state: &AppState, user: Uuid, role: Role, id: Uuid) -> Result<(Report, Option<MemberRole>), StatusCode> {
    let org = org_of(state, user).await?;
    let report = state.world.get_report(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    let member = if report.owner_user_id == user { None } else { state.world.report_member_role(id, user).await.map_err(internal)? };
    if !reports::can_read(&report, user, role, org, member) {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok((report, member))
}

pub(crate) async fn readable_page(state: &AppState, user: Uuid, role: Role, id: Uuid) -> Result<Report, StatusCode> {
    readable(state, user, role, id).await
}

pub(crate) async fn manageable_page(state: &AppState, user: Uuid, role: Role, id: Uuid) -> Result<Report, StatusCode> {
    manageable(state, user, role, id).await
}

async fn readable(state: &AppState, user: Uuid, role: Role, id: Uuid) -> Result<Report, StatusCode> {
    readable_as(state, user, role, id).await.map(|(report, _)| report)
}

async fn editable(state: &AppState, user: Uuid, role: Role, id: Uuid) -> Result<Report, StatusCode> {
    let (report, member) = readable_as(state, user, role, id).await?;
    if role < Role::Write || !reports::can_edit(&report, user, role, report.org_id.unwrap_or_default(), member) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(report)
}

async fn manageable(state: &AppState, user: Uuid, role: Role, id: Uuid) -> Result<Report, StatusCode> {
    let report = readable(state, user, role, id).await?;
    if role < Role::Write || !reports::can_manage(&report, user, role, report.org_id.unwrap_or_default()) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(report)
}

pub async fn list(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Query(filter): Query<ReportFilter>,
) -> Result<Json<Vec<ReportBrief>>, (StatusCode, String)> {
    let org = org_of(&state, user.0).await.map_err(status)?;
    state.world.list_reports(user.0, org, &filter).await.map(Json).map_err(invalid)
}

#[derive(Deserialize)]
pub struct FindQuery {
    key: String,
}

pub async fn find(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Query(q): Query<FindQuery>,
) -> Result<Json<ReportBrief>, StatusCode> {
    let org = org_of(&state, user.0).await?;
    state.world.find_report_brief(user.0, org, &q.key).await.map_err(internal)?.map(Json).ok_or(StatusCode::NOT_FOUND)
}

#[derive(Deserialize)]
pub struct CreateReport {
    title: String,
    #[serde(default)]
    body: String,
    folder: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    visibility: Option<String>,
    #[serde(default)]
    pinned: bool,
    canvas: Option<serde_json::Value>,
    request_id: Option<Uuid>,
}

pub async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Json(body): Json<CreateReport>,
) -> Result<Json<Report>, (StatusCode, String)> {
    let new = NewReport {
        owner_user_id: user.0,
        by: ReportActor::User(user.0),
        title: body.title,
        body: body.body,
        folder: body.folder,
        tags: body.tags,
        visibility: body.visibility,
        pinned: body.pinned,
        task_id: None,
    };
    match (body.canvas, body.request_id) {
        (Some(value), Some(request_id)) => {
            let canvas = Canvas::from_raw(&value, "person").map_err(invalid)?;
            state.world.create_canvas_idempotent(new, canvas, request_id).await.map(Json).map_err(invalid)
        }
        (Some(value), None) => {
            let canvas = Canvas::from_raw(&value, "person").map_err(invalid)?;
            state.world.create_canvas(new, canvas).await.map(Json).map_err(invalid)
        }
        (None, None) => state.world.create_report(new).await.map(Json).map_err(invalid),
        (None, Some(_)) => Err(invalid(anyhow::anyhow!("request_id is only for workspaces"))),
    }
}

#[derive(Serialize)]
pub struct ReportOwner {
    id: Uuid,
    name: Option<String>,
    image: Option<String>,
}

#[derive(Serialize)]
pub struct ReportDetail {
    report: Report,
    backlinks: Vec<ReportBrief>,
    outlinks: Vec<ReportBrief>,
    can_edit: bool,
    marks: Vec<Mark>,
    lesson: Option<Uuid>,
    access: &'static str,
    member_role: Option<MemberRole>,
    can_manage: bool,
    owner: Option<ReportOwner>,
    share_url: Option<String>,
}

pub async fn get(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<Json<ReportDetail>, StatusCode> {
    let (mut report, member_role) = readable_as(&state, user.0, role, id).await?;
    let org = report.org_id.unwrap_or_default();
    let (backlinks, outlinks, marks, lesson, owner) = tokio::try_join!(
        state.world.report_backlinks(user.0, org, id),
        state.world.report_outlinks(user.0, org, &report),
        async {
            if report.kind == "canvas" {
                state.world.canvas_marks(id).await
            } else {
                Ok(Vec::new())
            }
        },
        state.world.live_lesson(&report),
        state.world.user_card(report.owner_user_id),
    )
    .map_err(internal)?;
    report.links.retain(|link| outlinks.iter().any(|o| o.id == *link));
    let can_edit = role >= Role::Write && reports::can_edit(&report, user.0, role, org, member_role);
    let can_manage = role >= Role::Write && reports::can_manage(&report, user.0, role, org);
    let access = reports::access_of(&report, user.0, role, member_role);
    let owner = owner.map(|(id, name, image)| ReportOwner { id, name, image });
    let share_url = if can_manage { report.share_token.as_deref().map(reports::share_url) } else { None };
    Ok(Json(ReportDetail { report, backlinks, outlinks, can_edit, marks, lesson, access, member_role, can_manage, owner, share_url }))
}

#[allow(clippy::result_large_err)]
pub async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(patch): Json<ReportPatch>,
) -> Result<Json<Report>, Response> {
    let report = manageable(&state, user.0, role, id).await.map_err(|code| code.into_response())?;
    if let Some(Some(channel)) = patch.channel_id {
        if !state.world.channel_readable_by(channel, report.owner_user_id, report.org_id).await.map_err(|e| internal(e).into_response())? {
            return Err((StatusCode::BAD_REQUEST, reports::CHANNEL_UNREADABLE).into_response());
        }
    }
    match state.world.update_report(id, ReportActor::User(user.0), &patch).await {
        Ok(Some(report)) => Ok(Json(report)),
        Ok(None) => Err(StatusCode::NOT_FOUND.into_response()),
        Err(e) => Err(match e.downcast::<StaleReport>() {
            Ok(StaleReport(current)) => (StatusCode::CONFLICT, Json(serde_json::json!({ "error": reports::STALE_REPORT, "report": current }))).into_response(),
            Err(e) => invalid(e).into_response(),
        }),
    }
}

pub async fn delete(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, StatusCode> {
    manageable(&state, user.0, role, id).await?;
    let members = state.world.report_member_ids(id).await.map_err(internal)?;
    state.world.delete_report(id, ReportActor::User(user.0)).await.map_err(internal)?;
    let mut roster = roster();
    for member in members {
        roster.drop_user(id, member);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn revisions(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<RevisionBrief>>, StatusCode> {
    readable(&state, user.0, role, id).await?;
    state.world.report_revisions(id).await.map(Json).map_err(internal)
}

pub async fn revision(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path((id, revision)): Path<(Uuid, i32)>,
) -> Result<Json<Revision>, StatusCode> {
    readable(&state, user.0, role, id).await?;
    state.world.report_revision(id, revision).await.map_err(internal)?.map(Json).ok_or(StatusCode::NOT_FOUND)
}

pub async fn restore(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path((id, revision)): Path<(Uuid, i32)>,
) -> Result<Json<Report>, (StatusCode, String)> {
    manageable(&state, user.0, role, id).await.map_err(status)?;
    state
        .world
        .restore_report_revision(id, revision, ReportActor::User(user.0))
        .await
        .map_err(invalid)?
        .map(Json)
        .ok_or((StatusCode::NOT_FOUND, String::new()))
}

#[derive(Deserialize)]
pub struct CanvasChange {
    ops: serde_json::Value,
}

pub async fn change_canvas(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(body): Json<CanvasChange>,
) -> Result<Json<Report>, (StatusCode, String)> {
    editable(&state, user.0, role, id).await.map_err(status)?;
    let ops = canvas::parse_ops(&body.ops).map_err(invalid)?;
    let (mut report, _) = state.world.change_canvas(id, ReportActor::User(user.0), ops).await.map_err(invalid)?.ok_or((StatusCode::NOT_FOUND, String::new()))?;
    if report.owner_user_id != user.0 {
        let outlinks = state.world.report_outlinks(user.0, report.org_id.unwrap_or_default(), &report).await.map_err(|e| status(internal(e)))?;
        report.links.retain(|link| outlinks.iter().any(|o| o.id == *link));
    }
    Ok(Json(report))
}

const PRESENCE_GAP: std::time::Duration = std::time::Duration::from_millis(100);

fn presence_allowed(seen: &mut std::collections::HashMap<(Uuid, Uuid), std::time::Instant>, key: (Uuid, Uuid), now: std::time::Instant, leaving: bool) -> bool {
    if seen.len() > 10_000 {
        seen.retain(|_, at| now.duration_since(*at) < std::time::Duration::from_secs(60));
    }
    if !leaving && seen.get(&key).is_some_and(|at| now.duration_since(*at) < PRESENCE_GAP) {
        return false;
    }
    seen.insert(key, now);
    true
}

pub async fn presence(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(body): Json<canvas::Presence>,
) -> Result<StatusCode, (StatusCode, String)> {
    static SEEN: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<(Uuid, Uuid), std::time::Instant>>> = std::sync::OnceLock::new();
    let body = body.checked().map_err(invalid)?;
    let org = org_of(&state, user.0).await.map_err(status)?;
    let target = state.world.canvas_presence_target(id, user.0).await.map_err(|e| status(internal(e)))?.ok_or((StatusCode::NOT_FOUND, String::new()))?;
    if !target.can_read(user.0, role, org) {
        return Err((StatusCode::NOT_FOUND, String::new()));
    }
    if target.kind != "canvas" {
        return Err((StatusCode::BAD_REQUEST, "only workspaces show who is looking".into()));
    }
    if let Some(tab) = body.tab.clone() {
        let mut roster = roster();
        if body.leaving {
            roster.leave(id, user.0, &tab);
        } else {
            roster.seen(id, user.0, tab, Utc::now());
        }
    }
    let allowed = presence_allowed(&mut SEEN.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner()), (user.0, id), std::time::Instant::now(), body.leaving);
    if allowed {
        state.world.canvas_presence(&target, user.0, body).await.map_err(|e| status(internal(e)))?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub const HERE_SECS: i64 = 45;

const TABS_PER_PERSON: usize = 8;

type Tabs = std::collections::HashMap<(Uuid, String), DateTime<Utc>>;

#[derive(Default)]
pub struct Roster {
    boards: std::collections::HashMap<Uuid, Tabs>,
}

impl Roster {
    pub fn seen(&mut self, board: Uuid, user: Uuid, tab: String, at: DateTime<Utc>) {
        if self.boards.len() > 5_000 {
            self.prune(at);
        }
        let cutoff = at - chrono::Duration::seconds(HERE_SECS);
        let tabs = self.boards.entry(board).or_default();
        tabs.retain(|_, seen| *seen >= cutoff);
        let key = (user, tab);
        if !tabs.contains_key(&key) {
            let mine: Vec<(&(Uuid, String), &DateTime<Utc>)> = tabs.iter().filter(|((who, _), _)| *who == user).collect();
            if mine.len() >= TABS_PER_PERSON {
                if let Some(oldest) = mine.into_iter().min_by_key(|(_, seen)| **seen).map(|(k, _)| k.clone()) {
                    tabs.remove(&oldest);
                }
            }
        }
        tabs.insert(key, at);
    }

    pub fn leave(&mut self, board: Uuid, user: Uuid, tab: &str) {
        if let Some(tabs) = self.boards.get_mut(&board) {
            tabs.remove(&(user, tab.to_string()));
            if tabs.is_empty() {
                self.boards.remove(&board);
            }
        }
    }

    pub fn drop_user(&mut self, board: Uuid, user: Uuid) {
        if let Some(tabs) = self.boards.get_mut(&board) {
            tabs.retain(|(who, _), _| *who != user);
            if tabs.is_empty() {
                self.boards.remove(&board);
            }
        }
    }

    fn prune(&mut self, now: DateTime<Utc>) {
        let cutoff = now - chrono::Duration::seconds(HERE_SECS);
        self.boards.retain(|_, tabs| {
            tabs.retain(|_, at| *at >= cutoff);
            !tabs.is_empty()
        });
    }

    pub fn here(&mut self, board: Uuid, now: DateTime<Utc>) -> Vec<(Uuid, Vec<String>, DateTime<Utc>)> {
        let cutoff = now - chrono::Duration::seconds(HERE_SECS);
        let Some(tabs) = self.boards.get_mut(&board) else { return Vec::new() };
        tabs.retain(|_, at| *at >= cutoff);
        let mut people: Vec<(Uuid, Vec<String>, DateTime<Utc>)> = Vec::new();
        for ((user, tab), at) in tabs.iter() {
            match people.iter_mut().find(|(who, _, _)| who == user) {
                Some((_, tabs, last)) => {
                    tabs.push(tab.clone());
                    *last = (*last).max(*at);
                }
                None => people.push((*user, vec![tab.clone()], *at)),
            }
        }
        if tabs.is_empty() {
            self.boards.remove(&board);
        }
        for (_, tabs, _) in people.iter_mut() {
            tabs.sort();
        }
        people.sort_by(|a, b| b.2.cmp(&a.2).then(a.0.cmp(&b.0)));
        people
    }
}

fn roster() -> std::sync::MutexGuard<'static, Roster> {
    static ROSTER: std::sync::OnceLock<std::sync::Mutex<Roster>> = std::sync::OnceLock::new();
    ROSTER.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize)]
pub struct HereNow {
    user_id: Uuid,
    name: Option<String>,
    image: Option<String>,
    tabs: Vec<String>,
    last_seen: DateTime<Utc>,
}

pub async fn here(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    readable(&state, user.0, role, id).await?;
    let seen = roster().here(id, Utc::now());
    let mut here = Vec::with_capacity(seen.len());
    for (user_id, tabs, last_seen) in seen {
        let (name, image) = state.world.user_card(user_id).await.map_err(internal)?.map(|(_, name, image)| (name, image)).unwrap_or_default();
        here.push(HereNow { user_id, name, image, tabs, last_seen });
    }
    Ok(Json(serde_json::json!({ "here": here })))
}

pub async fn members(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let report = readable(&state, user.0, role, id).await?;
    let members = state.world.report_members(id).await.map_err(internal)?;
    let can_manage = role >= Role::Write && reports::can_manage(&report, user.0, role, report.org_id.unwrap_or_default());
    Ok(Json(serde_json::json!({ "members": members, "can_manage": can_manage })))
}

pub async fn room(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let report = readable(&state, user.0, role, id).await?;
    let channel = state.world.workspace_room(&report, user.0).await.map_err(internal)?;
    Ok(Json(serde_json::json!({ "channel_id": channel })))
}

#[derive(Deserialize)]
pub struct MemberRoleBody {
    role: String,
}

pub async fn put_member(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path((id, member)): Path<(Uuid, Uuid)>,
    Json(body): Json<MemberRoleBody>,
) -> Result<Json<ReportMember>, (StatusCode, String)> {
    let report = manageable(&state, user.0, role, id).await.map_err(status)?;
    let member_role = MemberRole::parse(body.role.trim()).ok_or_else(|| (StatusCode::BAD_REQUEST, reports::MEMBER_ROLE.to_string()))?;
    match state.world.set_report_member(&report, member, member_role, user.0).await.map_err(|e| status(internal(e)))? {
        MemberChange::Saved(saved) => Ok(Json(saved)),
        MemberChange::Refused(why) => Err((StatusCode::BAD_REQUEST, why.to_string())),
    }
}

pub async fn delete_member(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path((id, member)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, StatusCode> {
    let report = readable(&state, user.0, role, id).await?;
    let manages = role >= Role::Write && reports::can_manage(&report, user.0, role, report.org_id.unwrap_or_default());
    if !manages && member != user.0 {
        return Err(StatusCode::FORBIDDEN);
    }
    if !state.world.remove_report_member(&report, member, user.0).await.map_err(internal)? {
        return Err(StatusCode::NOT_FOUND);
    }
    roster().drop_user(id, member);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn add_mark(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(mark): Json<NewMark>,
) -> Result<Json<Mark>, (StatusCode, String)> {
    let report = editable(&state, user.0, role, id).await.map_err(status)?;
    state.world.add_canvas_mark(&report, user.0, mark).await.map(Json).map_err(invalid)
}

#[derive(Deserialize)]
pub struct MarkChange {
    resolved: bool,
    reply: Option<String>,
}

pub async fn change_mark(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path((id, mark)): Path<(Uuid, Uuid)>,
    Json(body): Json<MarkChange>,
) -> Result<Json<Mark>, (StatusCode, String)> {
    let report = editable(&state, user.0, role, id).await.map_err(status)?;
    state
        .world
        .resolve_canvas_mark(&report, mark, ReportActor::User(user.0), body.reply, !body.resolved)
        .await
        .map_err(invalid)?
        .map(Json)
        .ok_or((StatusCode::NOT_FOUND, String::new()))
}

pub async fn delete_mark(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path((id, mark)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, (StatusCode, String)> {
    let report = editable(&state, user.0, role, id).await.map_err(status)?;
    match state.world.remove_canvas_mark(&report, mark, ReportActor::User(user.0)).await.map_err(invalid)? {
        true => Ok(StatusCode::NO_CONTENT),
        false => Err((StatusCode::NOT_FOUND, String::new())),
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn presence_is_throttled_per_viewer_and_canvas_but_leaving_always_goes_out() {
        let mut seen = std::collections::HashMap::new();
        let (me, other, board) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let t0 = std::time::Instant::now();
        assert!(super::presence_allowed(&mut seen, (me, board), t0, false));
        assert!(!super::presence_allowed(&mut seen, (me, board), t0 + std::time::Duration::from_millis(40), false));
        assert!(super::presence_allowed(&mut seen, (other, board), t0 + std::time::Duration::from_millis(40), false));
        assert!(super::presence_allowed(&mut seen, (me, board), t0 + std::time::Duration::from_millis(60), true));
        assert!(super::presence_allowed(&mut seen, (me, board), t0 + std::time::Duration::from_millis(200), false));
    }

    #[test]
    fn the_roster_keeps_tabs_for_45_seconds_and_drops_leavers() {
        let mut roster = super::Roster::default();
        let (board, ann, bo) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let t0 = chrono::Utc::now();
        roster.seen(board, ann, "a".into(), t0);
        roster.seen(board, ann, "b".into(), t0 + chrono::Duration::seconds(5));
        roster.seen(board, bo, "c".into(), t0 + chrono::Duration::seconds(1));
        let here = roster.here(board, t0 + chrono::Duration::seconds(10));
        assert_eq!(here.iter().map(|(user, tabs, _)| (*user, tabs.clone())).collect::<Vec<_>>(), vec![(ann, vec!["a".to_string(), "b".to_string()]), (bo, vec!["c".to_string()])]);
        assert_eq!(here[0].2, t0 + chrono::Duration::seconds(5));
        roster.leave(board, ann, "b");
        let after = roster.here(board, t0 + chrono::Duration::seconds(10));
        assert_eq!(after.iter().find(|(user, _, _)| *user == ann).map(|(_, tabs, _)| tabs.clone()), Some(vec!["a".to_string()]));
        assert_eq!(roster.here(board, t0 + chrono::Duration::seconds(47)).len(), 0, "everyone expired");
        roster.seen(board, bo, "c".into(), t0 + chrono::Duration::seconds(50));
        roster.drop_user(board, bo);
        assert!(roster.here(board, t0 + chrono::Duration::seconds(51)).is_empty());
        for n in 0..50 {
            roster.seen(board, ann, format!("t{n}"), t0 + chrono::Duration::seconds(60) + chrono::Duration::milliseconds(n));
        }
        let capped = roster.here(board, t0 + chrono::Duration::seconds(61));
        assert_eq!(capped[0].1.len(), super::TABS_PER_PERSON, "one person keeps at most a few tabs");
        assert!(capped[0].1.contains(&"t49".to_string()) && !capped[0].1.contains(&"t0".to_string()));
    }

    use super::*;
    use serde_json::json;

    async fn state(url: &str) -> anyhow::Result<AppState> {
        let db = loka_shared::db::Database::connect(url).await?;
        let pool = db.pool().clone();
        Ok(AppState {
            db,
            config: crate::config::ApiConfig { repos: vec![], backends: indexmap::IndexMap::new(), skills: vec![], mcp_servers: vec![] },
            world: loka_shared::world::WorldStore::new(pool.clone()),
            runners: loka_shared::runners::RunnerStore::new(pool),
            world_tx: tokio::sync::broadcast::channel(8).0,
            signal_tx: tokio::sync::broadcast::channel(8).0,
            runner_tx: crate::runner_wakes::RunnerWakes::default(),
            term: crate::terminal::TermHub::new(),
            runner_rpc: crate::runner_rpc::RpcHub::new("test".into(), None),
        })
    }

    async fn member(state: &AppState, email: String) -> anyhow::Result<Uuid> {
        let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Mark tester') RETURNING id").bind(email).fetch_one(state.db.pool()).await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (org_id, user_id) DO NOTHING")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(user)
            .execute(state.db.pool())
            .await?;
        sqlx::query("UPDATE users SET active_org_id = $2 WHERE id = $1").bind(user).bind(loka_shared::orgs::DEFAULT_ORG).execute(state.db.pool()).await?;
        Ok(user)
    }

    #[tokio::test]
    async fn owners_delete_marks_and_others_cannot() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner = member(&state, format!("{tag}@marks.test")).await?;
        let other = member(&state, format!("{tag}-x@marks.test")).await?;
        let canvas = Canvas::from_raw(&json!({ "items": [{ "id": "n", "kind": "note", "text": "Wall" }] }), "person")?;
        let new = NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: "Wall plan".into(),
            body: String::new(),
            folder: None,
            tags: vec![],
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let report = state.world.create_canvas(new, canvas).await?;
        let mark = state.world.add_canvas_mark(&report, owner, NewMark { item_id: Some("n".into()), body: "taller".into(), ..Default::default() }).await?;
        let delete = |user: Uuid| delete_mark(State(state.clone()), Extension(UserId(user)), Extension(Role::Write), Path((report.id, mark.id)));

        assert_eq!(delete(other).await.unwrap_err().0, StatusCode::NOT_FOUND);
        assert_eq!(state.world.canvas_marks(report.id).await?.len(), 1);
        assert_eq!(delete(owner).await.map_err(|e| anyhow::anyhow!("{e:?}"))?, StatusCode::NO_CONTENT);
        assert!(state.world.canvas_marks(report.id).await?.is_empty());
        assert_eq!(delete(owner).await.unwrap_err().0, StatusCode::NOT_FOUND);

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM world_reports WHERE owner_user_id = $1").bind(owner).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM org_members WHERE user_id = ANY($1)").bind(vec![owner, other]).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(vec![owner, other]).execute(state.db.pool()).await?;
        Ok(())
    }

    #[tokio::test]
    async fn members_routes_share_edit_and_remove() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner = member(&state, format!("{tag}@share.test")).await?;
        let editor = member(&state, format!("{tag}-e@share.test")).await?;
        let viewer = member(&state, format!("{tag}-v@share.test")).await?;
        let new = NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: "Shared plan".into(),
            body: String::new(),
            folder: None,
            tags: vec![],
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let report = state.world.create_canvas(new, Canvas::default()).await?;
        let id = report.id;
        let put = |by: Uuid, who: Uuid, role: &str| put_member(State(state.clone()), Extension(UserId(by)), Extension(Role::Write), Path((id, who)), Json(MemberRoleBody { role: role.into() }));
        let detail = |who: Uuid| get(State(state.clone()), Extension(UserId(who)), Extension(Role::Write), Path(id));

        assert_eq!(detail(editor).await.err(), Some(StatusCode::NOT_FOUND));
        assert_eq!(put(editor, viewer, "view").await.unwrap_err().0, StatusCode::NOT_FOUND);
        assert_eq!(put(owner, editor, "admin").await.unwrap_err().0, StatusCode::BAD_REQUEST);
        assert_eq!(put(owner, owner, "edit").await.unwrap_err().0, StatusCode::BAD_REQUEST);
        assert_eq!(put(owner, editor, "edit").await.map_err(|e| anyhow::anyhow!("{e:?}"))?.0.role, "edit");
        assert_eq!(put(owner, viewer, "view").await.map_err(|e| anyhow::anyhow!("{e:?}"))?.0.role, "view");
        assert_eq!(put(editor, viewer, "edit").await.unwrap_err().0, StatusCode::FORBIDDEN, "members never manage members");

        let Json(seen) = detail(editor).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        let seen = serde_json::to_value(&seen)?;
        assert_eq!((seen["access"].clone(), seen["member_role"].clone(), seen["can_edit"].clone(), seen["can_manage"].clone()), (json!("member"), json!("edit"), json!(true), json!(false)));
        assert_eq!(seen["owner"]["id"], json!(owner));
        assert!(seen["report"].as_object().is_some_and(|r| r.contains_key("channel_id")));
        let Json(viewed) = detail(viewer).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        assert_eq!(serde_json::to_value(&viewed)?["can_edit"], json!(false));
        let Json(listed) = members(State(state.clone()), Extension(UserId(viewer)), Extension(Role::Write), Path(id)).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        assert_eq!((listed["members"].as_array().map(Vec::len), listed["can_manage"].clone()), (Some(2), json!(false)));

        let ops = json!({ "op": "add", "items": [{ "id": "n", "kind": "note", "text": "Editor note" }] });
        let change = |who: Uuid| change_canvas(State(state.clone()), Extension(UserId(who)), Extension(Role::Write), Path(id), Json(CanvasChange { ops: ops.clone() }));
        assert!(change(editor).await.is_ok());
        assert_eq!(change(viewer).await.unwrap_err().0, StatusCode::FORBIDDEN);
        let rename = |who: Uuid| update(State(state.clone()), Extension(UserId(who)), Extension(Role::Write), Path(id), Json(ReportPatch { title: Some("Taken".into()), ..Default::default() }));
        assert_eq!(rename(editor).await.unwrap_err().status(), StatusCode::FORBIDDEN, "members change the board only through the canvas and marks");
        let attach = |channel: Uuid| update(State(state.clone()), Extension(UserId(owner)), Extension(Role::Write), Path(id), Json(ReportPatch { channel_id: Some(Some(channel)), ..Default::default() }));
        assert_eq!(attach(Uuid::new_v4()).await.unwrap_err().status(), StatusCode::BAD_REQUEST);
        let channel: Uuid = sqlx::query_scalar("INSERT INTO channels (name, kind, created_by, org_id) VALUES ($1, 'channel', $2, $3) RETURNING id")
            .bind(format!("share-{tag}"))
            .bind(owner)
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(attach(channel).await.map_err(|e| anyhow::anyhow!("{:?}", e.status()))?.0.channel_id, Some(channel));

        let here_now = |who: Uuid| here(State(state.clone()), Extension(UserId(who)), Extension(Role::Write), Path(id));
        let beat = |who: Uuid, body: serde_json::Value| presence(State(state.clone()), Extension(UserId(who)), Extension(Role::Write), Path(id), Json(serde_json::from_value(body).unwrap()));
        beat(editor, json!({ "here": true, "tab": "tab-1" })).await.map_err(|e| anyhow::anyhow!("{e:?}"))?;
        beat(viewer, json!({ "x": 1, "y": 2, "tab": "tab-2" })).await.map_err(|e| anyhow::anyhow!("{e:?}"))?;
        let Json(now) = here_now(owner).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        assert_eq!(now["here"].as_array().map(Vec::len), Some(2));
        assert!(now["here"][0]["last_seen"].as_str().is_some() && now["here"][0]["tabs"].is_array());
        beat(viewer, json!({ "leaving": true, "tab": "tab-2" })).await.map_err(|e| anyhow::anyhow!("{e:?}"))?;

        let remove = |by: Uuid, who: Uuid| delete_member(State(state.clone()), Extension(UserId(by)), Extension(Role::Write), Path((id, who)));
        assert_eq!(remove(viewer, editor).await.unwrap_err(), StatusCode::FORBIDDEN);
        assert_eq!(remove(viewer, viewer).await, Ok(StatusCode::NO_CONTENT), "anyone may leave");
        assert_eq!(remove(owner, editor).await, Ok(StatusCode::NO_CONTENT));
        assert_eq!(detail(editor).await.err(), Some(StatusCode::NOT_FOUND));
        assert_eq!(change(editor).await.unwrap_err().0, StatusCode::NOT_FOUND);
        assert_eq!(here_now(editor).await.unwrap_err(), StatusCode::NOT_FOUND);
        let Json(now) = here_now(owner).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        assert_eq!(now["here"].as_array().map(Vec::len), Some(0), "removal drops their tabs");

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM world_reports WHERE owner_user_id = $1").bind(owner).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM channels WHERE id = $1").bind(channel).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM org_members WHERE user_id = ANY($1)").bind(vec![owner, editor, viewer]).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(vec![owner, editor, viewer]).execute(state.db.pool()).await?;
        Ok(())
    }

    #[tokio::test]
    async fn stale_edits_get_a_conflict_with_the_current_version() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner = member(&state, format!("{tag}@stale.test")).await?;
        let new = NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: "Launch notes".into(),
            body: "First draft".into(),
            folder: None,
            tags: vec![],
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let report = state.world.create_report(new).await?;
        let edit = |body: &str, base: Option<chrono::DateTime<chrono::Utc>>| {
            let patch = ReportPatch { body: Some(body.into()), base_updated_at: base, ..Default::default() };
            update(State(state.clone()), Extension(UserId(owner)), Extension(Role::Write), Path(report.id), Json(patch))
        };

        let phone = edit("From the phone", Some(report.updated_at)).await.map_err(|e| anyhow::anyhow!("{:?}", e.status()))?.0;
        assert_eq!(phone.body, "From the phone");
        assert!(phone.updated_at > report.updated_at);

        let refused = edit("From the laptop", Some(report.updated_at)).await.unwrap_err();
        assert_eq!(refused.status(), StatusCode::CONFLICT);
        let body: serde_json::Value = serde_json::from_slice(&axum::body::to_bytes(refused.into_body(), 1 << 20).await?)?;
        assert_eq!(body["error"], reports::STALE_REPORT);
        assert_eq!(body["report"]["body"], "From the phone");
        assert_eq!(body["report"]["updated_at"], json!(phone.updated_at));
        assert_eq!(state.world.get_report(report.id).await?.unwrap().body, "From the phone");

        let rebased = edit("From the laptop", Some(phone.updated_at)).await.map_err(|e| anyhow::anyhow!("{:?}", e.status()))?.0;
        assert_eq!(rebased.body, "From the laptop");
        assert_eq!(rebased.revision, phone.revision, "one author's quick edits share a revision, so the guard uses updated_at");
        let unguarded = edit("Old client", None).await.map_err(|e| anyhow::anyhow!("{:?}", e.status()))?.0;
        assert_eq!(unguarded.body, "Old client");

        let base = unguarded.updated_at;
        let racer = |body: &'static str| {
            let store = state.world.clone();
            async move { store.update_report(report.id, ReportActor::User(owner), &ReportPatch { body: Some(body.into()), base_updated_at: Some(base), ..Default::default() }).await }
        };
        let (a, b) = tokio::join!(racer("Racer A"), racer("Racer B"));
        let wins = [&a, &b].iter().filter(|r| r.is_ok()).count();
        assert_eq!(wins, 1, "exactly one writer on the same base wins");
        let loser = [a, b].into_iter().find_map(Result::err).unwrap();
        let winner = state.world.get_report(report.id).await?.unwrap();
        assert_eq!(loser.downcast_ref::<StaleReport>().map(|s| s.0.body.clone()), Some(winner.body.clone()));

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM world_reports WHERE owner_user_id = $1").bind(owner).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM org_members WHERE user_id = $1").bind(owner).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(state.db.pool()).await?;
        Ok(())
    }

    #[tokio::test]
    async fn unguarded_writes_build_on_the_locked_row() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner = member(&state, format!("{tag}@unguarded.test")).await?;
        let new = NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: "Shared notes".into(),
            body: "Start".into(),
            folder: None,
            tags: vec![],
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let report = state.world.create_report(new).await?;
        let store = &state.world;

        let append = |line: &'static str| async move { store.update_report(report.id, ReportActor::User(owner), &ReportPatch { append: Some(line.into()), ..Default::default() }).await };
        let (a, b) = tokio::join!(append("Agent line A"), append("Agent line B"));
        a?;
        b?;
        let body = store.get_report(report.id).await?.unwrap().body;
        assert!(body.starts_with("Start\n\n"), "{body}");
        assert!(body.contains("Agent line A") && body.contains("Agent line B"), "two unguarded appends both land: {body}");

        store
            .update_report(report.id, ReportActor::User(owner), &ReportPatch { title: Some("Renamed on the web".into()), pinned: Some(true), visibility: Some("public".into()), ..Default::default() })
            .await?;
        let agent = store.update_report(report.id, ReportActor::User(owner), &ReportPatch { body: Some("Agent rewrite".into()), ..Default::default() }).await?.unwrap();
        assert_eq!(agent.body, "Agent rewrite");
        assert_eq!((agent.title.as_str(), agent.pinned, agent.visibility.as_str()), ("Renamed on the web", true, "public"), "fields the patch leaves out come from the current row");

        let guarded = |body: &'static str| async move {
            store.update_report(report.id, ReportActor::User(owner), &ReportPatch { body: Some(body.into()), base_updated_at: Some(agent.updated_at), ..Default::default() }).await
        };
        let (saved, appended) = tokio::join!(guarded("Web save"), append("Agent tail"));
        appended?;
        let last = store.get_report(report.id).await?.unwrap();
        match saved {
            Ok(_) => assert!(last.body.starts_with("Web save") && last.body.contains("Agent tail"), "{}", last.body),
            Err(e) => {
                assert!(e.downcast_ref::<StaleReport>().is_some(), "{e}");
                assert!(last.body.starts_with("Agent rewrite") && last.body.contains("Agent tail"), "{}", last.body);
            }
        }

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM world_reports WHERE owner_user_id = $1").bind(owner).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM org_members WHERE user_id = $1").bind(owner).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(state.db.pool()).await?;
        Ok(())
    }
}

#[derive(Serialize)]
pub struct Practiced {
    challenge_id: Uuid,
    report_id: Option<Uuid>,
    created: bool,
}

pub async fn practice_this(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<Json<Practiced>, (StatusCode, String)> {
    let report = readable(&state, user.0, role, id).await.map_err(status)?;
    if report.owner_user_id != user.0 {
        return Err((StatusCode::FORBIDDEN, loka_shared::academy::NOT_YOUR_REPORT.to_string()));
    }
    let org = org_of(&state, user.0).await.map_err(status)?;
    let (lesson, created) = state.world.practice_this(user.0, org, id).await.map_err(invalid)?;
    Ok(Json(Practiced {
        challenge_id: lesson.id,
        report_id: loka_shared::academy::uuid_in(&lesson.data, "report_id"),
        created,
    }))
}
