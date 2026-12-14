#[allow(unused_imports)]
use super::*;

#[derive(Deserialize)]
pub struct CreateSchedule {
    name: String,
    prompt: String,
    cron_expression: Option<String>,
    run_at: Option<DateTime<Utc>>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    timeout_secs: Option<u64>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    tool_name: Option<String>,
    #[serde(default)]
    tool_args: Option<Value>,
    #[serde(default)]
    mcp_server: Option<String>,
    #[serde(default)]
    condition: Option<Value>,
    #[serde(default)]
    notify_mode: Option<String>,
    #[serde(default)]
    notify_recovery: Option<bool>,
    #[serde(default)]
    cooldown_minutes: Option<i32>,
}

pub async fn create_schedule(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
    Json(body): Json<CreateSchedule>,
) -> Result<(StatusCode, Json<AgentSchedule>), StatusCode> {
    let agent = load(&state, id).await?;
    if body.name.trim().is_empty() || body.prompt.trim().is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    match (&body.cron_expression, &body.run_at) {
        (Some(expr), None) => {
            loka_shared::cron_util::validate(expr).map_err(|_| StatusCode::BAD_REQUEST)?;
        }
        (None, Some(_)) => {}
        _ => return Err(StatusCode::BAD_REQUEST),
    }
    let kind = match body.kind.as_deref() {
        None | Some("routine") => "routine",
        Some("heartbeat") if body.cron_expression.is_some() => "heartbeat",
        Some("script") => loka_shared::conditional_schedules::KIND_SCRIPT,
        Some("http") => loka_shared::conditional_schedules::KIND_HTTP,
        Some("tool") => loka_shared::conditional_schedules::KIND_TOOL,
        _ => return Err(StatusCode::BAD_REQUEST),
    };
    if matches!(
        kind,
        loka_shared::conditional_schedules::KIND_SCRIPT
            | loka_shared::conditional_schedules::KIND_HTTP
            | loka_shared::conditional_schedules::KIND_TOOL
    ) {
        let condition = loka_shared::conditional_schedules::parse_condition(body.condition.as_ref())
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        let notify_mode = match body.notify_mode.as_deref() {
            None => loka_shared::conditional_schedules::NotifyMode::OnTransition,
            Some(raw) => loka_shared::conditional_schedules::NotifyMode::parse(raw)
                .map_err(|_| StatusCode::BAD_REQUEST)?,
        };
        let notify_recovery = body.notify_recovery.unwrap_or(false);
        let cooldown_minutes = loka_shared::conditional_schedules::validate_cooldown(body.cooldown_minutes)
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        let mut script_spec = None;
        let mut check_config = None;
        match kind {
            loka_shared::conditional_schedules::KIND_SCRIPT => {
                let Some(command) = body.command.as_deref() else {
                    return Err(StatusCode::BAD_REQUEST);
                };
                let resolved_cwd = match body.cwd.as_deref() {
                    Some(raw) => loka_shared::script_schedules::resolve_script_cwd(Some(raw), None)
                        .map_err(|_| StatusCode::BAD_REQUEST)?,
                    None => None,
                };
                script_spec = Some(
                    loka_shared::script_schedules::ScriptSpec::validated(
                        command,
                        resolved_cwd.as_deref(),
                        body.timeout_secs,
                        Some(body.name.trim()),
                    )
                    .map_err(|_| StatusCode::BAD_REQUEST)?,
                );
            }
            loka_shared::conditional_schedules::KIND_HTTP => {
                let Some(url) = body.url.as_deref() else {
                    return Err(StatusCode::BAD_REQUEST);
                };
                let cloud_only = state
                    .world
                    .agent_is_cloud_http(agent.runner_id)
                    .await
                    .map_err(internal)?;
                let spec = loka_shared::conditional_schedules::HttpSpec::validated(
                    url,
                    body.method.as_deref(),
                    body.headers.unwrap_or_default(),
                    body.body.as_deref(),
                    body.timeout_secs,
                    Some(body.name.trim()),
                    cloud_only,
                )
                .map_err(|_| StatusCode::BAD_REQUEST)?;
                check_config = Some(loka_shared::conditional_schedules::CheckConfig::Http(spec));
            }
            loka_shared::conditional_schedules::KIND_TOOL => {
                let Some(tool_name) = body.tool_name.as_deref() else {
                    return Err(StatusCode::BAD_REQUEST);
                };
                let spec = loka_shared::conditional_schedules::ToolSpec::validated(
                    tool_name,
                    body.tool_args,
                    body.mcp_server.as_deref(),
                    body.timeout_secs,
                    Some(body.name.trim()),
                )
                .map_err(|_| StatusCode::BAD_REQUEST)?;
                loka_shared::conditional_schedules::check_tool_approval(&agent.approval_mode, &spec)
                    .map_err(|_| StatusCode::FORBIDDEN)?;
                check_config = Some(loka_shared::conditional_schedules::CheckConfig::Tool(spec));
            }
            _ => {}
        }
        let schedule = state
            .world
            .create_conditional_schedule(loka_shared::conditional_schedules::NewConditionalSchedule {
                user_id: user.0,
                agent_id: id,
                name: body.name.trim(),
                prompt: body.prompt.trim(),
                cron_expression: body.cron_expression.as_deref(),
                run_at: body.run_at,
                kind,
                script: script_spec.as_ref(),
                check_config: check_config.as_ref(),
                condition: condition.as_ref(),
                notify_mode,
                notify_recovery,
                cooldown_minutes,
            })
            .await
            .map_err(internal)?;
        return Ok((StatusCode::CREATED, Json(schedule)));
    }
    let schedule = state
        .world
        .create_agent_schedule(
            user.0,
            id,
            body.name.trim(),
            body.prompt.trim(),
            body.cron_expression.as_deref(),
            body.run_at,
            kind,
        )
        .await
        .map_err(internal)?;
    Ok((StatusCode::CREATED, Json(schedule)))
}

pub async fn list_schedules(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<AgentSchedule>>, StatusCode> {
    Ok(Json(state.world.list_agent_schedules(id).await.map_err(internal)?))
}

#[derive(Deserialize)]
pub struct WaitsQuery {
    kind: Option<String>,
    task_id: Option<Uuid>,
    #[serde(default)]
    include_terminal: bool,
}

pub async fn list_waits(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<WaitsQuery>,
) -> Result<Json<Vec<loka_shared::durable_wait::DurableWaitView>>, StatusCode> {
    let kind = match query.kind.as_deref() {
        None | Some("") => None,
        Some(raw) => Some(loka_shared::durable_wait::DurableWaitKind::parse(raw).ok_or(StatusCode::BAD_REQUEST)?),
    };
    let filter = loka_shared::durable_wait::DurableWaitFilter {
        agent_id: Some(id),
        task_id: query.task_id,
        kind,
        include_terminal: query.include_terminal,
    };
    Ok(Json(state.world.list_agent_durable_waits(id, filter).await.map_err(internal)?))
}

pub async fn cancel_wait(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path((id, kind, wait_id)): Path<(Uuid, String, Uuid)>,
) -> Result<Json<Value>, StatusCode> {
    let Some(kind) = loka_shared::durable_wait::DurableWaitKind::parse(&kind) else {
        return Err(StatusCode::BAD_REQUEST);
    };
    let by = state
        .world
        .user_display_name(user.0)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "the owner".to_string());
    let cancelled = state
        .world
        .cancel_durable_wait(id, kind, wait_id, &by)
        .await
        .map_err(internal)?;
    Ok(Json(json!({ "cancelled": cancelled })))
}

pub async fn get_schedule(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, StatusCode> {
    let schedule = state.world.schedule_by_id(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    let agent = state
        .world
        .get_agent(schedule.agent_id)
        .await
        .map_err(internal)?
        .filter(|agent| access::can_manage(&viewer, agent))
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(json!({ "schedule": schedule, "agent": { "id": agent.id, "name": agent.name } })))
}

#[derive(Deserialize)]
pub struct ScheduleToggle {
    enabled: Option<bool>,
    prompt: Option<String>,
    cron_expression: Option<String>,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    tool_name: Option<String>,
    #[serde(default)]
    tool_args: Option<Value>,
    #[serde(default)]
    mcp_server: Option<String>,
    #[serde(default)]
    timeout_secs: Option<u64>,
    #[serde(default)]
    condition: Option<Value>,
    #[serde(default)]
    clear_condition: Option<bool>,
    #[serde(default)]
    notify_mode: Option<String>,
    #[serde(default)]
    notify_recovery: Option<bool>,
    #[serde(default)]
    cooldown_minutes: Option<i32>,
}

pub async fn toggle_schedule(
    State(state): State<AppState>,
    Path((id, schedule_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<ScheduleToggle>,
) -> Result<StatusCode, StatusCode> {
    let prompt = body.prompt.as_deref().map(str::trim);
    if prompt.is_some_and(str::is_empty) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(expr) = &body.cron_expression {
        loka_shared::cron_util::validate(expr).map_err(|_| StatusCode::BAD_REQUEST)?;
    }
    let has_conditional_patch = body.condition.is_some()
        || body.clear_condition == Some(true)
        || body.notify_mode.is_some()
        || body.notify_recovery.is_some()
        || body.cooldown_minutes.is_some()
        || body.command.is_some()
        || body.cwd.is_some()
        || body.url.is_some()
        || body.method.is_some()
        || body.headers.is_some()
        || body.body.is_some()
        || body.tool_name.is_some()
        || body.tool_args.is_some()
        || body.mcp_server.is_some()
        || body.timeout_secs.is_some();
    let mut found = true;
    if has_conditional_patch {
        let existing = state
            .world
            .schedule_by_id(schedule_id)
            .await
            .map_err(internal)?
            .filter(|s| s.agent_id == id)
            .ok_or(StatusCode::NOT_FOUND)?;
        let agent = load(&state, id).await?;
        let parsed_cond = if body.clear_condition == Some(true) {
            None
        } else {
            loka_shared::conditional_schedules::parse_condition(body.condition.as_ref())
                .map_err(|_| StatusCode::BAD_REQUEST)?
        };
        let cond_patch = if body.clear_condition == Some(true) {
            Some(None)
        } else if body.condition.is_some() {
            Some(parsed_cond.as_ref())
        } else {
            None
        };
        let notify_mode = match body.notify_mode.as_deref() {
            None => None,
            Some(raw) => Some(
                loka_shared::conditional_schedules::NotifyMode::parse(raw)
                    .map_err(|_| StatusCode::BAD_REQUEST)?,
            ),
        };
        let cooldown_patch = match body.cooldown_minutes {
            None => None,
            Some(0) => Some(None),
            Some(m) => Some(
                loka_shared::conditional_schedules::validate_cooldown(Some(m))
                    .map_err(|_| StatusCode::BAD_REQUEST)?,
            ),
        };
        let mut next_script = None;
        let mut next_config = None;
        if existing.is_script() && (body.command.is_some() || body.cwd.is_some() || body.timeout_secs.is_some()) {
            let prev: Option<loka_shared::script_schedules::ScriptSpec> =
                existing.script.as_ref().and_then(|v| serde_json::from_value(v.clone()).ok());
            let cmd = body
                .command
                .as_deref()
                .or_else(|| prev.as_ref().map(|p| p.command.as_str()))
                .ok_or(StatusCode::BAD_REQUEST)?;
            let raw_cwd = body.cwd.as_deref().or_else(|| prev.as_ref().and_then(|p| p.cwd.as_deref()));
            let resolved_cwd = match raw_cwd {
                Some(raw) => loka_shared::script_schedules::resolve_script_cwd(Some(raw), None)
                    .map_err(|_| StatusCode::BAD_REQUEST)?,
                None => None,
            };
            let timeout = body.timeout_secs.or_else(|| prev.as_ref().map(|p| p.timeout_secs));
            next_script = Some(
                loka_shared::script_schedules::ScriptSpec::validated(cmd, resolved_cwd.as_deref(), timeout, Some(&existing.name))
                    .map_err(|_| StatusCode::BAD_REQUEST)?,
            );
        } else if existing.is_http()
            && (body.url.is_some() || body.method.is_some() || body.headers.is_some() || body.body.is_some() || body.timeout_secs.is_some())
        {
            let prev = existing
                .check_config
                .as_ref()
                .and_then(|v| serde_json::from_value::<loka_shared::conditional_schedules::CheckConfig>(v.clone()).ok())
                .and_then(|c| match c {
                    loka_shared::conditional_schedules::CheckConfig::Http(s) => Some(s),
                    _ => None,
                });
            let url = body
                .url
                .as_deref()
                .or_else(|| prev.as_ref().map(|p| p.url.as_str()))
                .ok_or(StatusCode::BAD_REQUEST)?;
            let method = body.method.as_deref().or_else(|| prev.as_ref().map(|p| p.method.as_str()));
            let headers = body.headers.or_else(|| prev.as_ref().map(|p| p.headers.clone())).unwrap_or_default();
            let req_body = body.body.as_deref().or_else(|| prev.as_ref().and_then(|p| p.body.as_deref()));
            let timeout = body.timeout_secs.or_else(|| prev.as_ref().map(|p| p.timeout_secs));
            let cloud_only = state
                .world
                .agent_is_cloud_http(agent.runner_id)
                .await
                .map_err(internal)?;
            let spec = loka_shared::conditional_schedules::HttpSpec::validated(
                url,
                method,
                headers,
                req_body,
                timeout,
                Some(&existing.name),
                cloud_only,
            )
            .map_err(|_| StatusCode::BAD_REQUEST)?;
            next_config = Some(loka_shared::conditional_schedules::CheckConfig::Http(spec));
        } else if existing.is_tool()
            && (body.tool_name.is_some() || body.tool_args.is_some() || body.mcp_server.is_some() || body.timeout_secs.is_some())
        {
            let prev = existing
                .check_config
                .as_ref()
                .and_then(|v| serde_json::from_value::<loka_shared::conditional_schedules::CheckConfig>(v.clone()).ok())
                .and_then(|c| match c {
                    loka_shared::conditional_schedules::CheckConfig::Tool(s) => Some(s),
                    _ => None,
                });
            let tool_name = body
                .tool_name
                .as_deref()
                .or_else(|| prev.as_ref().map(|p| p.tool_name.as_str()))
                .ok_or(StatusCode::BAD_REQUEST)?;
            let tool_args = body.tool_args.or_else(|| prev.as_ref().map(|p| p.tool_args.clone()));
            let mcp_server = match body.mcp_server.as_deref() {
                Some(s) if s.trim().is_empty() => None,
                Some(s) => Some(s),
                None => prev.as_ref().and_then(|p| p.mcp_server.as_deref()),
            };
            let timeout = body.timeout_secs.or_else(|| prev.as_ref().map(|p| p.timeout_secs));
            let spec = loka_shared::conditional_schedules::ToolSpec::validated(tool_name, tool_args, mcp_server, timeout, Some(&existing.name))
                .map_err(|_| StatusCode::BAD_REQUEST)?;
            loka_shared::conditional_schedules::check_tool_approval(&agent.approval_mode, &spec)
                .map_err(|_| StatusCode::FORBIDDEN)?;
            next_config = Some(loka_shared::conditional_schedules::CheckConfig::Tool(spec));
        }
        found = state
            .world
            .update_conditional_schedule(
                id,
                schedule_id,
                loka_shared::conditional_schedules::ConditionalSchedulePatch {
                    prompt,
                    cron_expression: body.cron_expression.as_deref(),
                    condition: cond_patch,
                    notify_mode,
                    notify_recovery: body.notify_recovery,
                    cooldown_minutes: cooldown_patch,
                    check_config: next_config.as_ref(),
                    script: next_script.as_ref(),
                },
            )
            .await
            .map_err(internal)?;
    } else if prompt.is_some() || body.cron_expression.is_some() {
        found = state
            .world
            .update_agent_schedule(id, schedule_id, prompt, body.cron_expression.as_deref())
            .await
            .map_err(internal)?;
    }
    if let (true, Some(enabled)) = (found, body.enabled) {
        found = state.world.set_agent_schedule_enabled(id, schedule_id, enabled).await.map_err(internal)?;
    }
    if found {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

pub async fn delete_schedule(
    State(state): State<AppState>,
    Path((id, schedule_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, StatusCode> {
    if state.world.delete_agent_schedule(id, schedule_id).await.map_err(internal)? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}
