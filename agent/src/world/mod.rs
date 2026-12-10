mod feeds_tools;
mod items_tools;
pub(crate) mod kit;
pub mod mcp;
pub(crate) mod prompts;
mod loka_tools;
mod music_tools;
mod browser_tools;
mod tabs_tools;
mod connections_tools;
mod quests;
mod reports_tools;
mod canvas_tools;
mod practice_tools;
mod runs;
mod schedule;
mod teams_tools;
pub mod tool_catalog;
mod turn;
pub mod warm;
mod watch;

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use loka_shared::world::{
    AgentSession, WorldAgent, WorldStore, CHANNEL_INBOX, CHANNEL_RUNS, CHANNEL_SCHEDULES,
};
use sqlx::postgres::PgListener;
use tokio::sync::{Notify, Semaphore};
use tracing::{error, info, warn};
use uuid::Uuid;
use crate::config::Config;
use crate::db::Database;

const SWEEP_EVERY: Duration = Duration::from_secs(60);
const AGENT_CLAIM_STALE_SECS: i64 = 600;
const RUN_HEARTBEAT_STALE_SECS: i64 = 300;

pub struct Ctx {
    pub config: Config,
    pub db: Database,
    pub store: WorldStore,
    pub worker: String,
    pub owner: String,
    pub max_review_rounds: i32,
    pub reviews_enabled: bool,
    pub warm: Arc<warm::Pool>,
    pub(crate) bus: Arc<Bus>,
}

#[derive(Default)]
pub(crate) struct Bus {
    inbox: Notify,
    pub(crate) runs: Notify,
    schedules: Notify,
    feeds: Arc<Notify>,
}

impl Bus {
    fn wake_all(&self) {
        self.inbox.notify_waiters();
        self.runs.notify_waiters();
        self.schedules.notify_waiters();
        self.feeds.notify_waiters();
    }
}

pub async fn run(
    config: Config,
    db: Database,
    shutdown: Arc<AtomicBool>,
    shutdown_notify: Arc<Notify>,
) -> Result<()> {
    let store = WorldStore::new(db.pool().clone());
    let worker = format!(
        "{}-{}-{}",
        hostname::get().map(|h| h.to_string_lossy().to_string()).unwrap_or_default(),
        std::process::id(),
        &uuid::Uuid::new_v4().to_string()[..8]
    );
    let budget = crate::resources::Budget::detect();
    let inbox_slots = budget.chat_slots;
    let run_total = budget.work_slots;
    let bus = Arc::new(Bus::default());
    let ctx = Arc::new(Ctx {
        max_review_rounds: env_num("WORLD_MAX_REVIEW_ROUNDS", 1) as i32,
        reviews_enabled: std::env::var("WORLD_REVIEWS").map(|v| v != "off").unwrap_or(true),
        owner: std::env::var("WORLD_OWNER_NAME").unwrap_or_else(|_| "the team".to_string()),
        warm: warm::Pool::new(budget.warm_sessions),
        bus: bus.clone(),
        config,
        db,
        store,
        worker,
    });
    info!(worker = %ctx.worker, "Loka runtime starting");
    loka_shared::pricing::spawn_refresh();
    if crate::mcp_hub::enabled() {
        let mut socket = ctx.config.workspaces_dir.join(".mcp-hub.sock");
        if socket.as_os_str().len() > 100 {
            socket = std::env::temp_dir().join(format!("world-mcp-hub-{}.sock", std::process::id()));
        }
        crate::mcp_hub::start(socket).await?;
    }
    if crate::key_proxy::enabled() {
        crate::key_proxy::start().await?;
    }
    if crate::cmd_hub::enabled() {
        let mut socket = ctx.config.workspaces_dir.join(".cmd-hub.sock");
        if socket.as_os_str().len() > 100 {
            socket = std::env::temp_dir().join(format!("world-cmd-hub-{}.sock", std::process::id()));
        }
        crate::cmd_hub::start(socket, ctx.config.workspaces_dir.join(".cmd-hub")).await?;
    }

    tokio::spawn(listen(ctx.config.database_url.clone(), bus.clone()));

    let run_slots = Arc::new(Semaphore::new(run_total));

    let mut handles = Vec::new();
    for _ in 0..inbox_slots {
        handles.push(tokio::spawn(inbox_loop(ctx.clone(), bus.clone(), shutdown.clone())));
    }
    handles.push(tokio::spawn(run_loop(ctx.clone(), bus.clone(), run_slots.clone(), shutdown.clone())));
    handles.push(tokio::spawn(schedule::run(ctx.clone(), bus.clone(), shutdown.clone())));
    handles.push(tokio::spawn(loka_shared::feeds::poll_loop(ctx.store.clone(), bus.feeds.clone())));
    handles.push(tokio::spawn(loka_shared::connections::refresh_loop(ctx.store.clone(), bus.feeds.clone())));
    handles.push(tokio::spawn(ctx.warm.clone().reap_loop()));
    handles.push(tokio::spawn(sweep_loop(ctx.clone(), bus.clone(), shutdown.clone())));
    handles.push(tokio::spawn(carry_on_loop(ctx.clone(), bus.clone(), shutdown.clone())));

    while !shutdown.load(Ordering::SeqCst) {
        shutdown_notify.notified().await;
    }
    info!("Loka runtime draining");
    bus.wake_all();
    let total = run_total as u32;
    let _ = tokio::time::timeout(Duration::from_secs(600), run_slots.acquire_many(total)).await;
    for h in handles {
        h.abort();
    }
    ctx.warm.clear();
    Ok(())
}

async fn listen(database_url: String, bus: Arc<Bus>) {
    let options = match database_url.parse::<sqlx::postgres::PgConnectOptions>() {
        Ok(options) => options.application_name(loka_shared::runners::WORLD_WORKER_APP),
        Err(e) => {
            error!(error = %e, "Invalid DATABASE_URL for the notification listener");
            return;
        }
    };
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect_lazy_with(options);
    loop {
        match PgListener::connect_with(&pool).await {
            Ok(mut listener) => {
                if let Err(e) = listener
                    .listen_all([CHANNEL_INBOX, CHANNEL_RUNS, CHANNEL_SCHEDULES])
                    .await
                {
                    error!(error = %e, "LISTEN failed");
                } else {
                    info!("Listening for world notifications");
                    bus.wake_all();
                    loop {
                        match listener.recv().await {
                            Ok(n) => match n.channel() {
                                CHANNEL_INBOX => bus.inbox.notify_waiters(),
                                CHANNEL_RUNS => bus.runs.notify_waiters(),
                                CHANNEL_SCHEDULES => {
                                    bus.schedules.notify_waiters();
                                    bus.feeds.notify_waiters();
                                }
                                _ => {}
                            },
                            Err(e) => {
                                warn!(error = %e, "Notification stream dropped, reconnecting");
                                bus.wake_all();
                                break;
                            }
                        }
                    }
                }
            }
            Err(e) => error!(error = %e, "Failed to connect notification listener"),
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

async fn inbox_loop(ctx: Arc<Ctx>, bus: Arc<Bus>, shutdown: Arc<AtomicBool>) {
    while !shutdown.load(Ordering::SeqCst) {
        let notified = bus.inbox.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        match ctx.store.claim_agent_inbox(&ctx.worker).await {
            Ok(Some(agent_id)) => {
                let span = tracing::info_span!("turn", agent = %agent_id);
                if let Err(e) = tracing::Instrument::instrument(turn::process(&ctx, agent_id), span).await {
                    error!(agent = %agent_id, error = %e, "Agent turn failed");
                    tokio::time::sleep(Duration::from_secs(10)).await;
                }
                if let Err(e) = ctx.store.release_agent_inbox(agent_id, &ctx.worker).await {
                    error!(agent = %agent_id, error = %e, "Failed to release agent claim");
                }
                if let Err(e) = loka_shared::runners::RunnerStore::new(ctx.store.pool().clone())
                    .apply_pending_move(agent_id)
                    .await
                {
                    error!(agent = %agent_id, error = %e, "Failed to apply pending device move");
                }
            }
            Ok(None) => {
                let wait = match ctx.store.inbox_settle_secs(None, true).await {
                    Ok(Some(secs)) => SWEEP_EVERY.min(Duration::from_secs_f64(secs + 0.25)),
                    _ => SWEEP_EVERY,
                };
                let _ = tokio::time::timeout(wait, notified).await;
            }
            Err(e) => {
                error!(error = %e, "Inbox claim failed");
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        }
    }
}

async fn run_loop(ctx: Arc<Ctx>, bus: Arc<Bus>, slots: Arc<Semaphore>, shutdown: Arc<AtomicBool>) {
    while !shutdown.load(Ordering::SeqCst) {
        let Ok(permit) = slots.clone().acquire_owned().await else {
            return;
        };
        let notified = bus.runs.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        match ctx.store.claim_queued_run(&ctx.worker).await {
            Ok(Some(run)) => {
                let ctx = ctx.clone();
                let bus = bus.clone();
                let span = tracing::info_span!("run", run = %run.id, agent = %run.agent_id, kind = %run.kind);
                tokio::spawn(tracing::Instrument::instrument(async move {
                    let run_id = run.id;
                    if let Err(e) = runs::execute(&ctx, run).await {
                        error!(run = %run_id, error = %e, "Run handling failed");
                    }
                    drop(permit);
                    bus.runs.notify_waiters();
                }, span));
            }
            Ok(None) => {
                drop(permit);
                let _ = tokio::time::timeout(SWEEP_EVERY, notified).await;
            }
            Err(e) => {
                drop(permit);
                error!(error = %e, "Run claim failed");
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        }
    }
}

async fn carry_on_loop(ctx: Arc<Ctx>, bus: Arc<Bus>, shutdown: Arc<AtomicBool>) {
    while !shutdown.load(Ordering::SeqCst) {
        let notified = bus.runs.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Err(e) = runs::carry_on_withdrawn(&ctx).await {
            error!(error = %e, "Carrying on work behind withdrawn follow-ups failed");
        }
        let _ = tokio::time::timeout(SWEEP_EVERY, notified).await;
    }
}

async fn sweep_loop(ctx: Arc<Ctx>, bus: Arc<Bus>, shutdown: Arc<AtomicBool>) {
    let mut last_prune = std::time::Instant::now() - std::time::Duration::from_secs(3600);
    while !shutdown.load(Ordering::SeqCst) {
        tokio::time::sleep(SWEEP_EVERY).await;
        match ctx
            .store
            .sweep_stale(AGENT_CLAIM_STALE_SECS, RUN_HEARTBEAT_STALE_SECS)
            .await
        {
            Ok(lost) => {
                for run in lost {
                    warn!(run = %run.id, kind = %run.kind, "Run lost its worker");
                    if run.kind == "turn" {
                        let _ = ctx.store.settle_wake_for_run(run.id).await;
                        continue;
                    }
                    if let Err(e) = runs::fail_stale(
                        &ctx,
                        &run,
                        "the worker running this session stopped responding",
                    )
                    .await
                    {
                        error!(error = %e, "Failed to handle lost run");
                    }
                }
            }
            Err(e) => error!(error = %e, "Sweep failed"),
        }
        if last_prune.elapsed() >= std::time::Duration::from_secs(3600) {
            last_prune = std::time::Instant::now();
            if let Err(e) = ctx.store.prune_ledgers(loka_shared::ledgers::LEDGER_RETENTION_DAYS).await {
                error!(error = %e, "Ledger pruning failed");
            }
        }
        if let Err(e) = loka_shared::runners::RunnerStore::new(ctx.store.pool().clone())
            .apply_pending_moves()
            .await
        {
            error!(error = %e, "Pending device moves failed");
        }
        if !ctx.config.github_token.is_empty() {
            watch::check_due(&ctx).await;
        }
        bus.inbox.notify_waiters();
        bus.runs.notify_waiters();
    }
}

pub fn agent_home_dir(workspaces_dir: &Path, agent_id: Uuid) -> PathBuf {
    workspaces_dir.join("agents").join(agent_id.to_string())
}

pub fn agent_home(ctx: &Ctx, agent_id: Uuid) -> PathBuf {
    agent_home_dir(&ctx.config.workspaces_dir, agent_id)
}

pub fn legacy_agent_home_dir(workspaces_dir: &Path, slug: &str) -> Option<PathBuf> {
    if slug.is_empty() {
        return None;
    }
    let mut parts = Path::new(slug).components();
    match (parts.next(), parts.next()) {
        (Some(Component::Normal(part)), None) if part == OsStr::new(slug) => Some(workspaces_dir.join("agents").join(part)),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct LegacyHomePolicy {
    pub unambiguous_owner: bool,
    pub session_has_cli_id: bool,
    pub session_points_to_legacy: bool,
    pub agent_has_live_legacy_cli_session: bool,
}

pub async fn resolve_session_home_dir(
    workspaces_dir: &Path,
    agent_id: Uuid,
    slug: &str,
    policy: LegacyHomePolicy,
) -> Result<(PathBuf, bool)> {
    let target = agent_home_dir(workspaces_dir, agent_id);
    let legacy = legacy_agent_home_dir(workspaces_dir, slug).filter(|path| *path != target);
    let legacy_is_real_dir = match &legacy {
        Some(path) => tokio::fs::symlink_metadata(path)
            .await
            .is_ok_and(|meta| meta.file_type().is_dir()),
        None => false,
    };
    if policy.session_has_cli_id && policy.session_points_to_legacy && policy.unambiguous_owner && legacy_is_real_dir {
        return Ok((legacy.expect("legacy exists"), false));
    }
    if tokio::fs::symlink_metadata(&target).await.is_ok() {
        return Ok((target, false));
    }
    if policy.unambiguous_owner && !policy.agent_has_live_legacy_cli_session && legacy_is_real_dir {
        let legacy_path = legacy.expect("legacy exists");
        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        match tokio::fs::rename(&legacy_path, &target).await {
            Ok(()) => return Ok((target, true)),
            Err(_) if tokio::fs::symlink_metadata(&target).await.is_ok() => return Ok((target, false)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                warn!(
                    error = %e,
                    agent_id = %agent_id,
                    legacy = %legacy_path.display(),
                    target = %target.display(),
                    "Could not move legacy agent home directory"
                );
            }
        }
    }
    tokio::fs::create_dir_all(&target).await?;
    Ok((target, false))
}

pub async fn session_home(ctx: &Ctx, agent: &WorldAgent, session: &AgentSession) -> Result<PathBuf> {
    let target = agent_home(ctx, agent.id);
    let legacy = legacy_agent_home_dir(&ctx.config.workspaces_dir, &agent.slug).filter(|path| *path != target);
    let legacy_str = legacy.as_ref().map(|path| path.to_string_lossy().to_string());
    let session_has_cli_id = session.cli_session_id.is_some();
    let session_points_to_legacy = legacy_str
        .as_deref()
        .is_some_and(|legacy_dir| session.working_dir.as_deref().is_none_or(|dir| dir == legacy_dir));
    let legacy_is_real_dir = match &legacy {
        Some(path) => tokio::fs::symlink_metadata(path)
            .await
            .is_ok_and(|meta| meta.file_type().is_dir()),
        None => false,
    };
    if !legacy_is_real_dir {
        tokio::fs::create_dir_all(&target).await?;
        return Ok(target);
    }
    let legacy_dir = legacy_str.as_deref().expect("legacy exists");
    let unambiguous_owner = ctx
        .store
        .can_adopt_legacy_home(agent.id, &agent.slug, legacy_dir)
        .await
        .unwrap_or(false);
    let agent_has_live_legacy_cli_session = if session_has_cli_id && session_points_to_legacy {
        true
    } else if unambiguous_owner {
        ctx.store
            .has_live_legacy_cli_session(agent.id, legacy_dir)
            .await
            .unwrap_or(true)
    } else {
        false
    };
    let (path, moved) = resolve_session_home_dir(
        &ctx.config.workspaces_dir,
        agent.id,
        &agent.slug,
        LegacyHomePolicy {
            unambiguous_owner,
            session_has_cli_id,
            session_points_to_legacy,
            agent_has_live_legacy_cli_session,
        },
    )
    .await?;
    if moved {
        let target_str = path.to_string_lossy().to_string();
        if let Err(e) = ctx.store.rewrite_session_working_dir(agent.id, legacy_dir, &target_str).await {
            warn!(error = %e, agent_id = %agent.id, "Could not update session working_dir after home migration");
        }
    }
    Ok(path)
}

pub async fn ensure_agent_home(ctx: &Ctx, agent: &WorldAgent) -> Result<PathBuf> {
    let target = agent_home(ctx, agent.id);
    if tokio::fs::symlink_metadata(&target).await.is_ok() {
        return Ok(target);
    }
    if let Some(legacy) = legacy_agent_home_dir(&ctx.config.workspaces_dir, &agent.slug).filter(|path| *path != target) {
        if tokio::fs::symlink_metadata(&legacy)
            .await
            .is_ok_and(|meta| meta.file_type().is_dir())
        {
            let legacy_str = legacy.to_string_lossy().to_string();
            let unambiguous_owner = ctx
                .store
                .can_adopt_legacy_home(agent.id, &agent.slug, &legacy_str)
                .await
                .unwrap_or(false);
            let agent_has_live_legacy_cli_session = if unambiguous_owner {
                ctx.store
                    .has_live_legacy_cli_session(agent.id, &legacy_str)
                    .await
                    .unwrap_or(true)
            } else {
                false
            };
            let (path, moved) = resolve_session_home_dir(
                &ctx.config.workspaces_dir,
                agent.id,
                &agent.slug,
                LegacyHomePolicy {
                    unambiguous_owner,
                    session_has_cli_id: false,
                    session_points_to_legacy: false,
                    agent_has_live_legacy_cli_session,
                },
            )
            .await?;
            if moved {
                let target_str = path.to_string_lossy().to_string();
                if let Err(e) = ctx.store.rewrite_session_working_dir(agent.id, &legacy_str, &target_str).await {
                    warn!(error = %e, agent_id = %agent.id, "Could not update main session working_dir after home migration");
                }
            }
            return Ok(path);
        }
    }
    tokio::fs::create_dir_all(&target).await?;
    Ok(target)
}
fn env_num(key: &str, default: usize) -> usize {
    std::env::var(key)
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v: &usize| *v > 0)
        .unwrap_or(default)
}

#[cfg(test)]
mod home_tests {
    use super::{agent_home_dir, legacy_agent_home_dir, resolve_session_home_dir, LegacyHomePolicy};
    use uuid::Uuid;

    #[tokio::test]
    async fn live_cli_session_keeps_unambiguous_legacy_home_while_other_org_gets_uuid_home() {
        let root = std::env::temp_dir().join(format!("loka-home-live-test-{}", Uuid::new_v4()));
        let agent_a = Uuid::new_v4();
        let agent_b = Uuid::new_v4();
        let legacy = legacy_agent_home_dir(&root, "abhi").expect("valid slug");
        tokio::fs::create_dir_all(&legacy).await.unwrap();
        tokio::fs::write(legacy.join("secret.txt"), "org-a-only").await.unwrap();
        tokio::fs::create_dir_all(agent_home_dir(&root, agent_a)).await.unwrap();

        let (home_a_live, moved_a_live) = resolve_session_home_dir(
            &root,
            agent_a,
            "abhi",
            LegacyHomePolicy {
                unambiguous_owner: true,
                session_has_cli_id: true,
                session_points_to_legacy: true,
                agent_has_live_legacy_cli_session: true,
            },
        )
        .await
        .unwrap();
        assert!(!moved_a_live);
        assert_eq!(home_a_live, legacy, "live CLI session keeps its legacy cwd so resume succeeds");
        assert!(legacy.join("secret.txt").exists());

        let (home_b, moved_b) = resolve_session_home_dir(
            &root,
            agent_b,
            "abhi",
            LegacyHomePolicy {
                unambiguous_owner: false,
                session_has_cli_id: false,
                session_points_to_legacy: false,
                agent_has_live_legacy_cli_session: false,
            },
        )
        .await
        .unwrap();
        assert!(!moved_b);
        assert_eq!(home_b, agent_home_dir(&root, agent_b));
        assert_ne!(home_b, home_a_live);
        assert!(!home_b.join("secret.txt").exists(), "other org never sees legacy files");

        let (home_b_even_with_cli, moved_b_cli) = resolve_session_home_dir(
            &root,
            agent_b,
            "abhi",
            LegacyHomePolicy {
                unambiguous_owner: false,
                session_has_cli_id: true,
                session_points_to_legacy: true,
                agent_has_live_legacy_cli_session: false,
            },
        )
        .await
        .unwrap();
        assert!(!moved_b_cli);
        assert_eq!(home_b_even_with_cli, agent_home_dir(&root, agent_b));

        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[tokio::test]
    async fn fresh_session_waits_until_live_legacy_cli_session_ends_then_migrates_to_uuid() {
        let root = std::env::temp_dir().join(format!("loka-home-migrate-test-{}", Uuid::new_v4()));
        let agent_a = Uuid::new_v4();
        let legacy = legacy_agent_home_dir(&root, "abhi").expect("valid slug");
        tokio::fs::create_dir_all(&legacy).await.unwrap();
        tokio::fs::write(legacy.join("secret.txt"), "org-a-only").await.unwrap();

        let (fresh_while_live, moved_while_live) = resolve_session_home_dir(
            &root,
            agent_a,
            "abhi",
            LegacyHomePolicy {
                unambiguous_owner: true,
                session_has_cli_id: false,
                session_points_to_legacy: false,
                agent_has_live_legacy_cli_session: true,
            },
        )
        .await
        .unwrap();
        assert!(!moved_while_live);
        assert_eq!(fresh_while_live, agent_home_dir(&root, agent_a));
        assert!(legacy.join("secret.txt").exists(), "must not move legacy dir while a live CLI session still uses it");

        let _ = tokio::fs::remove_dir_all(&fresh_while_live).await;
        let (after_reset, moved_after_reset) = resolve_session_home_dir(
            &root,
            agent_a,
            "abhi",
            LegacyHomePolicy {
                unambiguous_owner: true,
                session_has_cli_id: false,
                session_points_to_legacy: true,
                agent_has_live_legacy_cli_session: false,
            },
        )
        .await
        .unwrap();
        assert!(moved_after_reset);
        assert_eq!(after_reset, agent_home_dir(&root, agent_a));
        assert_eq!(tokio::fs::read_to_string(after_reset.join("secret.txt")).await.unwrap(), "org-a-only");
        assert!(!legacy.exists());

        assert!(legacy_agent_home_dir(&root, "../escape").is_none());
        assert!(legacy_agent_home_dir(&root, "a/b").is_none());
        assert!(legacy_agent_home_dir(&root, "").is_none());

        let _ = tokio::fs::remove_dir_all(&root).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn legacy_symlink_is_never_kept_or_adopted() {
        let root = std::env::temp_dir().join(format!("loka-symlink-test-{}", Uuid::new_v4()));
        let outside = root.join("outside");
        tokio::fs::create_dir_all(&outside).await.unwrap();
        tokio::fs::write(outside.join("leak.txt"), "do-not-move").await.unwrap();
        let agents_dir = root.join("agents");
        tokio::fs::create_dir_all(&agents_dir).await.unwrap();
        std::os::unix::fs::symlink(&outside, agents_dir.join("abhi")).unwrap();

        let agent_id = Uuid::new_v4();
        let (home_live, moved_live) = resolve_session_home_dir(
            &root,
            agent_id,
            "abhi",
            LegacyHomePolicy {
                unambiguous_owner: true,
                session_has_cli_id: true,
                session_points_to_legacy: true,
                agent_has_live_legacy_cli_session: true,
            },
        )
        .await
        .unwrap();
        assert!(!moved_live);
        assert_eq!(home_live, agent_home_dir(&root, agent_id));
        assert!(!home_live.join("leak.txt").exists());
        assert!(outside.join("leak.txt").exists());

        let _ = tokio::fs::remove_dir_all(&root).await;
    }
}
