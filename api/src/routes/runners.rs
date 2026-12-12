use std::convert::Infallible;

use axum::{
    body::Bytes,
    extract::{ws::WebSocketUpgrade, Path, State},
    http::{HeaderMap, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    Extension, Json,
};
use loka_agent::runner_server::RunnerCoordinator;
use loka_shared::runners::{
    random_token, AssignRunner, AssignRunnerError, BeginCompletion, CreateRunner, HandoffRunner,
    HandoffRunnerError, LeaseBeat, LeaseSteers, RunnerCompletion, RevokeRunner, RunnerEvents, RunnerHeartbeat, RunnerPoll, RunnerPolled,
    RunnerPrCheckResult, RunnerRegistration, RunnerView, UpdateRunner,
};
use base64::Engine;
use ring::digest;
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{auth::UserId, AppState};
use loka_shared::readiness::SigningNotice;

type ApiError = (StatusCode, Json<Value>);

#[derive(Serialize)]
pub struct AgentRunner {
    runner: Option<RunnerView>,
}

fn problem(status: StatusCode, code: &str, message: impl Into<String>) -> ApiError {
    (
        status,
        Json(json!({ "error": code, "message": message.into() })),
    )
}

fn internal(error: anyhow::Error) -> ApiError {
    tracing::error!(error = %error, "runner route failed");
    problem(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal_error",
        "Runner operation failed",
    )
}

pub async fn finish_stopped(state: &AppState, stopped: &loka_shared::withdraw::StoppedWork) {
    if stopped.on_runners.is_empty() {
        return;
    }
    let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());
    if let Err(error) = coordinator.handle_expired(&stopped.on_runners).await {
        tracing::warn!(%error, runs = stopped.on_runners.len(), "could not finish runs stopped when access was withdrawn");
    }
}

pub async fn list(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
) -> Result<Json<Vec<RunnerView>>, ApiError> {
    Ok(Json(state.runners.list(user.0).await.map_err(internal)?))
}

pub async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Json(request): Json<CreateRunner>,
) -> Result<(StatusCode, Json<RunnerRegistration>), ApiError> {
    if request.name.trim().is_empty()
        || request.name.trim().chars().count() > 80
        || request.platform.trim().is_empty()
        || request.platform.trim().chars().count() > 40
    {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "invalid_runner",
            "Runner name or platform is invalid",
        ));
    }
    let registration = state.runners.register(user.0, &request).await.map_err(|error| {
        if error.downcast_ref::<loka_shared::runners::OneRunner>().is_some() {
            problem(StatusCode::CONFLICT, "one_runner", loka_shared::runners::ONE_RUNNER)
        } else {
            internal(error)
        }
    })?;
    Ok((StatusCode::CREATED, Json(registration)))
}

pub async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
    Json(request): Json<UpdateRunner>,
) -> Result<Json<RunnerView>, ApiError> {
    if request
        .name
        .as_deref()
        .is_some_and(|name| name.trim().is_empty() || name.trim().chars().count() > 80)
    {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "invalid_runner",
            "Runner name is invalid",
        ));
    }
    let (runner, stopped) = state
        .runners
        .update(user.0, id, &request)
        .await
        .map_err(internal)?;
    forget_runner(id);
    if !stopped.is_empty() {
        RunnerCoordinator::new(state.db.clone(), state.world.clone())
            .handle_expired(&stopped)
            .await
            .map_err(internal)?;
    }
    runner.map(Json).ok_or_else(|| {
        problem(
            StatusCode::NOT_FOUND,
            "runner_not_found",
            "Runner not found",
        )
    })
}

pub async fn revoke(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    forget_runner(id);
    let stopped = match state.runners.revoke(user.0, id).await.map_err(internal)? {
        RevokeRunner::Revoked(stopped) => stopped,
        RevokeRunner::NotFound => {
            return Err(problem(
                StatusCode::NOT_FOUND,
                "runner_not_found",
                "Runner not found",
            ));
        }
        RevokeRunner::InUse => {
            return Err(problem(
                StatusCode::CONFLICT,
                "runner_in_use",
                "Move this runner's agents before removing the device",
            ));
        }
    };
    if !stopped.is_empty() {
        RunnerCoordinator::new(state.db.clone(), state.world.clone())
            .handle_expired(&stopped)
            .await
            .map_err(internal)?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_agent_runner(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(agent_id): Path<Uuid>,
) -> Result<Json<AgentRunner>, ApiError> {
    ensure_agent_owner(&state, user.0, agent_id).await?;
    let runner = state
        .runners
        .agent_runner(user.0, agent_id)
        .await
        .map_err(internal)?;
    Ok(Json(AgentRunner { runner }))
}

pub async fn set_agent_runner(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(agent_id): Path<Uuid>,
    Json(request): Json<AssignRunner>,
) -> Result<Json<AgentRunner>, ApiError> {
    ensure_agent_owner(&state, user.0, agent_id).await?;
    state
        .runners
        .assign_agent(user.0, agent_id, request.runner_id)
        .await
        .map_err(|error| match error {
            AssignRunnerError::AgentNotFound | AssignRunnerError::RunnerNotFound => problem(
                StatusCode::NOT_FOUND,
                "runner_not_found",
                "Agent or runner not found",
            ),
            AssignRunnerError::ActiveHistory => problem(
                StatusCode::CONFLICT,
                "session_handoff_required",
                "This agent already has session history. Move it with an explicit handoff.",
            ),
        })?;
    let runner = state
        .runners
        .agent_runner(user.0, agent_id)
        .await
        .map_err(internal)?;
    Ok(Json(AgentRunner { runner }))
}

pub async fn handoff_agent(
    State(state): State<AppState>,
    Extension(user): Extension<UserId>,
    Path(agent_id): Path<Uuid>,
    Json(request): Json<HandoffRunner>,
) -> Result<Json<AgentRunner>, ApiError> {
    ensure_agent_owner(&state, user.0, agent_id).await?;
    state
        .runners
        .handoff_agent(user.0, agent_id, &request)
        .await
        .map_err(|error| match error {
            HandoffRunnerError::AgentNotFound | HandoffRunnerError::RunnerNotFound => problem(
                StatusCode::NOT_FOUND,
                "runner_not_found",
                "Agent or runner not found",
            ),
            HandoffRunnerError::Busy => problem(
                StatusCode::CONFLICT,
                "agent_busy",
                "Wait for the agent's current inbox or session work to finish, then try the handoff again",
            ),
            HandoffRunnerError::InvalidRequest(message) => {
                problem(StatusCode::BAD_REQUEST, "invalid_handoff", message)
            }
            HandoffRunnerError::Internal(error) => internal(error),
        })?;
    let runner = state
        .runners
        .agent_runner(user.0, agent_id)
        .await
        .map_err(internal)?;
    Ok(Json(AgentRunner { runner }))
}

pub async fn heartbeat(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(request): Json<RunnerHeartbeat>,
) -> Result<Json<RunnerView>, ApiError> {
    authenticate_runner(&state, &headers, Some(runner_id)).await?;
    Ok(Json(beat(&state, runner_id, &request).await?))
}

type ToldSigning = std::sync::Mutex<Option<std::collections::HashSet<String>>>;

fn claim_signing_notice(told: &ToldSigning, key: &str) -> bool {
    told.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert_with(Default::default).insert(key.to_string())
}

fn settle_signing_notice(told: &ToldSigning, key: &str, outcome: &anyhow::Result<SigningNotice>) {
    if matches!(outcome, Ok(SigningNotice::Sent | SigningNotice::AlreadySent | SigningNotice::NothingToSay)) {
        return;
    }
    if let Some(told) = told.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_mut() {
        told.remove(key);
    }
}

fn tell_signing_problem_once(state: &AppState, view: &RunnerView) {
    static TOLD: ToldSigning = std::sync::Mutex::new(None);
    let Some((key, _)) = loka_shared::readiness::signing_notice(view) else {
        return;
    };
    if !claim_signing_notice(&TOLD, &key) {
        return;
    }
    let world = state.world.clone();
    let view = view.clone();
    tokio::spawn(async move {
        let outcome = world.tell_signing_problem(&view).await;
        if let Err(error) = &outcome {
            tracing::warn!(%error, runner_id = %view.id, "could not tell the owner about commit signing");
        }
        settle_signing_notice(&TOLD, &key, &outcome);
    });
}

async fn beat(state: &AppState, runner_id: Uuid, request: &RunnerHeartbeat) -> Result<RunnerView, ApiError> {
    if !request.capabilities.is_object() {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "invalid_capabilities",
            "Runner capabilities must be an object",
        ));
    }
    let held: Vec<Uuid> = request.leases.iter().take(64).copied().collect();
    state
        .runners
        .heartbeat_leases(runner_id, &held)
        .await
        .map_err(internal)?;
    let view = state
        .runners
        .heartbeat(runner_id, &request.capabilities)
        .await
        .map_err(internal)?
        .ok_or_else(|| {
            problem(
                StatusCode::CONFLICT,
                "runner_unavailable",
                "Runner is revoked",
            )
        })?;
    tell_signing_problem_once(state, &view);
    match state.runners.set_disk_wait(runner_id, request.disk_low).await {
        Ok(0) => {}
        Ok(runs) => tracing::info!(%runner_id, runs, low = request.disk_low, "Marked queued runs as waiting for disk space or released them"),
        Err(error) => tracing::warn!(%error, %runner_id, "disk wait update failed during runner heartbeat"),
    }
    match state.runners.adopt_stranded(runner_id, None).await {
        Ok(adopted) if !adopted.is_empty() => {
            tracing::info!(%runner_id, count = adopted.len(), "Put agents with no device on this runner");
            state.runner_tx.wake(runner_id);
        }
        Ok(_) => {}
        Err(error) => tracing::warn!(%error, "could not place agents on a runner"),
    }
    Ok(view)
}

pub async fn poll(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(request): Json<RunnerPoll>,
) -> Result<Json<RunnerPolled>, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    let status = match &request.heartbeat {
        Some(heartbeat) => beat(&state, runner_id, heartbeat).await?.status,
        None => runner.status,
    };
    let mut polled = RunnerPolled { status, ..RunnerPolled::default() };
    if request.heartbeat.is_some() && runner.platform == "macos" {
        match state.world.github_feed_runner(runner_id).await {
            Ok(on) => polled.github_feed = Some(on),
            Err(error) => tracing::warn!(%error, %runner_id, "github feed lookup failed during runner poll"),
        }
        match state.runners.device_access(runner_id).await {
            Ok((screen, apps)) => {
                polled.screen = Some(screen);
                polled.apps = Some(apps);
            }
            Err(error) => tracing::warn!(%error, %runner_id, "screen access lookup failed during runner poll"),
        }
    }
    if request.heartbeat.is_some() {
        match state.runners.take_workspace_cleanup(runner_id).await {
            Ok(true) => polled.clean_workspaces = Some(true),
            Ok(false) => {}
            Err(error) => tracing::warn!(%error, %runner_id, "workspace cleanup lookup failed during runner poll"),
        }
    }
    if request.heartbeat.is_some() {
        match state.runners.take_cache_cleanup(runner_id).await {
            Ok(true) => polled.clean_caches = Some(true),
            Ok(false) => {}
            Err(error) => tracing::warn!(%error, %runner_id, "cache cleanup lookup failed during runner poll"),
        }
    }
    if polled.status == "paused" {
        return Ok(Json(polled));
    }
    let (shell, terminal, job, pr_check) = tokio::join!(
        async { if request.shell { Some(state.runners.claim_shell(runner_id).await) } else { None } },
        async {
            let room = loka_shared::terminal::TerminalRoom { shells: request.terminal, views: request.views };
            if room.any() { Some(state.runners.claim_terminal(runner_id, room).await) } else { None }
        },
        async { if request.kinds.is_empty() { None } else { Some(claim_job(&state, runner_id, &request.kinds).await) } },
        async {
            if request.pr_checks && request.heartbeat.is_some() {
                Some(state.runners.claim_pr_check(runner_id).await)
            } else {
                None
            }
        },
    );
    match shell {
        Some(Ok(claimed)) => polled.shell = claimed.map(shell_job),
        Some(Err(error)) => {
            tracing::warn!(%error, %runner_id, "shell claim failed during runner poll");
            polled.retry = true;
        }
        None => {}
    }
    match terminal {
        Some(Ok(claimed)) => {
            polled.terminal = claimed
        }
        Some(Err(error)) => {
            tracing::warn!(%error, %runner_id, "terminal claim failed during runner poll");
            polled.retry = true;
        }
        None => {}
    }
    match job {
        Some(Ok(job)) => polled.job = job,
        Some(Err(error)) => {
            tracing::warn!(%error, %runner_id, "job claim failed during runner poll");
            polled.retry = true;
        }
        None => {}
    }
    match pr_check {
        Some(Ok(pr_check)) => polled.pr_check = pr_check,
        Some(Err(error)) => {
            tracing::warn!(%error, %runner_id, "PR check claim failed during runner poll");
            polled.retry = true;
        }
        None => {}
    }
    Ok(Json(polled))
}

pub async fn pr_check(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(result): Json<RunnerPrCheckResult>,
) -> Result<StatusCode, ApiError> {
    authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if loka_shared::git_names::validate_repo(&result.repo).is_err()
        || !loka_shared::runners::pr_url_matches(&result.pr_url, &result.repo, result.pr_number)
    {
        return Err(problem(StatusCode::BAD_REQUEST, "invalid_pr", "Pull request does not match the quest repository"));
    }
    let merged = match result.state.as_str() {
        "merged" => true,
        "closed" => false,
        _ => return Err(problem(StatusCode::BAD_REQUEST, "invalid_state", "Pull request state is not final")),
    };
    state
        .world
        .settle_pr_from_runner_observed(result.task_id, &result.pr_url, merged, runner_id, result.observed_at)
        .await
        .map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(serde::Deserialize)]
pub struct SlackBatch {
    notifications: Vec<loka_shared::slack::SlackNotification>,
}

pub async fn slack(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(batch): Json<SlackBatch>,
) -> Result<Json<Value>, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if batch.notifications.len() > 50 {
        return Err(problem(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_many_notifications",
            "Send at most 50 Slack notifications at a time",
        ));
    }
    for notification in &batch.notifications {
        notification
            .validate()
            .map_err(|reason| problem(StatusCode::BAD_REQUEST, "invalid_notification", reason))?;
    }
    let mut created = 0;
    for notification in &batch.notifications {
        if state
            .world
            .record_slack_notification(runner.owner_user_id, notification)
            .await
            .map_err(internal)?
            .is_some()
        {
            created += 1;
        }
    }
    Ok(Json(json!({ "created": created })))
}

pub async fn slack_watches(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<loka_shared::slack::SlackWatchTargets>, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    Ok(Json(state.world.slack_watch_targets(runner.owner_user_id).await.map_err(internal)?))
}

#[derive(serde::Deserialize)]
pub struct GithubBatch {
    #[serde(default)]
    notifications: Vec<loka_shared::github_feed::GithubNotification>,
}

pub async fn github(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(batch): Json<GithubBatch>,
) -> Result<Json<Value>, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if runner.platform != "macos" {
        return Err(problem(
            StatusCode::FORBIDDEN,
            "github_feed_desktop_only",
            "The GitHub feed runs only on the owner's Mac",
        ));
    }
    if batch.notifications.len() > loka_shared::github_feed::BATCH_MAX {
        return Err(problem(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_many_notifications",
            "Send at most 100 GitHub notifications at a time",
        ));
    }
    for notification in &batch.notifications {
        notification
            .validate()
            .map_err(|reason| problem(StatusCode::BAD_REQUEST, "invalid_notification", reason))?;
    }
    let recorded = state
        .world
        .record_github(runner.owner_user_id, &batch.notifications)
        .await
        .map_err(internal)?;
    Ok(Json(json!(recorded)))
}

#[derive(serde::Deserialize)]
pub struct WorkspaceTasks {
    #[serde(default)]
    tasks: Vec<Uuid>,
    #[serde(default)]
    sessions: Vec<Uuid>,
    #[serde(default)]
    pressure: bool,
    #[serde(default)]
    idle: bool,
    #[serde(default)]
    prefixes: Vec<String>,
}

pub async fn workspaces(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(request): Json<WorkspaceTasks>,
) -> Result<Json<Value>, ApiError> {
    authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if !request.prefixes.is_empty() {
        let quests = state.runners.quests_by_prefix(runner_id, &request.prefixes).await.map_err(internal)?;
        let quests: Vec<Value> = quests.into_iter().map(|(prefix, id)| json!({ "prefix": prefix, "id": id })).collect();
        return Ok(Json(json!({ "quests": quests })));
    }
    if !request.sessions.is_empty() {
        let closed = state.runners.closed_sessions(runner_id, &request.sessions).await.map_err(internal)?;
        return Ok(Json(json!({ "closed_sessions": closed })));
    }
    let entries = state
        .runners
        .closed_tasks(runner_id, &request.tasks, request.pressure)
        .await
        .map_err(internal)?;
    let closed: Vec<Uuid> = entries.iter().map(|entry| entry.id).collect();
    let idle = if request.idle {
        state.runners.idle_tasks(runner_id, &request.tasks).await.map_err(internal)?
    } else {
        Vec::new()
    };
    Ok(Json(json!({ "closed": closed, "entries": entries, "idle": idle })))
}

pub async fn disk_low(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    Json(notice): Json<loka_shared::runners::DiskNotice>,
) -> Result<Json<Value>, ApiError> {
    authenticate_runner(&state, &headers, Some(runner_id)).await?;
    let sent = state.runners.warn_disk_low(runner_id, &notice).await.map_err(internal)?;
    Ok(Json(json!({ "sent": sent })))
}

#[derive(Default, serde::Deserialize)]
struct ClaimRequest {
    #[serde(default)]
    kinds: Vec<String>,
}

pub async fn claim(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Response, ApiError> {
    let request: ClaimRequest = if body.is_empty() {
        ClaimRequest::default()
    } else {
        serde_json::from_slice(&body).unwrap_or_default()
    };
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if runner.status == "paused" {
        return Err(problem(
            StatusCode::CONFLICT,
            "runner_paused",
            "Runner is paused",
        ));
    }
    match claim_job(&state, runner_id, &request.kinds).await.map_err(internal)? {
        Some(job) => Ok(Json(job).into_response()),
        None => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

async fn claim_job(state: &AppState, runner_id: Uuid, kinds: &[String]) -> anyhow::Result<Option<loka_shared::runners::RunnerJob>> {
    let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());
    if kinds.is_empty() || kinds.iter().any(|kind| kind == "turn") {
        coordinator.prepare_turn(runner_id).await?;
    }
    let mcp_token = random_token()?;
    let Some(claimed) = state.runners.claim_kinds(runner_id, &mcp_token, kinds).await? else {
        return Ok(None);
    };
    let lease_id = claimed.lease_id;
    let run_id = claimed.run_id;
    let built_at = std::time::Instant::now();
    match coordinator.build_job(claimed, mcp_token).await {
        Ok(job) => {
            if built_at.elapsed() >= std::time::Duration::from_secs(2) {
                let _ = state.runners.heartbeat_lease(runner_id, lease_id).await;
            }
            if matches!(job.kind.as_str(), "direct" | "task" | "review" | "followup" | "publish") {
                let _ = state
                    .world
                    .emit(
                        loka_shared::world::NewEvent::new("run.started")
                            .agent(job.agent_id)
                            .session(job.session_id)
                            .run(job.run_id)
                            .task(job.task_id)
                            .payload(json!({ "run_kind": job.kind, "quiet": true })),
                        None,
                    )
                    .await;
            }
            Ok(Some(job))
        }
        Err(error) => {
            state.runners.fail_claim(runner_id, lease_id, &error.to_string()).await?;
            coordinator.handle_expired(&[run_id]).await?;
            Err(error)
        }
    }
}

pub async fn stream(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if runner.status == "paused" {
        return Err(problem(
            StatusCode::CONFLICT,
            "runner_paused",
            "Runner is paused",
        ));
    }
    let mut wakes = state.runner_tx.subscribe(runner_id);
    let pending = state.runners.has_work(runner_id).await.map_err(internal)?;
    let event_stream = async_stream::stream! {
        let _open = crate::metrics::Open::new("runner");
        if pending {
            yield Ok::<Event, Infallible>(Event::default().event("wake").data("{}"));
        }
        while wakes.woken().await {
            yield Ok::<Event, Infallible>(Event::default().event("wake").data("{}"));
        }
    };
    Ok((
        [
            (axum::http::header::CACHE_CONTROL, "no-cache, no-transform"),
            (
                axum::http::HeaderName::from_static("x-accel-buffering"),
                "no",
            ),
        ],
        Sse::new(event_stream).keep_alive(KeepAlive::default()),
    ))
}

pub async fn rpc_socket(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if let Err(err) = authenticate_runner(&state, &headers, Some(runner_id)).await {
        return err.into_response();
    }
    let hub = state.runner_rpc.clone();
    upgrade
        .max_message_size(crate::runner_rpc::RPC_FRAME_MAX)
        .max_frame_size(crate::runner_rpc::RPC_FRAME_MAX)
        .on_upgrade(move |socket| crate::runner_rpc::serve_runner(socket, hub, runner_id))
}

pub async fn lease_heartbeat(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let runner = authenticate_runner(&state, &headers, None).await?;
    let parsed_beat = serde_json::from_slice::<LeaseBeat>(&body).ok();
    let encoded_checkpoint = match parsed_beat.as_ref().and_then(|beat| beat.checkpoint.as_ref()) {
        Some(cp) => {
            if !cp.valid() {
                return Err(problem(
                    StatusCode::BAD_REQUEST,
                    "invalid_checkpoint",
                    "Runner heartbeat checkpoint is invalid",
                ));
            }
            let cp = if cp.partial_output.is_some() {
                let Some(active) = state
                    .runners
                    .lease_for_runner(runner.id, lease_id)
                    .await
                    .map_err(internal)?
                else {
                    return Err(problem(
                        StatusCode::CONFLICT,
                        "lease_stopped",
                        "Stop the local job",
                    ));
                };
                let environment = state
                    .world
                    .secrets_for_agent(active.agent_id)
                    .await
                    .map_err(internal)?;
                let redactor = loka_shared::redaction::Redactor::new(environment.values());
                cp.redacted(&redactor)
            } else {
                cp.clone()
            };
            Some(cp.encode().map_err(internal)?)
        }
        None => None,
    };
    let Some(renewed) = state
        .runners
        .heartbeat_lease_with_checkpoint(runner.id, lease_id, encoded_checkpoint.as_deref())
        .await
        .map_err(internal)?
    else {
        return Err(problem(
            StatusCode::CONFLICT,
            "lease_stopped",
            "Stop the local job",
        ));
    };
    let Some(beat) = parsed_beat else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    let lease = &renewed.lease;
    let timeout_secs = matches!(lease.kind.as_str(), "task" | "followup" | "review")
        .then(|| renewed.timeout_secs.max(1) as u64);
    let steerable = match lease.kind.as_str() {
        "task" | "followup" => renewed.session_role.as_deref() == Some("task"),
        "direct" => renewed.session_role.as_deref() == Some("direct"),
        _ => false,
    };
    let steering = async {
        if !beat.steer {
            return Ok(Vec::new());
        }
        mark_steered(&state, lease.agent_id, lease.run_id, &beat.delivered).await?;
        if steerable {
            state.world.pending_steers(lease.session_id).await.map_err(internal)
        } else {
            Ok(Vec::new())
        }
    };
    let keys = async { state.world.key_version(lease.agent_id).await.map_err(internal) };
    let apps = async {
        if matches!(lease.kind.as_str(), "task" | "followup") {
            state.world.apps_allowed_for_run(lease.run_id).await.map(Some).map_err(internal)
        } else {
            Ok(None)
        }
    };
    let work_run = matches!(lease.kind.as_str(), "task" | "followup" | "direct" | "quick" | "review");
    let grants = async {
        if !work_run {
            return Ok(None);
        }
        Ok::<_, ApiError>(match state.world.host_grants_for_run(lease.run_id).await {
            Ok(grants) => grants.map(|grants| grants.commands),
            Err(error) => {
                tracing::warn!(error = %error, "Could not load host grants for a lease heartbeat");
                None
            }
        })
    };
    let repo = async {
        if !matches!(lease.kind.as_str(), "task" | "followup" | "review") {
            return Ok((None, None));
        }
        Ok::<_, ApiError>(match state.world.task_repo_for_run(lease.run_id).await {
            Ok(Some((repo, base_branch))) => (Some(repo), base_branch),
            Ok(None) => (None, None),
            Err(error) => {
                tracing::warn!(error = %error, "Could not load task repository for a lease heartbeat");
                (None, None)
            }
        })
    };
    let command_rules = async {
        if !work_run {
            return Ok(None);
        }
        Ok::<_, ApiError>(match state.world.command_policy_for_agent(lease.agent_id).await {
            Ok(policy) => Some(policy),
            Err(error) => {
                tracing::warn!(error = %error, "Could not load command rules for a lease heartbeat");
                None
            }
        })
    };
    let persistent_deadline_at = async {
        if !matches!(lease.kind.as_str(), "task" | "followup") {
            return Ok(None);
        }
        Ok::<_, ApiError>(match state.world.task_persistent_deadline_for_run(lease.run_id).await {
            Ok(deadline) => deadline,
            Err(error) => {
                tracing::warn!(error = %error, "Could not load persistent deadline for a lease heartbeat");
                None
            }
        })
    };
    let (steers, keys, apps, host_grants, (repo, base_branch), command_rules, persistent_deadline_at) =
        tokio::try_join!(steering, keys, apps, grants, repo, command_rules, persistent_deadline_at)?;
    Ok(Json(LeaseSteers {
        steers,
        timeout_secs,
        keys: Some(keys),
        apps,
        host_grants,
        repo,
        base_branch,
        command_rules,
        persistent_deadline_at,
    })
    .into_response())
}

pub async fn claim_host_grant(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((lease_id, grant)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let runner = authenticate_runner(&state, &headers, None).await?;
    let Some(renewed) = state.runners.heartbeat_lease(runner.id, lease_id).await.map_err(internal)? else {
        return Err(problem(StatusCode::CONFLICT, "lease_stopped", "Stop the local job"));
    };
    let claimed = state.world.claim_host_grant(renewed.lease.run_id, grant).await.map_err(internal)?;
    Ok(Json(serde_json::json!({ "claimed": claimed })))
}

async fn mark_steered(state: &AppState, agent_id: Uuid, run_id: Uuid, delivered: &[Uuid]) -> Result<(), ApiError> {
    let mut delivered: Vec<Uuid> = delivered.iter().take(50).copied().collect();
    let mut seen = std::collections::HashSet::new();
    delivered.retain(|id| seen.insert(*id));
    let marked = state.world.mark_steered_many(&delivered, run_id).await.map_err(internal)?;
    for followup in delivered.iter().filter(|id| marked.contains(id)) {
        let _ = state
            .world
            .emit(
                loka_shared::world::NewEvent::new("run.steered")
                    .agent(agent_id)
                    .payload(json!({ "run_id": run_id, "followup_id": followup })),
                None,
            )
            .await;
    }
    Ok(())
}

pub async fn events(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    headers: HeaderMap,
    Json(request): Json<RunnerEvents>,
) -> Result<StatusCode, ApiError> {
    let runner = authenticate_runner(&state, &headers, None).await?;
    if request.events.len() > 100 {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "too_many_events",
            "Send at most 100 runner events at a time",
        ));
    }
    let lease = state
        .runners
        .lease_for_runner(runner.id, lease_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| problem(StatusCode::CONFLICT, "lease_stopped", "Stop the local job"))?;
    let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());
    coordinator
        .ingest_events(&lease, request.events)
        .await
        .map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn live(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    headers: HeaderMap,
    Json(request): Json<loka_shared::live_stream::RunnerLiveFrames>,
) -> Result<StatusCode, ApiError> {
    let runner = authenticate_runner(&state, &headers, None).await?;
    if request.frames.len() > loka_shared::live_stream::MAX_BATCH_FRAMES {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "too_many_live_frames",
            "Send at most 20 live frames at a time",
        ));
    }
    if request
        .frames
        .iter()
        .any(|frame| frame.delta.len() > loka_shared::live_stream::MAX_FRAME_BYTES)
    {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "live_frame_too_large",
            "Live frame exceeds size cap",
        ));
    }
    let lease = state
        .runners
        .lease_for_runner(runner.id, lease_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| problem(StatusCode::CONFLICT, "lease_stopped", "Stop the local job"))?;
    let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());
    coordinator
        .broadcast_live(&lease, request.frames)
        .await
        .map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn complete(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    headers: HeaderMap,
    Json(completion): Json<RunnerCompletion>,
) -> Result<Response, ApiError> {
    let runner = authenticate_runner(&state, &headers, None).await?;
    if !loka_shared::runners::plausible_cost(completion.cost_usd)
        || !completion.usage.plausible()
        || completion
            .pr_url
            .as_deref()
            .is_some_and(|url| !loka_shared::runners::plausible_pr_url(url))
        || completion
            .session_id
            .as_deref()
            .is_some_and(|session_id| session_id.len() > 512)
        || completion
            .transcript_span
            .as_ref()
            .is_some_and(|span| !span.valid())
    {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "invalid_completion",
            "Runner completion contains invalid usage or session data",
        ));
    }
    let Some(submission) = state.runners.lease_for_submission(runner.id, lease_id).await.map_err(internal)? else {
        match state.runners.lease_state(runner.id, lease_id).await {
            Ok(Some(lease)) => tracing::warn!(
                %lease_id,
                runner = %runner.id,
                lease_status = %lease.lease_status,
                run_status = %lease.run_status,
                kind = %lease.kind,
                cause = ?lease.cause,
                stopped_by = ?lease.stop_requested_by,
                error = ?lease.error,
                settled_secs_ago = ?lease.settled_secs_ago,
                "Runner completion was stale"
            ),
            Ok(None) => tracing::warn!(%lease_id, runner = %runner.id, "Runner completion named an unknown lease"),
            Err(error) => tracing::warn!(%error, %lease_id, "Could not read a stale lease"),
        }
        let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());
        if let Err(error) = coordinator.keep_late_spend(runner.id, lease_id, &completion).await {
            tracing::warn!(error = %format!("{error:#}"), %lease_id, "Could not keep the spend of a completion that arrived after its run was closed");
            return Err(problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "late_spend_failed",
                "The spend of a stopped run could not be saved yet, try again",
            ));
        }
        return Err(problem(StatusCode::CONFLICT, "lease_stopped", "Completion is stale"));
    };
    mark_steered(&state, submission.agent_id, submission.run_id, &completion.steered).await?;
    let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());
    let completion = coordinator
        .redact_completion(&submission, &completion)
        .await
        .map_err(internal)?;
    let encoded = serde_json::to_vec(&completion).map_err(|error| internal(error.into()))?;
    let completion_hash = digest::digest(&digest::SHA256, &encoded);
    match state
        .runners
        .begin_completion(runner.id, lease_id, completion_hash.as_ref(), &completion)
        .await
        .map_err(internal)?
    {
        BeginCompletion::AlreadyCompleted => return Ok(StatusCode::OK.into_response()),
        BeginCompletion::Busy => {
            return Err(problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "completion_in_progress",
                "Completion is already being applied",
            ))
        }
        BeginCompletion::Conflict => {
            return Err(problem(
                StatusCode::CONFLICT,
                "lease_stopped",
                "Completion is stale or does not match",
            ))
        }
        BeginCompletion::Begun => {}
    }
    let lease = state
        .runners
        .lease_for_completion(runner.id, lease_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| problem(StatusCode::CONFLICT, "lease_stopped", "Completion is stale"))?;
    if let Err(error) = coordinator.complete(&lease, &completion).await {
        return Err(internal(error));
    }
    if !state
        .runners
        .finish_completion(runner.id, lease_id)
        .await
        .map_err(internal)?
    {
        return Err(problem(
            StatusCode::CONFLICT,
            "lease_stopped",
            "Completion was cancelled",
        ));
    }
    state.runner_tx.wake(runner.id);
    if let Err(error) = state.runners.apply_pending_move(lease.agent_id).await {
        tracing::error!(%error, agent_id = %lease.agent_id, "failed to apply pending device move");
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

pub async fn mcp(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Result<Response, ApiError> {
    let token = authorization(&headers, "RunnerMcp")?;
    let lease = state
        .runners
        .lease_for_mcp(token)
        .await
        .map_err(internal)?
        .filter(|lease| lease.lease_id == lease_id)
        .ok_or_else(|| {
            problem(
                StatusCode::UNAUTHORIZED,
                "invalid_mcp_lease",
                "MCP lease is invalid",
            )
    })?;
    let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone())
        .with_transcripts(crate::routes::world::transcript_fetcher(state.clone()));
    match coordinator.mcp(&lease, &message).await.map_err(internal)? {
        Some(response) => Ok(Json(response).into_response()),
        None => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

#[derive(serde::Deserialize)]
pub struct MediaQuery {
    name: Option<String>,
}

pub async fn media(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    axum::extract::Query(q): axum::extract::Query<MediaQuery>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Response, ApiError> {
    let token = authorization(&headers, "RunnerMcp")?;
    let lease = state
        .runners
        .lease_for_mcp(token)
        .await
        .map_err(internal)?
        .filter(|lease| lease.lease_id == lease_id && matches!(lease.kind.as_str(), "task" | "followup" | "turn" | "direct" | "quick"))
        .ok_or_else(|| problem(StatusCode::UNAUTHORIZED, "invalid_mcp_lease", "MCP lease is invalid"))?;
    let agent = state
        .world
        .get_agent(lease.agent_id)
        .await
        .map_err(internal)?
        .filter(|agent| lease.owner_user_id.is_some() && agent.owner_user_id == lease.owner_user_id)
        .ok_or_else(|| problem(StatusCode::NOT_FOUND, "agent_not_found", "The agent is gone"))?;
    let name = q.name.unwrap_or_default();
    match state.world.store_agent_media(&agent, &name, &bytes).await {
        Ok(up) => Ok((StatusCode::CREATED, Json(json!({ "id": up.id, "mime": up.mime, "name": up.name }))).into_response()),
        Err(error) => Err(problem(StatusCode::UNPROCESSABLE_ENTITY, "media_refused", error.to_string())),
    }
}

#[derive(serde::Deserialize)]
pub struct MediaRollbackBody {
    ids: Vec<Uuid>,
}

pub async fn media_rollback(
    State(state): State<AppState>,
    Path(lease_id): Path<Uuid>,
    headers: HeaderMap,
    Json(body): Json<MediaRollbackBody>,
) -> Result<Response, ApiError> {
    let token = authorization(&headers, "RunnerMcp")?;
    let lease = state
        .runners
        .lease_for_mcp(token)
        .await
        .map_err(internal)?
        .filter(|lease| lease.lease_id == lease_id && matches!(lease.kind.as_str(), "task" | "followup" | "turn" | "direct" | "quick"))
        .ok_or_else(|| problem(StatusCode::UNAUTHORIZED, "invalid_mcp_lease", "MCP lease is invalid"))?;
    let agent = state
        .world
        .get_agent(lease.agent_id)
        .await
        .map_err(internal)?
        .filter(|agent| lease.owner_user_id.is_some() && agent.owner_user_id == lease.owner_user_id)
        .ok_or_else(|| problem(StatusCode::NOT_FOUND, "agent_not_found", "The agent is gone"))?;
    let rolled_back = state.world.rollback_agent_media(&agent, &body.ids).await.map_err(internal)?;
    Ok(Json(json!({ "rolled_back": rolled_back })).into_response())
}

pub async fn lease_upload(
    State(state): State<AppState>,
    Path((lease_id, upload_id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let token = authorization(&headers, "RunnerMcp")?;
    let lease = state
        .runners
        .lease_for_mcp(token)
        .await
        .map_err(internal)?
        .filter(|lease| lease.lease_id == lease_id && matches!(lease.kind.as_str(), "task" | "followup"))
        .ok_or_else(|| problem(StatusCode::UNAUTHORIZED, "invalid_mcp_lease", "MCP lease is invalid"))?;
    let agent = state
        .world
        .get_agent(lease.agent_id)
        .await
        .map_err(internal)?
        .filter(|agent| lease.owner_user_id.is_some() && agent.owner_user_id == lease.owner_user_id)
        .ok_or_else(|| problem(StatusCode::NOT_FOUND, "agent_not_found", "The agent is gone"))?;
    let owner_user_id = lease
        .owner_user_id
        .ok_or_else(|| problem(StatusCode::NOT_FOUND, "agent_not_found", "The agent is gone"))?;
    let viewer = loka_shared::access::Viewer {
        user: owner_user_id,
        org: agent.org_id,
        role: loka_shared::access::Role::Write,
        org_role: None,
        instance_admin: false,
    };
    let (mime, bytes) = state
        .world
        .upload_for_viewer(upload_id, &viewer)
        .await
        .map_err(internal)?
        .ok_or_else(|| problem(StatusCode::NOT_FOUND, "upload_not_found", "No upload with that id is visible to your owner"))?;
    if bytes.len() > loka_shared::media::MAX_VIDEO {
        return Err(problem(StatusCode::PAYLOAD_TOO_LARGE, "upload_too_large", "The upload is larger than 25 MB"));
    }
    let name = state.world.upload_name(upload_id).await.map_err(internal)?.unwrap_or_default();
    Ok(Json(json!({ "id": upload_id, "name": name, "mime": mime, "data_base64": base64::engine::general_purpose::STANDARD.encode(bytes) })).into_response())
}

const RUNNER_AUTH_TTL: std::time::Duration = std::time::Duration::from_secs(10);
const RUNNER_AUTH_MAX: usize = 4096;

type AuthKey = (Option<Uuid>, Vec<u8>);

static RUNNER_AUTH: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<AuthKey, (RunnerView, std::time::Instant)>>> =
    std::sync::LazyLock::new(Default::default);

fn cached_runner(key: &AuthKey) -> Option<RunnerView> {
    let cache = RUNNER_AUTH.lock().unwrap_or_else(|e| e.into_inner());
    cache.get(key).filter(|(_, at)| at.elapsed() < RUNNER_AUTH_TTL).map(|(runner, _)| runner.clone())
}

fn remember_runner(key: AuthKey, runner: &RunnerView) {
    let mut cache = RUNNER_AUTH.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= RUNNER_AUTH_MAX {
        cache.retain(|_, (_, at)| at.elapsed() < RUNNER_AUTH_TTL);
        if cache.len() >= RUNNER_AUTH_MAX {
            cache.clear();
        }
    }
    cache.insert(key, (runner.clone(), std::time::Instant::now()));
}

pub(crate) fn forget_runner(id: Uuid) {
    RUNNER_AUTH.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, (runner, _)| runner.id != id);
}

pub(crate) async fn authenticate_runner(
    state: &AppState,
    headers: &HeaderMap,
    expected: Option<Uuid>,
) -> Result<RunnerView, ApiError> {
    let token = authorization(headers, "Runner")?;
    let key = (expected, loka_shared::runners::token_hash(token));
    let found = match cached_runner(&key) {
        Some(runner) => Some(runner),
        None => {
            let fresh = match expected {
                Some(id) => state.runners.authenticate(id, token).await,
                None => state.runners.authenticate_token(token).await,
            }
            .map_err(internal)?;
            if let Some(runner) = &fresh {
                remember_runner(key, runner);
            }
            fresh
        }
    };
    let runner = found.ok_or_else(|| {
        problem(
            StatusCode::UNAUTHORIZED,
            "invalid_runner",
            "Runner credential is invalid",
        )
    })?;
    if expected.is_some_and(|id| id != runner.id) {
        return Err(problem(
            StatusCode::UNAUTHORIZED,
            "invalid_runner",
            "Runner credential is invalid",
        ));
    }
    Ok(runner)
}

fn authorization<'a>(headers: &'a HeaderMap, scheme: &str) -> Result<&'a str, ApiError> {
    let value = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| {
            problem(
                StatusCode::UNAUTHORIZED,
                "missing_authorization",
                "Authorization is required",
            )
        })?;
    value
        .strip_prefix(scheme)
        .and_then(|value| value.strip_prefix(' '))
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            problem(
                StatusCode::UNAUTHORIZED,
                "invalid_authorization",
                "Authorization scheme is invalid",
            )
        })
}

pub async fn shell_claim(
    State(state): State<AppState>,
    Path(runner_id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if runner.status == "paused" {
        return Err(problem(
            StatusCode::CONFLICT,
            "runner_paused",
            "Runner is paused",
        ));
    }
    let Some(claimed) = state
        .runners
        .claim_shell(runner_id)
        .await
        .map_err(internal)?
    else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    Ok(Json(shell_job(claimed)).into_response())
}

fn shell_job(claimed: loka_shared::shell::ClaimedShell) -> loka_shared::shell::ShellJob {
    let shell = claimed
        .shell
        .as_deref()
        .and_then(|raw| loka_shared::shell::validate_shell(raw).ok().flatten())
        .map(str::to_string);
    loka_shared::shell::ShellJob {
        id: claimed.id,
        command: claimed.command,
        workspace_key: format!("agents/{}", claimed.agent_id),
        timeout_secs: loka_shared::shell::shell_timeout(),
        shell,
    }
}

pub async fn shell_output(
    State(state): State<AppState>,
    Path((runner_id, run_id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(request): Json<loka_shared::shell::ShellOutput>,
) -> Result<Json<Value>, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if request.chunk.len() > 64 * 1024 {
        return Err(problem(
            StatusCode::PAYLOAD_TOO_LARGE,
            "chunk_too_large",
            "Send output in smaller chunks",
        ));
    }
    match state
        .runners
        .append_shell_output(runner.id, run_id, &request.chunk)
        .await
        .map_err(internal)?
    {
        Some(cancel) => Ok(Json(json!({ "cancel": cancel }))),
        None => Err(problem(
            StatusCode::CONFLICT,
            "shell_stopped",
            "Stop the shell command",
        )),
    }
}

pub async fn shell_finish(
    State(state): State<AppState>,
    Path((runner_id, run_id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(mut finish): Json<loka_shared::shell::ShellFinish>,
) -> Result<StatusCode, ApiError> {
    let runner = authenticate_runner(&state, &headers, Some(runner_id)).await?;
    if !matches!(finish.status.as_str(), "done" | "failed" | "cancelled") {
        return Err(problem(
            StatusCode::BAD_REQUEST,
            "invalid_status",
            "Shell finish status must be done, failed or cancelled",
        ));
    }
    if finish.output.chars().count() > loka_shared::shell::OUTPUT_CAP {
        let keep: String = finish
            .output
            .chars()
            .skip(finish.output.chars().count() - loka_shared::shell::OUTPUT_CAP)
            .collect();
        finish.output = keep;
        finish.truncated = true;
    }
    let Some(ended) = state
        .runners
        .finish_shell(runner.id, run_id, &finish)
        .await
        .map_err(internal)?
    else {
        return Err(problem(
            StatusCode::CONFLICT,
            "shell_stopped",
            "Shell run is not running anymore",
        ));
    };
    crate::routes::shell::announce_shell_end(&state, &ended).await.map_err(internal)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ensure_agent_owner(
    state: &AppState,
    user_id: Uuid,
    agent_id: Uuid,
) -> Result<(), ApiError> {
    let agent = state
        .world
        .get_agent(agent_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| problem(StatusCode::NOT_FOUND, "agent_not_found", "Agent not found"))?;
    if agent.owner_user_id != Some(user_id) {
        return Err(problem(
            StatusCode::NOT_FOUND,
            "agent_not_found",
            "Agent not found",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod signing_notice_tests {
    use super::*;

    #[test]
    fn a_signing_notice_is_remembered_once_sent_and_retried_only_without_a_main_agent_or_on_errors() {
        let told: ToldSigning = std::sync::Mutex::new(None);
        assert!(claim_signing_notice(&told, "runner:loka"));
        assert!(!claim_signing_notice(&told, "runner:loka"), "a notice in flight is not sent twice");
        settle_signing_notice(&told, "runner:loka", &Ok(SigningNotice::NoMainAgent));
        assert!(claim_signing_notice(&told, "runner:loka"), "no main agent yet, so the next heartbeat tries again");
        settle_signing_notice(&told, "runner:loka", &Err(anyhow::anyhow!("database away")));
        assert!(claim_signing_notice(&told, "runner:loka"), "an error is retried on the next heartbeat");
        settle_signing_notice(&told, "runner:loka", &Ok(SigningNotice::Sent));
        assert!(!claim_signing_notice(&told, "runner:loka"), "a sent notice is remembered");
        assert!(claim_signing_notice(&told, "runner:unset"));
        settle_signing_notice(&told, "runner:unset", &Ok(SigningNotice::AlreadySent));
        assert!(!claim_signing_notice(&told, "runner:unset"), "a notice another replica or an earlier process sent is remembered");
        assert!(claim_signing_notice(&told, "other:unset"));
        settle_signing_notice(&told, "other:unset", &Ok(SigningNotice::NothingToSay));
        assert!(!claim_signing_notice(&told, "other:unset"), "nothing to say is not retried every heartbeat");
    }
}

#[cfg(test)]
mod runner_lease_route_tests {
    use super::*;
    use axum::routing::post;
    use loka_shared::runners::{RunnerCompletion, RunnerUsage};

    async fn test_state(url: &str) -> anyhow::Result<AppState> {
        let db = loka_shared::db::Database::connect(url).await?;
        let pool = db.pool().clone();
        Ok(AppState {
            db,
            config: crate::config::ApiConfig {
                repos: vec![],
                backends: indexmap::IndexMap::new(),
                skills: vec![],
                mcp_servers: vec![],
            },
            world: loka_shared::world::WorldStore::new(pool.clone()),
            runners: loka_shared::runners::RunnerStore::new(pool),
            world_tx: tokio::sync::broadcast::channel(8).0,
            signal_tx: tokio::sync::broadcast::channel(8).0,
            runner_tx: crate::runner_wakes::RunnerWakes::default(),
            term: crate::terminal::TermHub::new(),
            runner_rpc: crate::runner_rpc::RpcHub::new("test".into(), None),
        })
    }

    fn runner_router(state: AppState, owner: Uuid) -> axum::Router {
        axum::Router::new()
            .route("/runners/{id}/claim", post(claim))
            .route("/runners/{id}/heartbeat", post(heartbeat))
            .route("/runners/leases/{lease_id}/heartbeat", post(lease_heartbeat))
            .route("/runners/leases/{lease_id}/complete", post(complete))
            .route("/world/agents/{id}/runner/handoff", post(handoff_agent))
            .layer(axum::Extension(UserId(owner)))
            .with_state(state)
    }

    async fn spawn_router(app: axum::Router) -> anyhow::Result<(String, tokio::task::JoinHandle<()>)> {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
        let addr = listener.local_addr()?;
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Ok((format!("http://{addr}"), handle))
    }

    struct Fixture {
        owner: Uuid,
        runner_id: Uuid,
        runner_token: String,
        agent_id: Uuid,
        session_id: Uuid,
        run_id: Uuid,
        workspace: String,
    }

    async fn setup_fixture(state: &AppState) -> anyhow::Result<Fixture> {
        let pool = state.db.pool();
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'RunOwn', 'write', $2) RETURNING id",
        )
        .bind(format!("runner-route-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(pool)
        .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(owner)
            .execute(pool)
            .await?;
        let registered = state
            .runners
            .register(owner, &CreateRunner { name: format!("Mac-{tag}"), platform: "macos".into() })
            .await?;
        let runner_id = registered.runner.id;
        let runner_token = registered.token;
        let workspace = format!("agents/runner-route-{tag}");
        let agent_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id, runner_id)
             VALUES ($1, 'RunnerAgent', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
        )
        .bind(format!("runner-route-{tag}"))
        .bind(owner)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .bind(runner_id)
        .fetch_one(pool)
        .await?;
        let session_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, role, status, backend, model, working_dir, runner_id)
             VALUES ($1, 'direct', 'active', 'claude', 'sonnet', $2, $3) RETURNING id",
        )
        .bind(agent_id)
        .bind(&workspace)
        .bind(runner_id)
        .fetch_one(pool)
        .await?;
        let run = state
            .world
            .create_run(loka_shared::world::NewRun {
                session_id,
                agent_id,
                task_id: None,
                kind: "direct",
                prompt: "say ok",
                request: None,
                fork_from: None,
                status: "queued",
                timeout_secs: 300,
            })
            .await?;
        Ok(Fixture {
            owner,
            runner_id,
            runner_token,
            agent_id,
            session_id,
            run_id: run.id,
            workspace,
        })
    }

    fn ok_completion(workspace_key: &str, output: &str) -> RunnerCompletion {
        RunnerCompletion {
            output: output.into(),
            session_id: Some("cli-session-1".into()),
            cost_usd: 0.01,
            exit_code: 0,
            usage: RunnerUsage { input_tokens: 100, output_tokens: 20, ..RunnerUsage::default() },
            error: None,
            workspace_key: workspace_key.into(),
            pr_url: None,
            pr_number: None,
            publish_pr_state: None,
            checked_pr_url: None,
            publish_pr_checked_at: None,
            checkpoint: None,
            steered: Vec::new(),
            retryable: false,
            work_summary: None,
            context_sent: None,
            published_head: None,
            transcript_span: None,
            verify_result: None,
        }
    }

    #[tokio::test]
    async fn runner_claim_heartbeat_stale_409_and_duplicate_completion_idempotency() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = test_state(&url).await?;
        let fx = setup_fixture(&state).await?;
        let (base, server) = spawn_router(runner_router(state.clone(), fx.owner)).await?;
        let client = reqwest::Client::new();
        let auth = format!("Runner {}", fx.runner_token);

        let unauth = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, "Runner wrong-token")
            .send()
            .await?;
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        let claimed_resp = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["direct"] }))
            .send()
            .await?;
        assert_eq!(claimed_resp.status(), StatusCode::OK);
        let job: loka_shared::runners::RunnerJob = claimed_resp.json().await?;
        assert_eq!(job.run_id, fx.run_id);
        assert_eq!(job.agent_id, fx.agent_id);
        assert_eq!(job.session_id, fx.session_id);

        let empty_resp = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["direct"] }))
            .send()
            .await?;
        assert_eq!(empty_resp.status(), StatusCode::NO_CONTENT);

        sqlx::query("UPDATE runner_leases SET expires_at = NOW() + INTERVAL '5 seconds' WHERE id = $1")
            .bind(job.lease_id)
            .execute(state.db.pool())
            .await?;
        let before_hb: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT expires_at FROM runner_leases WHERE id = $1")
            .bind(job.lease_id)
            .fetch_one(state.db.pool())
            .await?;

        let hb_resp = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "steer": true, "delivered": [] }))
            .send()
            .await?;
        assert_eq!(hb_resp.status(), StatusCode::OK);
        let hb_body: Value = hb_resp.json().await?;
        assert!(hb_body.get("keys").is_some());
        let after_hb: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT expires_at FROM runner_leases WHERE id = $1")
            .bind(job.lease_id)
            .fetch_one(state.db.pool())
            .await?;
        assert!(after_hb > before_hb, "lease heartbeat must extend expires_at");

        let completion = ok_completion(&fx.workspace, "done cleanly");
        let first_done = client
            .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&completion)
            .send()
            .await?;
        assert_eq!(first_done.status(), StatusCode::NO_CONTENT);

        let dup_done = client
            .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&completion)
            .send()
            .await?;
        assert_eq!(dup_done.status(), StatusCode::OK);

        let mismatch_done = client
            .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&ok_completion(&fx.workspace, "different output"))
            .send()
            .await?;
        assert_eq!(mismatch_done.status(), StatusCode::CONFLICT);

        let stale_hb = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "steer": true, "delivered": [] }))
            .send()
            .await?;
        assert_eq!(stale_hb.status(), StatusCode::CONFLICT);
        let stale_body: Value = stale_hb.json().await?;
        assert_eq!(stale_body["error"], "lease_stopped");

        sqlx::query("UPDATE world_runners SET status = 'paused' WHERE id = $1")
            .bind(fx.runner_id)
            .execute(state.db.pool())
            .await?;
        forget_runner(fx.runner_id);
        let paused_claim = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["direct"] }))
            .send()
            .await?;
        assert_eq!(paused_claim.status(), StatusCode::CONFLICT);

        server.abort();
        Ok(())
    }

    async fn setup_quest_fixture(state: &AppState) -> anyhow::Result<(Fixture, Uuid)> {
        let pool = state.db.pool();
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'QuestOwn', 'write', $2) RETURNING id",
        )
        .bind(format!("runner-quest-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(pool)
        .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(owner)
            .execute(pool)
            .await?;
        let registered = state
            .runners
            .register(owner, &CreateRunner { name: format!("MacQ-{tag}"), platform: "macos".into() })
            .await?;
        let runner_id = registered.runner.id;
        let runner_token = registered.token;
        let agent_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id, runner_id)
             VALUES ($1, 'QuestAgent', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
        )
        .bind(format!("runner-quest-{tag}"))
        .bind(owner)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .bind(runner_id)
        .fetch_one(pool)
        .await?;
        let task_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, assigned_agent_id, title, description, status)
             VALUES ($1, $2, 'Checkpoint test quest', 'Do resilient work', 'in_progress') RETURNING id",
        )
        .bind(owner)
        .bind(agent_id)
        .fetch_one(pool)
        .await?;
        let workspace = format!("tasks/{task_id}/repo");
        let session_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, task_id, role, status, backend, model, working_dir, runner_id)
             VALUES ($1, $2, 'task', 'active', 'claude', 'sonnet', $3, $4) RETURNING id",
        )
        .bind(agent_id)
        .bind(task_id)
        .bind(&workspace)
        .bind(runner_id)
        .fetch_one(pool)
        .await?;
        let run = state
            .world
            .create_run(loka_shared::world::NewRun {
                session_id,
                agent_id,
                task_id: Some(task_id),
                kind: "task",
                prompt: "Run the resilient task",
                request: None,
                fork_from: None,
                status: "queued",
                timeout_secs: 600,
            })
            .await?;
        Ok((
            Fixture {
                owner,
                runner_id,
                runner_token,
                agent_id,
                session_id,
                run_id: run.id,
                workspace,
            },
            task_id,
        ))
    }

    #[tokio::test]
    async fn lease_heartbeat_persists_checkpoint_atomically_and_rejects_stale_lease() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = test_state(&url).await?;
        let fx = setup_fixture(&state).await?;
        let (base, server) = spawn_router(runner_router(state.clone(), fx.owner)).await?;
        let client = reqwest::Client::new();
        let auth = format!("Runner {}", fx.runner_token);

        let claimed_resp = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["direct"] }))
            .send()
            .await?;
        assert_eq!(claimed_resp.status(), StatusCode::OK);
        let job: loka_shared::runners::RunnerJob = claimed_resp.json().await?;

        let first_cp = loka_shared::runners::RunCheckpoint {
            cli_session_id: Some("cli-hb-1".into()),
            workspace_key: fx.workspace.clone(),
            last_tool_seq: 5,
            git_head: Some("abcdef1234567890".into()),
            partial_output: Some("step 5 complete".into()),
            interrupted: false,
        };
        let hb1 = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&loka_shared::runners::LeaseBeat {
                steer: false,
                delivered: Vec::new(),
                checkpoint: Some(first_cp.clone()),
            })
            .send()
            .await?;
        assert_eq!(hb1.status(), StatusCode::OK);
        let stored1: Option<String> = sqlx::query_scalar("SELECT checkpoint FROM session_runs WHERE id = $1")
            .bind(fx.run_id)
            .fetch_one(state.db.pool())
            .await?;
        let parsed1 = loka_shared::runners::RunCheckpoint::parse(stored1.as_deref().expect("checkpoint saved"))
            .expect("valid stored checkpoint");
        assert_eq!(parsed1, first_cp);

        let second_cp = loka_shared::runners::RunCheckpoint {
            cli_session_id: Some("cli-hb-1".into()),
            workspace_key: fx.workspace.clone(),
            last_tool_seq: 9,
            git_head: Some("1234567890abcdef".into()),
            partial_output: Some("step 9 complete".into()),
            interrupted: false,
        };
        let hb2 = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&loka_shared::runners::LeaseBeat {
                steer: false,
                delivered: Vec::new(),
                checkpoint: Some(second_cp.clone()),
            })
            .send()
            .await?;
        assert_eq!(hb2.status(), StatusCode::OK);

        let bad_hb = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&loka_shared::runners::LeaseBeat {
                steer: false,
                delivered: Vec::new(),
                checkpoint: Some(loka_shared::runners::RunCheckpoint {
                    cli_session_id: Some("cli-hb-1".into()),
                    workspace_key: fx.workspace.clone(),
                    last_tool_seq: 10,
                    git_head: Some("not-a-hex-sha!".into()),
                    partial_output: None,
                    interrupted: false,
                }),
            })
            .send()
            .await?;
        assert_eq!(bad_hb.status(), StatusCode::BAD_REQUEST);

        let done_resp = client
            .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&ok_completion(&fx.workspace, "all done"))
            .send()
            .await?;
        assert_eq!(done_resp.status(), StatusCode::NO_CONTENT);

        let stale_cp = loka_shared::runners::RunCheckpoint {
            cli_session_id: Some("cli-stale".into()),
            workspace_key: fx.workspace.clone(),
            last_tool_seq: 99,
            git_head: Some("ffffffffffffffff".into()),
            partial_output: Some("should not overwrite".into()),
            interrupted: false,
        };
        let stale_hb = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&loka_shared::runners::LeaseBeat {
                steer: false,
                delivered: Vec::new(),
                checkpoint: Some(stale_cp),
            })
            .send()
            .await?;
        assert_eq!(stale_hb.status(), StatusCode::CONFLICT);
        let stored_after: Option<String> = sqlx::query_scalar("SELECT checkpoint FROM session_runs WHERE id = $1")
            .bind(fx.run_id)
            .fetch_one(state.db.pool())
            .await?;
        let parsed_after = loka_shared::runners::RunCheckpoint::parse(stored_after.as_deref().expect("checkpoint kept"))
            .expect("valid stored checkpoint");
        assert_eq!(parsed_after, second_cp, "stale heartbeat must never overwrite session_runs.checkpoint");

        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn wind_down_completion_preserves_checkpoint_and_resumes_cleanly_without_duplicate_events() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = test_state(&url).await?;
        let (fx, task_id) = setup_quest_fixture(&state).await?;
        let (base, server) = spawn_router(runner_router(state.clone(), fx.owner)).await?;
        let client = reqwest::Client::new();
        let auth = format!("Runner {}", fx.runner_token);

        let claimed_resp = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["task"] }))
            .send()
            .await?;
        assert_eq!(claimed_resp.status(), StatusCode::OK);
        let job: loka_shared::runners::RunnerJob = claimed_resp.json().await?;

        let cp = loka_shared::runners::RunCheckpoint {
            cli_session_id: Some("cli-wind-down-42".into()),
            workspace_key: fx.workspace.clone(),
            last_tool_seq: 4,
            git_head: Some("aabbccdd11223344".into()),
            partial_output: Some("Finished step 4 before wind-down".into()),
            interrupted: true,
        };
        let interrupted = RunnerCompletion {
            output: "Finished step 4 before wind-down".into(),
            session_id: Some("cli-wind-down-42".into()),
            cost_usd: 0.0,
            exit_code: 1,
            usage: RunnerUsage::default(),
            error: Some(loka_shared::runners::RUNNER_INTERRUPTED_ERROR.into()),
            workspace_key: fx.workspace.clone(),
            pr_url: None,
            pr_number: None,
            publish_pr_state: None,
            checked_pr_url: None,
            publish_pr_checked_at: None,
            checkpoint: Some(cp.encode()?),
            steered: Vec::new(),
            retryable: true,
            work_summary: None,
            context_sent: None,
            published_head: None,
            transcript_span: None,
            verify_result: None,
        };
        let first_done = client
            .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&interrupted)
            .send()
            .await?;
        assert_eq!(first_done.status(), StatusCode::NO_CONTENT);

        let replay_done = client
            .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&interrupted)
            .send()
            .await?;
        assert_eq!(replay_done.status(), StatusCode::OK);

        let (sess_cli, sess_status): (Option<String>, String) = sqlx::query_as(
            "SELECT cli_session_id, status FROM agent_sessions WHERE id = $1",
        )
        .bind(fx.session_id)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(sess_cli.as_deref(), Some("cli-wind-down-42"));
        assert_eq!(sess_status, "active");

        let task_status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1")
            .bind(task_id)
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(task_status, "in_progress");

        let (failed_events, retrying_events): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*) FILTER (WHERE type = 'run.failed'),
                    COUNT(*) FILTER (WHERE type = 'run.retrying')
             FROM world_events WHERE session_id = $1",
        )
        .bind(fx.session_id)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(failed_events, 0, "resumed wind-down must not emit a terminal run.failed event");
        assert_eq!(retrying_events, 1, "replayed wind-down completion must emit run.retrying once");

        let resumed_resp = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["task", "followup"] }))
            .send()
            .await?;
        assert_eq!(resumed_resp.status(), StatusCode::OK);
        let resumed_job: loka_shared::runners::RunnerJob = resumed_resp.json().await?;
        assert_eq!(resumed_job.kind, "followup");
        assert_eq!(resumed_job.cli_session_id.as_deref(), Some("cli-wind-down-42"));
        assert!(resumed_job.resume);
        assert!(!resumed_job.fork);
        assert_eq!(resumed_job.workspace.key, fx.workspace);
        assert!(resumed_job.prompt.contains("step 4"));
        assert!(resumed_job.prompt.contains("aabbccdd1122"));

        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn expire_stale_with_saved_checkpoint_recovers_bounded_times_then_fails_cleanly() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = test_state(&url).await?;
        let (fx, task_id) = setup_quest_fixture(&state).await?;
        let (base, server) = spawn_router(runner_router(state.clone(), fx.owner)).await?;
        let client = reqwest::Client::new();
        let auth = format!("Runner {}", fx.runner_token);
        let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());

        let max_recoveries = loka_shared::runners::MAX_CHECKPOINT_RECOVERIES as usize;
        for attempt in 0..=max_recoveries {
            let claimed_resp = client
                .post(format!("{base}/runners/{}/claim", fx.runner_id))
                .header(axum::http::header::AUTHORIZATION, &auth)
                .json(&json!({ "kinds": ["task", "followup"] }))
                .send()
                .await?;
            assert_eq!(claimed_resp.status(), StatusCode::OK, "attempt {attempt} should be claimable");
            let job: loka_shared::runners::RunnerJob = claimed_resp.json().await?;
            if attempt > 0 {
                assert_eq!(job.kind, "followup");
                assert_eq!(job.cli_session_id.as_deref(), Some("cli-crash-recovery-9"));
                assert!(job.resume);
                assert!(!job.fork);
            }

            let cp = loka_shared::runners::RunCheckpoint {
                cli_session_id: Some("cli-crash-recovery-9".into()),
                workspace_key: fx.workspace.clone(),
                last_tool_seq: (attempt as u64 + 1) * 3,
                git_head: Some("cafebabe12345678".into()),
                partial_output: Some(format!("progress on attempt {attempt}")),
                interrupted: false,
            };
            let hb = client
                .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
                .header(axum::http::header::AUTHORIZATION, &auth)
                .json(&loka_shared::runners::LeaseBeat {
                    steer: false,
                    delivered: Vec::new(),
                    checkpoint: Some(cp),
                })
                .send()
                .await?;
            assert_eq!(hb.status(), StatusCode::OK);

            sqlx::query("UPDATE world_runners SET last_seen_at = NOW() WHERE id = $1")
                .bind(fx.runner_id)
                .execute(state.db.pool())
                .await?;
            sqlx::query("UPDATE runner_leases SET expires_at = NOW() - INTERVAL '120 seconds' WHERE id = $1")
                .bind(job.lease_id)
                .execute(state.db.pool())
                .await?;
            let expired = state.runners.expire_stale().await?;
            assert!(expired.contains(&job.run_id));
            coordinator.handle_expired(&expired).await?;

            let saved_cli: Option<String> = sqlx::query_scalar(
                "SELECT cli_session_id FROM agent_sessions WHERE id = $1",
            )
            .bind(fx.session_id)
            .fetch_one(state.db.pool())
            .await?;
            assert_eq!(saved_cli.as_deref(), Some("cli-crash-recovery-9"));
        }

        let queued_after: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_runs WHERE session_id = $1 AND status = 'queued'",
        )
        .bind(fx.session_id)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(queued_after, 0, "crash loop must stop after MAX_CHECKPOINT_RECOVERIES");

        let recovery_runs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_runs WHERE session_id = $1 AND retry_cause = $2",
        )
        .bind(fx.session_id)
        .bind(loka_shared::runners::CHECKPOINT_RECOVERY_CAUSE)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(recovery_runs, loka_shared::runners::MAX_CHECKPOINT_RECOVERIES);

        let task_status: String = sqlx::query_scalar("SELECT status FROM agent_tasks WHERE id = $1")
            .bind(task_id)
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(task_status, "failed");

        let failed_events: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM world_events WHERE session_id = $1 AND type = 'run.failed'",
        )
        .bind(fx.session_id)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(failed_events, 1, "exhausted recovery must emit run.failed exactly once");

        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn repeated_update_pauses_resume_without_limit_and_completed_run_resets_recovery_budget() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = test_state(&url).await?;
        let (fx, task_id) = setup_quest_fixture(&state).await?;
        let (base, server) = spawn_router(runner_router(state.clone(), fx.owner)).await?;
        let client = reqwest::Client::new();
        let auth = format!("Runner {}", fx.runner_token);
        let coordinator = RunnerCoordinator::new(state.db.clone(), state.world.clone());

        for update_round in 0..3 {
            let claimed_resp = client
                .post(format!("{base}/runners/{}/claim", fx.runner_id))
                .header(axum::http::header::AUTHORIZATION, &auth)
                .json(&json!({ "kinds": ["task", "followup"] }))
                .send()
                .await?;
            assert_eq!(claimed_resp.status(), StatusCode::OK, "update round {update_round} must claim");
            let job: loka_shared::runners::RunnerJob = claimed_resp.json().await?;
            if update_round > 0 {
                assert_eq!(job.kind, "followup");
                assert_eq!(job.cli_session_id.as_deref(), Some("cli-update-chain"));
                assert!(job.resume);
                assert!(!job.fork);
            }

            let cp = loka_shared::runners::RunCheckpoint {
                cli_session_id: Some("cli-update-chain".into()),
                workspace_key: fx.workspace.clone(),
                last_tool_seq: update_round + 1,
                git_head: Some("1122334455667788".into()),
                partial_output: Some(format!("paused for update {update_round}")),
                interrupted: true,
            };
            let completion = RunnerCompletion {
                output: format!("paused for update {update_round}"),
                session_id: Some("cli-update-chain".into()),
                cost_usd: 0.0,
                exit_code: 1,
                usage: RunnerUsage::default(),
                error: Some(loka_shared::run_causes::UPDATE_PAUSE.into()),
                workspace_key: fx.workspace.clone(),
                pr_url: None,
                pr_number: None,
                publish_pr_state: None,
                checked_pr_url: None,
                publish_pr_checked_at: None,
                checkpoint: Some(cp.encode()?),
                steered: Vec::new(),
                retryable: true,
                work_summary: None,
                context_sent: None,
                published_head: None,
                transcript_span: None,
            verify_result: None,
            };
            let done = client
                .post(format!("{base}/runners/leases/{}/complete", job.lease_id))
                .header(axum::http::header::AUTHORIZATION, &auth)
                .json(&completion)
                .send()
                .await?;
            assert_eq!(done.status(), StatusCode::NO_CONTENT);
        }

        let (update_retries, cp_retries): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*) FILTER (WHERE retry_cause = 'update'),
                    COUNT(*) FILTER (WHERE retry_cause = $2)
             FROM session_runs WHERE session_id = $1",
        )
        .bind(fx.session_id)
        .bind(loka_shared::runners::CHECKPOINT_RECOVERY_CAUSE)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(update_retries, 3, "three consecutive update pauses must all resume");
        assert_eq!(cp_retries, 0, "update pauses must not consume checkpoint_recovery budget");

        let failed_events: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM world_events WHERE session_id = $1 AND type = 'run.failed'",
        )
        .bind(fx.session_id)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(failed_events, 0);

        let after_updates = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["task", "followup"] }))
            .send()
            .await?;
        assert_eq!(after_updates.status(), StatusCode::OK);
        let job: loka_shared::runners::RunnerJob = after_updates.json().await?;
        assert_eq!(job.cli_session_id.as_deref(), Some("cli-update-chain"));

        let cp = loka_shared::runners::RunCheckpoint {
            cli_session_id: Some("cli-update-chain".into()),
            workspace_key: fx.workspace.clone(),
            last_tool_seq: 10,
            git_head: Some("abcdef0123456789".into()),
            partial_output: Some("before first crash".into()),
            interrupted: false,
        };
        let hb = client
            .post(format!("{base}/runners/leases/{}/heartbeat", job.lease_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&loka_shared::runners::LeaseBeat {
                steer: false,
                delivered: Vec::new(),
                checkpoint: Some(cp),
            })
            .send()
            .await?;
        assert_eq!(hb.status(), StatusCode::OK);
        sqlx::query("UPDATE world_runners SET last_seen_at = NOW() WHERE id = $1")
            .bind(fx.runner_id)
            .execute(state.db.pool())
            .await?;
        sqlx::query("UPDATE runner_leases SET expires_at = NOW() - INTERVAL '120 seconds' WHERE id = $1")
            .bind(job.lease_id)
            .execute(state.db.pool())
            .await?;
        let expired = state.runners.expire_stale().await?;
        coordinator.handle_expired(&expired).await?;

        let recovered_resp = client
            .post(format!("{base}/runners/{}/claim", fx.runner_id))
            .header(axum::http::header::AUTHORIZATION, &auth)
            .json(&json!({ "kinds": ["task", "followup"] }))
            .send()
            .await?;
        assert_eq!(recovered_resp.status(), StatusCode::OK);
        let recovered_job: loka_shared::runners::RunnerJob = recovered_resp.json().await?;
        assert_eq!(recovered_job.cli_session_id.as_deref(), Some("cli-update-chain"));

        sqlx::query("UPDATE runner_leases SET status = 'completed', finished_at = NOW() WHERE id = $1")
            .bind(recovered_job.lease_id)
            .execute(state.db.pool())
            .await?;
        sqlx::query("UPDATE session_runs SET status = 'completed', output = 'step done', finished_at = NOW() WHERE id = $1")
            .bind(recovered_job.run_id)
            .execute(state.db.pool())
            .await?;

        let later = state
            .world
            .create_run(loka_shared::world::NewRun {
                session_id: fx.session_id,
                agent_id: fx.agent_id,
                task_id: Some(task_id),
                kind: "followup",
                prompt: "Continue later work",
                request: None,
                fork_from: None,
                status: "queued",
                timeout_secs: 600,
            })
            .await?;
        assert!(later.id != recovered_job.run_id);

        let max_recoveries = loka_shared::runners::MAX_CHECKPOINT_RECOVERIES as usize;
        for attempt in 0..max_recoveries {
            let next_claim = client
                .post(format!("{base}/runners/{}/claim", fx.runner_id))
                .header(axum::http::header::AUTHORIZATION, &auth)
                .json(&json!({ "kinds": ["followup"] }))
                .send()
                .await?;
            assert_eq!(next_claim.status(), StatusCode::OK, "post-completion crash {attempt} must recover");
            let later_job: loka_shared::runners::RunnerJob = next_claim.json().await?;
            let hb = client
                .post(format!("{base}/runners/leases/{}/heartbeat", later_job.lease_id))
                .header(axum::http::header::AUTHORIZATION, &auth)
                .json(&loka_shared::runners::LeaseBeat {
                    steer: false,
                    delivered: Vec::new(),
                    checkpoint: Some(loka_shared::runners::RunCheckpoint {
                        cli_session_id: Some("cli-update-chain".into()),
                        workspace_key: fx.workspace.clone(),
                        last_tool_seq: 20 + attempt as u64,
                        git_head: Some("abcdef0123456789".into()),
                        partial_output: None,
                        interrupted: false,
                    }),
                })
                .send()
                .await?;
            assert_eq!(hb.status(), StatusCode::OK);
            sqlx::query("UPDATE world_runners SET last_seen_at = NOW() WHERE id = $1")
                .bind(fx.runner_id)
                .execute(state.db.pool())
                .await?;
            sqlx::query("UPDATE runner_leases SET expires_at = NOW() - INTERVAL '120 seconds' WHERE id = $1")
                .bind(later_job.lease_id)
                .execute(state.db.pool())
                .await?;
            let expired = state.runners.expire_stale().await?;
            coordinator.handle_expired(&expired).await?;
        }

        let queued_now: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_runs WHERE session_id = $1 AND status = 'queued'",
        )
        .bind(fx.session_id)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(queued_now, 1, "completed run must reset consecutive recovery budget so full MAX_CHECKPOINT_RECOVERIES apply again");

        server.abort();
        Ok(())
    }
}
