use std::convert::Infallible;
use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse,
    },
    Extension, Json,
};
use chrono::{DateTime, Utc};
use loka_shared::world::{
    AgentMessage, AgentSchedule, AgentSession, AgentUpdate, AgentView, HandleRename, McpServerEntry, RunEvent, SessionBrief, NewAgent, NewEvent, NewMessage, RenameHandleError, RetryRunError, Rewound, RuleTargets, SessionRunView, SkillEntry, WorldRule, SessionRun, WorldAgent, WorldEvent,
};
use loka_shared::links::LinkedMessage;
use loka_shared::quests::{ClarificationAnswer, ClarificationReply, PlanAnswer};
use loka_shared::runners::{AgentMove, HandoffRunnerError};
use loka_shared::milestones::{Milestone, MilestoneStore, NewMilestone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::{error, warn};
use uuid::Uuid;

use crate::auth::UserId;
use loka_shared::access::{self, Role, Viewer};
use loka_shared::environment::secret_reference_names;
use crate::AppState;


mod agents;
mod uploads;
mod messages;
mod sessions;
mod schedules;
mod stream;
mod rules;
mod kit;
mod notifications;
mod channels;
mod profile;
mod quests;
mod needs_input;
#[cfg(test)]
#[path = "tests/stream_and_routes.rs"]
mod stream_and_routes_tests;
#[cfg(test)]
#[path = "tests/messages_and_tasks.rs"]
mod messages_and_tasks_tests;
#[cfg(test)]
use messages_and_tasks_tests::message_task_tests;

pub use agents::*;
pub use uploads::*;
pub use messages::*;
pub use sessions::*;
pub use schedules::*;
pub use stream::*;
pub use rules::*;
pub use kit::*;
pub use notifications::*;
pub use channels::*;
pub use profile::*;
pub use quests::*;
pub use needs_input::*;
pub(crate) fn internal(e: anyhow::Error) -> StatusCode {
    error!(error = %e, "world route failed");
    if disk_full(&e) {
        return StatusCode::INSUFFICIENT_STORAGE;
    }
    StatusCode::INTERNAL_SERVER_ERROR
}

fn disk_full(e: &anyhow::Error) -> bool {
    e.chain().any(|cause| {
        if let Some(sqlx::Error::Database(db)) = cause.downcast_ref::<sqlx::Error>() {
            if db.code().as_deref() == Some("53100") {
                return true;
            }
        }
        if let Some(io) = cause.downcast_ref::<std::io::Error>() {
            if io.raw_os_error() == Some(28) || io.kind() == std::io::ErrorKind::StorageFull {
                return true;
            }
        }
        let text = cause.to_string().to_ascii_lowercase();
        text.contains("no space left on device") || text.contains("could not extend file")
    })
}

async fn view(state: &AppState, agent: WorldAgent) -> Result<AgentView, StatusCode> {
    let (cost, switch) = tokio::try_join!(state.world.agent_cost(agent.id), state.runners.in_place_switch(agent.id)).map_err(internal)?;
    Ok(agent_view(agent, cost, switch))
}

fn agent_view(
    agent: WorldAgent,
    (cost_usd, tokens, measured_input_tokens, measured_cached_input_tokens): (f64, i64, Option<i64>, Option<i64>),
    switch: Option<(String, String)>,
) -> AgentView {
    let pending_switch = switch.map(|(cli, model)| json!({ "cli": cli, "model": model }));
    AgentView { agent, cost_usd, tokens, measured_input_tokens, measured_cached_input_tokens, pending_switch }
}

pub(crate) async fn load(state: &AppState, id: Uuid) -> Result<WorldAgent, StatusCode> {
    state.world.get_agent(id).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)
}

fn slugify(name: &str) -> String {
    let mut out = String::new();
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "agent".to_string()
    } else {
        out
    }
}
