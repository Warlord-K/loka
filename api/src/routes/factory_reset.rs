use axum::{extract::State, http::StatusCode, Extension, Json};
use loka_shared::access::Viewer;
use loka_shared::factory_reset::{FactoryResetRefusal, CONFIRM_WORD};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::AppState;

type ApiError = (StatusCode, Json<Value>);

fn coded(status: StatusCode, code: &str, message: &str) -> ApiError {
    (status, Json(json!({ "error": message, "code": code })))
}

#[derive(Deserialize)]
struct FactoryResetRequest {
    confirm: String,
    #[serde(default)]
    wipe_connections_and_keys: bool,
}

pub fn parse_factory_reset(body: &[u8]) -> Option<bool> {
    let parsed: FactoryResetRequest = serde_json::from_slice(body).ok()?;
    (parsed.confirm == CONFIRM_WORD).then_some(parsed.wipe_connections_and_keys)
}

pub async fn factory_reset(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    body: axum::body::Bytes,
) -> Result<Json<Value>, ApiError> {
    let confirm_required = || coded(StatusCode::BAD_REQUEST, "confirm_required", "Send {\"confirm\": \"RESET\"} to factory reset this workspace.");
    let Some(wipe_connections_and_keys) = parse_factory_reset(&body) else {
        return Err(confirm_required());
    };
    let Some(org) = viewer.org else {
        return Err(coded(StatusCode::FORBIDDEN, "org_required", "Finish setting up Loka first."));
    };
    let outcome = match state.world.factory_reset(viewer.user, org, CONFIRM_WORD, wipe_connections_and_keys).await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(FactoryResetRefusal::InvalidConfirm)) => return Err(confirm_required()),
        Ok(Err(FactoryResetRefusal::NotFound | FactoryResetRefusal::Unverified)) => {
            return Err(coded(StatusCode::UNAUTHORIZED, "not_signed_in", "Loka could not find your profile."))
        }
        Ok(Err(FactoryResetRefusal::NotOwner)) => {
            return Err(coded(StatusCode::FORBIDDEN, "owner_required", "Only the workspace owner can run a factory reset."))
        }
        Err(error) => {
            tracing::error!(%error, "factory reset failed");
            return Err(coded(StatusCode::INTERNAL_SERVER_ERROR, "reset_failed", "Could not reset this workspace. Try again."));
        }
    };
    crate::routes::world::clear_upload_access_cache();
    crate::routes::runners::finish_stopped(&state, &outcome.stopped).await;
    if !outcome.oauth_tokens_to_revoke.is_empty() {
        loka_shared::connections::spawn_google_token_revocation(outcome.oauth_tokens_to_revoke);
    }
    tracing::info!(
        org = %outcome.org_id,
        agents_removed = outcome.agents_removed,
        runs_stopped = outcome.runs_stopped,
        wipe_connections_and_keys = outcome.wipe_connections_and_keys,
        "workspace factory reset completed"
    );
    Ok(Json(json!({
        "reset": true,
        "org_id": outcome.org_id,
        "agents_removed": outcome.agents_removed,
        "runs_stopped": outcome.runs_stopped,
        "wipe_connections_and_keys": outcome.wipe_connections_and_keys,
    })))
}

#[cfg(test)]
mod tests {
    #[test]
    fn factory_reset_needs_the_confirm_word() {
        assert_eq!(super::parse_factory_reset(br#"{"confirm":"RESET"}"#), Some(false));
        assert_eq!(super::parse_factory_reset(br#"{"confirm":"RESET","wipe_connections_and_keys":true}"#), Some(true));
        assert_eq!(super::parse_factory_reset(br#"{"confirm":"reset"}"#), None);
        assert_eq!(super::parse_factory_reset(b"{}"), None);
    }
}
