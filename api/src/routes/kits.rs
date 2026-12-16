use axum::{
    extract::{Path, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use loka_shared::access::{Role, Viewer};
use loka_shared::kits::{self, InstallKitOptions, KitError, KitKind, PublicKitPreview, PublishKitRequest};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::AppState;

pub(crate) type ApiError = (StatusCode, Json<Value>);

pub(crate) fn refuse(status: StatusCode, message: &str) -> ApiError {
    (status, Json(json!({ "error": message })))
}

pub(crate) fn map_error(err: KitError) -> ApiError {
    match err {
        KitError::NotFound => refuse(StatusCode::NOT_FOUND, "Kit not found or no longer available."),
        KitError::Forbidden(msg) => refuse(StatusCode::FORBIDDEN, &msg),
        KitError::Invalid(msg) => refuse(StatusCode::BAD_REQUEST, &msg),
        KitError::SecretsDetected(report) => {
            let msg = format!(
                "Blocked publishing: found {} possible secret{}. Replace literal values with ${{secret:KEY}} before sharing.",
                report.findings_count,
                if report.findings_count == 1 { "" } else { "s" }
            );
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "error": msg,
                    "code": "secrets_detected",
                    "scan_report": report,
                })),
            )
        }
        KitError::TrustRequired { stdio_commands, schedule_actions } => {
            let code = if schedule_actions.is_empty() { "stdio_trust_required" } else { "trust_required" };
            (
                StatusCode::PRECONDITION_REQUIRED,
                Json(json!({
                    "error": "Review and explicitly trust the local commands and scheduled actions in this kit before installing.",
                    "code": code,
                    "stdio_commands": stdio_commands,
                    "schedule_actions": schedule_actions,
                })),
            )
        }
        KitError::Internal(err) => {
            tracing::error!(error = %err, "kit route failed");
            refuse(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong. Try again in a minute.")
        }
    }
}

fn public_response(body: Value) -> Response {
    let mut res = Json(body).into_response();
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-robots-tag", HeaderValue::from_static("noindex"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    res
}

pub async fn public_preview(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Response, ApiError> {
    if !kits::valid_token(&token) {
        return Err(refuse(StatusCode::NOT_FOUND, "Kit not found or no longer available."));
    }
    let preview = state
        .world
        .get_public_kit(&token)
        .await
        .map_err(|e| map_error(KitError::Internal(e)))?
        .ok_or_else(|| refuse(StatusCode::NOT_FOUND, "Kit not found or no longer available."))?;
    Ok(public_response(json!(preview)))
}

pub async fn list(State(state): State<AppState>, Extension(viewer): Extension<Viewer>) -> Result<Json<Value>, ApiError> {
    let Some(org) = viewer.org else {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    };
    let list = state
        .world
        .list_kits(viewer.user, org, viewer.role >= Role::Admin)
        .await
        .map_err(|e| map_error(KitError::Internal(e)))?;
    Ok(Json(json!({ "kits": list })))
}

#[derive(Deserialize)]
pub struct PublishBody {
    kind: String,
    agent_id: Option<Uuid>,
    team_id: Option<Uuid>,
    skill_id: Option<Uuid>,
    title: Option<String>,
    summary: Option<String>,
    expires_in_days: Option<i64>,
}

pub async fn publish(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<PublishBody>,
) -> Result<Json<Value>, ApiError> {
    let Some(org) = viewer.org else {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    };
    if viewer.role < Role::Write {
        return Err(refuse(StatusCode::FORBIDDEN, "Guests cannot publish kits."));
    }
    let kind = KitKind::parse(&body.kind).map_err(|e| refuse(StatusCode::BAD_REQUEST, &e.to_string()))?;
    let source_id = match kind {
        KitKind::Agent => body.agent_id.ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "agent_id is required for an agent kit."))?,
        KitKind::Team => body.team_id.ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "team_id is required for a team kit."))?,
        KitKind::Skill => body.skill_id.ok_or_else(|| refuse(StatusCode::BAD_REQUEST, "skill_id is required for a skill kit."))?,
    };
    let published = state
        .world
        .publish_kit(
            viewer.user,
            org,
            PublishKitRequest {
                kind,
                source_id,
                title: body.title,
                summary: body.summary,
                expires_in_days: body.expires_in_days,
            },
        )
        .await
        .map_err(map_error)?;
    Ok(Json(json!(published)))
}

#[derive(Deserialize)]
pub struct RepublishBody {
    title: Option<String>,
    summary: Option<String>,
    expires_in_days: Option<i64>,
}

pub async fn republish(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
    Json(body): Json<RepublishBody>,
) -> Result<Json<Value>, ApiError> {
    let Some(org) = viewer.org else {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    };
    if viewer.role < Role::Write {
        return Err(refuse(StatusCode::FORBIDDEN, "Guests cannot update kits."));
    }
    let updated = state
        .world
        .republish_kit(viewer.user, org, id, body.title, body.summary, body.expires_in_days)
        .await
        .map_err(map_error)?;
    Ok(Json(json!(updated)))
}

pub async fn revoke(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let Some(org) = viewer.org else {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    };
    if viewer.role < Role::Write {
        return Err(refuse(StatusCode::FORBIDDEN, "Guests cannot revoke kits."));
    }
    let kit = state
        .world
        .revoke_kit(viewer.user, org, viewer.role >= Role::Admin, id)
        .await
        .map_err(map_error)?;
    Ok(Json(json!({
        "kit": kit,
        "note": "Preview and new installs are now disabled. Already-installed copies stay untouched.",
    })))
}

#[derive(Deserialize, Default)]
pub struct InstallBody {
    #[serde(default)]
    trust_stdio_commands: bool,
    #[serde(default)]
    accepted_stdio_commands: Vec<String>,
    #[serde(default)]
    trust_schedule_actions: bool,
    #[serde(default)]
    accepted_schedule_actions: Vec<String>,
}

#[derive(Deserialize)]
pub struct PreviewRefBody {
    kit: String,
}

#[derive(Deserialize, Default)]
pub struct InstallRefBody {
    #[serde(default)]
    kit: Option<String>,
    #[serde(default)]
    snapshot: Option<PublicKitPreview>,
    #[serde(default)]
    trust_stdio_commands: bool,
    #[serde(default)]
    accepted_stdio_commands: Vec<String>,
    #[serde(default)]
    trust_schedule_actions: bool,
    #[serde(default)]
    accepted_schedule_actions: Vec<String>,
}

pub async fn preview_ref(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<PreviewRefBody>,
) -> Result<Json<Value>, ApiError> {
    if viewer.org.is_none() {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    }
    let resolved = state.world.resolve_public_kit(&body.kit).await.map_err(map_error)?;
    Ok(Json(json!(resolved)))
}

pub async fn install_ref(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<InstallRefBody>,
) -> Result<Json<Value>, ApiError> {
    let Some(org) = viewer.org else {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    };
    if viewer.role < Role::Write {
        return Err(refuse(StatusCode::FORBIDDEN, "Guests cannot install setups into this organization."));
    }
    let options = InstallKitOptions {
        trust_stdio_commands: body.trust_stdio_commands,
        accepted_stdio_commands: body.accepted_stdio_commands,
        trust_schedule_actions: body.trust_schedule_actions,
        accepted_schedule_actions: body.accepted_schedule_actions,
    };
    let result = if let Some(kit) = body.kit.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        state.world.install_kit_ref(viewer.user, org, kit, options).await.map_err(map_error)?
    } else if let Some(snapshot) = body.snapshot {
        state.world.install_kit_snapshot(viewer.user, org, snapshot, options).await.map_err(map_error)?
    } else {
        return Err(refuse(StatusCode::BAD_REQUEST, "Provide a setup link or a setup file."));
    };
    Ok(Json(json!(result)))
}

pub async fn install(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Path(token): Path<String>,
    body: Option<Json<InstallBody>>,
) -> Result<Json<Value>, ApiError> {
    let Some(org) = viewer.org else {
        return Err(refuse(StatusCode::FORBIDDEN, "Join an organization first."));
    };
    if viewer.role < Role::Write {
        return Err(refuse(StatusCode::FORBIDDEN, "Guests cannot install setups into this organization."));
    }
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let result = state
        .world
        .install_kit(
            viewer.user,
            org,
            &token,
            InstallKitOptions {
                trust_stdio_commands: body.trust_stdio_commands,
                accepted_stdio_commands: body.accepted_stdio_commands,
                trust_schedule_actions: body.trust_schedule_actions,
                accepted_schedule_actions: body.accepted_schedule_actions,
            },
        )
        .await
        .map_err(map_error)?;
    Ok(Json(json!(result)))
}
#[cfg(test)]
mod tests {
    use super::*;
    use loka_shared::kits::{ScanFinding, ScanReport, ScheduleActionInfo, StdioCommandInfo};

    #[test]
    fn error_mapping_returns_expected_statuses_and_codes() {
        let (status, Json(body)) = map_error(KitError::SecretsDetected(ScanReport {
            blocked: true,
            findings_count: 1,
            findings: vec![ScanFinding { location: "agents[ada].persona".into(), reason: "secret".into() }],
            stdio_commands: vec![],
            schedule_actions: vec![],
        }));
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["code"], "secrets_detected");

        let (status, Json(body)) = map_error(KitError::TrustRequired {
            stdio_commands: vec![StdioCommandInfo {
                server_name: "local".into(),
                command: "/bin/tool".into(),
                args: vec!["--serve".into()],
                display: "/bin/tool --serve".into(),
                known_stateless: false,
                needs_trust: true,
            }],
            schedule_actions: vec![],
        });
        assert_eq!(status, StatusCode::PRECONDITION_REQUIRED);
        assert_eq!(body["code"], "stdio_trust_required");
        assert_eq!(body["stdio_commands"][0]["display"], "/bin/tool --serve");

        let (status, Json(body)) = map_error(KitError::TrustRequired {
            stdio_commands: vec![],
            schedule_actions: vec![ScheduleActionInfo {
                schedule_name: "Disk check".into(),
                kind: "script".into(),
                command: Some("df -h /".into()),
                cwd: None,
                method: None,
                url: None,
                display: "df -h /".into(),
            }],
        });
        assert_eq!(status, StatusCode::PRECONDITION_REQUIRED);
        assert_eq!(body["code"], "trust_required");
        assert_eq!(body["schedule_actions"][0]["display"], "df -h /");

        assert_eq!(map_error(KitError::NotFound).0, StatusCode::NOT_FOUND);
        assert_eq!(map_error(KitError::Forbidden("no".into())).0, StatusCode::FORBIDDEN);
        assert_eq!(map_error(KitError::Invalid("bad".into())).0, StatusCode::BAD_REQUEST);
    }

    #[test]
    fn public_preview_response_sets_no_store_and_noindex_headers() {
        let res = public_response(json!({ "ok": true }));
        assert_eq!(res.headers().get(header::CACHE_CONTROL).and_then(|v| v.to_str().ok()), Some("no-store"));
        assert_eq!(res.headers().get("x-robots-tag").and_then(|v| v.to_str().ok()), Some("noindex"));
        assert_eq!(res.headers().get(header::REFERRER_POLICY).and_then(|v| v.to_str().ok()), Some("no-referrer"));
    }
}
