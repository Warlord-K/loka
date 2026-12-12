#[allow(unused_imports)]
use super::*;

pub async fn list_quests(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Extension(viewer): Extension<Viewer>,
) -> Result<Json<Vec<loka_shared::world::TaskBrief>>, StatusCode> {
    let (hidden, tasks) = tokio::try_join!(state.world.hidden_agents(&viewer), state.world.quests(user.0, viewer.org(), 300)).map_err(internal)?;
    let mut tasks: Vec<_> = tasks
        .into_iter()
        .filter(|t| t.assigned_agent_id.map_or(role >= Role::Write, |a| !hidden.contains(&a)))
        .collect();
    let ids: Vec<Uuid> = tasks.iter().map(|t| t.id).collect();
    let milestone_store = MilestoneStore::new(state.world.pool().clone());
    let (milestones, mut decisions, mut waits, mut persistent_summaries) = tokio::try_join!(
        milestone_store.for_tasks(&ids),
        state.world.decision_summaries_for(&ids, &viewer),
        state.world.active_quest_waits_for_tasks(&ids),
        state.world.persistent_summaries_for_tasks(&ids)
    )
    .map_err(internal)?;
    let mut by_task: std::collections::HashMap<Uuid, Vec<_>> = std::collections::HashMap::new();
    for milestone in milestones {
        by_task.entry(milestone.task_id).or_default().push(milestone);
    }
    for task in &mut tasks {
        task.milestones = by_task.remove(&task.id).unwrap_or_default();
        task.decisions = decisions.remove(&task.id);
        task.active_wait = waits.remove(&task.id);
        task.persistent_summary = persistent_summaries.remove(&task.id);
    }
    Ok(Json(tasks))
}

pub(super) async fn milestone_task(state: &AppState, role: Role, user: Uuid, task_id: Uuid) -> Result<(), StatusCode> {
    let viewer = crate::access::viewer_for(state, user).await?;
    if viewer.role != role {
        return Err(StatusCode::FORBIDDEN);
    }
    quest_task(state, &viewer, task_id).await.map(|_| ())
}

pub(crate) async fn quest_task(state: &AppState, viewer: &Viewer, task_id: Uuid) -> Result<loka_shared::models::AgentTask, StatusCode> {
    let task = state.db.get_task(task_id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    if !viewer.in_org(task.org_id) {
        return Err(StatusCode::NOT_FOUND);
    }
    if viewer.role == Role::Admin || task.user_id == viewer.user || task.assignee_user_id == Some(viewer.user) {
        return Ok(task);
    }
    let agent = match task.assigned_agent_id {
        Some(id) => state.world.get_agent(id).await.map_err(internal)?,
        None => None,
    };
    match agent {
        Some(agent) if loka_shared::access::can_use(viewer, &agent) => Ok(task),
        _ => Err(StatusCode::FORBIDDEN),
    }
}

#[derive(Deserialize)]
pub struct RoomQuery {
    pub(super) after: Option<i64>,
    pub(super) since: Option<DateTime<Utc>>,
    pub(super) focus: Option<Uuid>,
}

#[derive(Deserialize, Default)]
pub struct ResumeBody {
    #[serde(default)]
    text: Option<String>,
}

pub async fn quest_resume(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(task_id): Path<Uuid>,
    body: Option<Json<ResumeBody>>,
) -> axum::response::Response {
    let task = match quest_task(&state, &viewer, task_id).await {
        Ok(task) => task,
        Err(status) => return status.into_response(),
    };
    let agent = match task.assigned_agent_id {
        Some(id) => match state.world.get_agent(id).await {
            Ok(agent) => agent,
            Err(error) => return internal(error).into_response(),
        },
        None => None,
    };
    if !agent.as_ref().is_some_and(|agent| access::can_manage(&viewer, agent)) && viewer.role != Role::Admin {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Only people who can manage this quest's agent can resume it." }))).into_response();
    }
    let name = match state.world.user_display_name(user.0).await {
        Ok(name) => name.unwrap_or_else(|| "someone".into()),
        Err(error) => return internal(error).into_response(),
    };
    let note = body.and_then(|Json(body)| body.text);
    match state.world.request_resume(task.id, user.0, &name, note.as_deref()).await {
        Ok(outcome) => (StatusCode::ACCEPTED, Json(outcome)).into_response(),
        Err(loka_shared::quests::ResumeRefusal::Refused(reason)) => {
            warn!(task = %task.id, reason = %reason, "resume refused");
            (StatusCode::CONFLICT, Json(json!({ "error": reason }))).into_response()
        }
        Err(loka_shared::quests::ResumeRefusal::Internal(error)) => internal(error).into_response(),
    }
}

pub async fn quest_cancel_wait(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(task_id): Path<Uuid>,
) -> axum::response::Response {
    let task = match quest_task(&state, &viewer, task_id).await {
        Ok(task) => task,
        Err(status) => return status.into_response(),
    };
    let agent = match task.assigned_agent_id {
        Some(id) => match state.world.get_agent(id).await {
            Ok(agent) => agent,
            Err(error) => return internal(error).into_response(),
        },
        None => None,
    };
    if !agent.as_ref().is_some_and(|agent| access::can_manage(&viewer, agent)) && viewer.role != Role::Admin {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Only people who can manage this quest's agent can cancel its wait." }))).into_response();
    }
    let name = match state.world.user_display_name(user.0).await {
        Ok(name) => name.unwrap_or_else(|| "someone".into()),
        Err(error) => return internal(error).into_response(),
    };
    match state.world.cancel_quest_wait_by_task(task.id, &name).await {
        Ok(cancelled) => (StatusCode::OK, Json(json!({ "cancelled": cancelled }))).into_response(),
        Err(error) => internal(error).into_response(),
    }
}

#[derive(Deserialize)]
pub struct SwitchModelBody {
    cli: String,
    model: String,
    #[serde(default)]
    note: Option<String>,
}

pub async fn quest_reasoning(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(task_id): Path<Uuid>,
) -> axum::response::Response {
    let task = match quest_task(&state, &viewer, task_id).await {
        Ok(task) => task,
        Err(status) => return status.into_response(),
    };
    match state.world.reasoning_ledger(task.id).await {
        Ok(Some(ledger)) => (StatusCode::OK, Json(ledger)).into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(error) => internal(error).into_response(),
    }
}

pub async fn update_quest_reasoning(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(task_id): Path<Uuid>,
    Json(body): Json<loka_shared::persistent_reasoning::ReasoningPatch>,
) -> axum::response::Response {
    let task = match quest_task(&state, &viewer, task_id).await {
        Ok(task) => task,
        Err(status) => return status.into_response(),
    };
    let agent = match task.assigned_agent_id {
        Some(id) => match state.world.get_agent(id).await {
            Ok(agent) => agent,
            Err(error) => return internal(error).into_response(),
        },
        None => None,
    };
    if !agent.as_ref().is_some_and(|agent| access::can_manage(&viewer, agent))
        && viewer.role != Role::Admin
        && task.user_id != viewer.user
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Only people who can manage this quest can edit its reasoning state." })),
        )
            .into_response();
    }
    let actor = match state.world.user_display_name(user.0).await {
        Ok(name) => name.unwrap_or_else(|| "someone".into()),
        Err(error) => return internal(error).into_response(),
    };
    match state.world.patch_reasoning_state(task.id, body, &actor).await {
        Ok(ledger) => {
            (StatusCode::OK, Json(ledger)).into_response()
        }
        Err(error) => {
            let msg = error.to_string();
            if msg.contains("must be") || msg.contains("cannot") || msg.contains("exceed") || msg.contains("no such") {
                (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
            } else {
                internal(error).into_response()
            }
        }
    }
}

pub async fn switch_quest_model(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(task_id): Path<Uuid>,
    Json(body): Json<SwitchModelBody>,
) -> axum::response::Response {
    let task = match quest_task(&state, &viewer, task_id).await {
        Ok(task) => task,
        Err(status) => return status.into_response(),
    };
    let agent = match task.assigned_agent_id {
        Some(id) => match state.world.get_agent(id).await {
            Ok(agent) => agent,
            Err(error) => return internal(error).into_response(),
        },
        None => None,
    };
    if !agent.as_ref().is_some_and(|agent| access::can_manage(&viewer, agent)) && viewer.role != Role::Admin {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Only people who can manage this quest's agent can switch its model." })),
        )
            .into_response();
    }
    let actor = match state.world.user_display_name(user.0).await {
        Ok(name) => name.unwrap_or_else(|| "someone".into()),
        Err(error) => return internal(error).into_response(),
    };
    match state
        .world
        .switch_quest_executor(task.id, &body.cli, &body.model, body.note.as_deref(), &actor)
        .await
    {
        Ok(switched) => {
            (StatusCode::ACCEPTED, Json(switched)).into_response()
        }
        Err(error) => {
            let msg = error.to_string();
            if msg.contains("unsupported") || msg.contains("required") || msg.contains("cannot") || msg.contains("no such") || msg.contains("already") || msg.contains("not valid") {
                (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
            } else {
                internal(error).into_response()
            }
        }
    }
}

pub async fn quest_room(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(task_id): Path<Uuid>,
    Query(q): Query<RoomQuery>,
) -> Result<Json<Value>, StatusCode> {
    let (task, requested_member_only) = crate::routes::rooms::room_access(&state, &viewer, task_id).await?;
    let canonical = state.world.room_of(task_id).await.map_err(internal)?;
    let (room_task, member_only) = if canonical == task_id {
        (task.clone(), requested_member_only)
    } else {
        let (room_task, canonical_member_only) = crate::routes::rooms::room_access(&state, &viewer, canonical).await?;
        (room_task, requested_member_only || canonical_member_only)
    };
    let agents = state.world.list_agents_in(viewer.org).await.map_err(internal)?;
    let usable: Vec<Uuid> = agents.iter().filter(|a| access::can_use(&viewer, a)).map(|a| a.id).collect();
    let since = room_task.created_at.unwrap_or_else(Utc::now) - chrono::Duration::minutes(5);
    let focus = match q.focus {
        Some(focus) if state.world.sees_message_as(focus, &viewer).await.map_err(internal)? => Some(focus),
        _ => None,
    };
    let mut room = state.world.quest_room_for(canonical, since, &usable, &viewer, q.after, q.since, focus).await.map_err(internal)?;
    let mut message_scope = room.messages.clone();
    message_scope.extend(room.needs_you_messages.iter().cloned());
    let open_messages = state.world.open_room_messages(&message_scope, &viewer).await.map_err(internal)?;
    room.messages.retain(|message| open_messages.contains(&message.id));
    room.needs_you_messages.retain(|message| open_messages.contains(&message.id));
    let mut room_parts = state.world.quest_parts(canonical).await.map_err(internal)?;
    if viewer.role != Role::Admin && room_task.user_id != viewer.user {
        room_parts.retain(|part| part.assigned_agent_id.is_some_and(|agent| usable.contains(&agent)));
    }
    let visible_parts: std::collections::HashSet<Uuid> = room_parts.iter().map(|part| part.id).collect();
    if member_only {
        room.sessions.clear();
        room.runs.clear();
        room.events.clear();
    }
    let owned = state.world.owned_agent_ids(user.0).await.map_err(internal)?;
    room.events.retain(|e| {
        let scoped = loka_shared::rooms::scoped_event(e);
        let part = loka_shared::rooms::event_part(e, canonical);
        !loka_shared::slack::hidden_from(e, user.0)
            && !loka_shared::loka::hidden_from(e, user.0)
            && !loka_shared::shell::hidden_from(e, &owned)
            && part.is_none_or(|part| visible_parts.contains(&part))
            && (scoped || !loka_shared::event_scope::private_from_admin(e, user.0, &owned, viewer.role == Role::Admin))
    });
    let milestones = MilestoneStore::new(state.world.pool().clone()).for_task(task.id).await.map_err(internal)?;
    let options = state.world.quest_options(task.id).await.map_err(internal)?;
    let parent = state.world.quest_parent(task.id).await.map_err(internal)?;
    let plan_waiting = state.world.plan_waiting(task.id).await.map_err(internal)?;
    let active_wait = state.world.active_quest_wait_for_task(task.id).await.map_err(internal)?;
    let persistent_summary = state.world.persistent_summary_for_task(task.id).await.map_err(internal)?;
    let mut parts = if task.id == canonical { room_parts } else { state.world.quest_parts(task.id).await.map_err(internal)? };
    if task.id != canonical && viewer.role != Role::Admin && task.user_id != viewer.user {
        parts.retain(|part| part.assigned_agent_id.is_some_and(|agent| usable.contains(&agent)));
    }
    let manages = |agent_id: Uuid| viewer.role == Role::Admin || agents.iter().any(|agent| agent.id == agent_id && access::can_manage(&viewer, agent));
    let resume = match task.assigned_agent_id {
        Some(agent_id) if parts.is_empty() && manages(agent_id) => state.world.resume_preview(agent_id, task.id).await.ok().map(|plan| plan.view()),
        _ => None,
    };
    let clarification = match task.assigned_agent_id {
        Some(agent_id) => match state.world.quest_clarification(task_id, agent_id, user.0).await.map_err(internal)? {
            Some(clarification) => Some(clarification),
            None => state
                .world
                .contextual_quest_clarification(task_id, agent_id, user.0)
                .await
                .map_err(internal)?,
        },
        None => None,
    };
    Ok(Json(json!({
        "task": {
            "resume": resume,
            "parts": parts,
            "parent": parent,
            "plan_first": options.plan_first,
            "plan_waiting": plan_waiting,
            "active_wait": active_wait,
            "persistent_summary": persistent_summary,
            "persistent_mode": options.persistent_mode,
            "persistent_deadline_at": options.persistent_deadline_at,
            "persistent_paused_remaining_secs": options.persistent_paused_remaining_secs,
            "verify_command": options.verify_command,
            "persistent_config": options.persistent_config,
            "attempts": options.attempts,
            "attempt_variants": options.attempt_variants,
            "ci_feedback": options.ci_feedback,
            "pace": options.pace,
            "asking": options.asking,
            "crew_size": options.crew_size,
            "crew_variants": options.crew_variants,
            "id": task.id,
            "title": task.title,
            "description": task.description,
            "status": task.status,
            "repo": task.repo,
            "branch": task.branch,
            "pr_url": task.pr_url,
            "past_prs": task.past_prs.unwrap_or_else(|| json!([])),
            "assigned_agent_id": task.assigned_agent_id,
            "assignee_user_id": task.assignee_user_id,
            "handoff_note": task.handoff_note,
            "user_id": task.user_id,
            "result_content": task.result_content,
            "error_message": task.error_message,
            "created_at": task.created_at,
            "updated_at": task.updated_at,
            "milestones": milestones,
        },
        "clarification": clarification,
        "room": room,
    })))
}

pub async fn list_milestones(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(task_id): Path<Uuid>,
) -> Result<Json<Vec<Milestone>>, StatusCode> {
    milestone_task(&state, role, user.0, task_id).await?;
    Ok(Json(MilestoneStore::new(state.world.pool().clone()).for_task(task_id).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct AddMilestones {
    items: Vec<NewMilestone>,
}

pub async fn add_milestones(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(task_id): Path<Uuid>,
    Json(body): Json<AddMilestones>,
) -> Result<(StatusCode, Json<Vec<Milestone>>), StatusCode> {
    milestone_task(&state, role, user.0, task_id).await?;
    let store = MilestoneStore::new(state.world.pool().clone());
    let added = store.add(task_id, &body.items).await.map_err(|_| StatusCode::BAD_REQUEST)?;
    let task = state.db.get_task(task_id).await.map_err(internal)?;
    if let Some(task) = task.filter(|t| t.pr_url.is_some()) {
        if added.iter().any(|m| m.kind == "merge") {
            store.arm_merge(task.id).await.map_err(internal)?;
            store.check_now(task.id).await.map_err(internal)?;
        }
    }
    emit_milestones(&state, task_id, user.0).await?;
    Ok((StatusCode::CREATED, Json(added)))
}

#[derive(Deserialize)]
pub struct MilestonePatch {
    title: Option<String>,
    status: Option<String>,
}

pub async fn update_milestone(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(body): Json<MilestonePatch>,
) -> Result<Json<Milestone>, StatusCode> {
    let store = MilestoneStore::new(state.world.pool().clone());
    let current = store.get(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    milestone_task(&state, role, user.0, current.task_id).await?;
    let updated = store
        .update(id, body.title.as_deref(), body.status.as_deref())
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?
        .ok_or(StatusCode::NOT_FOUND)?;
    if body.status.as_deref() == Some("pending") && updated.kind == "merge" {
        if let Some(task) = state.db.get_task(updated.task_id).await.map_err(internal)? {
            if task.pr_url.is_some() {
                store.arm_merge(task.id).await.map_err(internal)?;
                store.check_now(task.id).await.map_err(internal)?;
            }
        }
    }
    emit_milestones(&state, updated.task_id, user.0).await?;
    Ok(Json(store.get(id).await.map_err(internal)?.unwrap_or(updated)))
}

pub async fn delete_milestone(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, StatusCode> {
    let store = MilestoneStore::new(state.world.pool().clone());
    let current = store.get(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    milestone_task(&state, role, user.0, current.task_id).await?;
    store.delete(id).await.map_err(internal)?;
    emit_milestones(&state, current.task_id, user.0).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn check_milestones(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(task_id): Path<Uuid>,
) -> Result<Json<Value>, StatusCode> {
    milestone_task(&state, role, user.0, task_id).await?;
    let queued = MilestoneStore::new(state.world.pool().clone()).retry_check_now(task_id).await.map_err(internal)?;
    Ok(Json(json!({ "queued": queued })))
}

pub(super) async fn emit_milestones(state: &AppState, task_id: Uuid, user: Uuid) -> Result<(), StatusCode> {
    let agent_id = state.db.get_task(task_id).await.map_err(internal)?.and_then(|t| t.assigned_agent_id);
    let mut event = NewEvent::new("milestones.updated").task(Some(task_id)).actor(Some(user)).payload(json!({ "task_id": task_id }));
    if let Some(agent_id) = agent_id {
        event = event.agent(agent_id);
    }
    state.world.emit(event, None).await.map_err(internal)?;
    Ok(())
}

pub async fn list_items(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
) -> Result<Json<Vec<loka_shared::items::WorldItem>>, StatusCode> {
    Ok(Json(state.world.items_for(Some(user.0), viewer.org, viewer.role == Role::Admin).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct NewListBody {
    title: String,
    #[serde(default)]
    items: Vec<String>,
}

pub async fn create_list(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<NewListBody>,
) -> Result<(StatusCode, Json<loka_shared::items::WorldItem>), StatusCode> {
    if body.title.trim().is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let item = state
        .world
        .create_list(loka_shared::items::NewList {
            owner: user.0,
            creator: None,
            org: viewer.org(),
            title: &body.title,
            items: body.items,
            note: None,
            region: None,
        })
        .await
        .map_err(internal)?;
    Ok((StatusCode::CREATED, Json(item)))
}

pub async fn get_item(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
) -> Result<Json<loka_shared::items::WorldItem>, StatusCode> {
    state
        .world
        .item_for_viewer(id, user.0, viewer.org(), viewer.role == Role::Admin)
        .await
        .map_err(internal)?
        .map(Json)
        .ok_or(StatusCode::NOT_FOUND)
}

#[derive(Deserialize)]
pub struct ItemPatch {
    name: Option<String>,
    data: Option<Value>,
    status: Option<String>,
    #[serde(default)]
    group: bool,
}

pub async fn update_item(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Extension(role): Extension<Role>,
    Path(id): Path<Uuid>,
    Json(body): Json<ItemPatch>,
) -> Result<Json<loka_shared::items::WorldItem>, StatusCode> {
    let item = state.world.get_item(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    let viewer = crate::access::viewer_for(&state, user.0).await?;
    if !viewer.in_org(item.org_id) {
        return Err(StatusCode::NOT_FOUND);
    }
    let mine = item.owner_user_id == Some(user.0);
    if !(mine || role == Role::Admin) {
        return Err(StatusCode::FORBIDDEN);
    }
    if body.status.as_deref().is_some_and(|s| !matches!(s, "active" | "done" | "archived")) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if body.group && body.status.as_deref() == Some("archived") && item.kind == "timer" && item.status == "done" {
        state.world.archive_finished_like(&item).await.map_err(internal)?;
    }
    state
        .world
        .update_item(id, body.name.as_deref(), body.data.as_ref(), body.status.as_deref())
        .await
        .map_err(internal)?
        .map(Json)
        .ok_or(StatusCode::NOT_FOUND)
}
