use std::collections::HashSet;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use loka_shared::context::SentContext;
use loka_shared::guests::in_thread;
use loka_shared::models::AgentTask;
use loka_shared::world::{
    clarification_continuation_task, AgentSession, InboxItem, NewEvent, NewMessage, NewRun, NewSession, ReviewerChoice, Rewind,
    RunOutcome, WorldAgent,
};
use serde_json::{json, Value};
use tracing::{info, warn};
use uuid::Uuid;

use super::prompts::{self, Action};
use super::{runs, Ctx};
use crate::cli::{self, CliOptions};

const TURN_BATCH: i64 = 20;
const TURN_MAX_TURNS: u32 = 8;
const TURN_TIMEOUT: Duration = Duration::from_secs(600);
const RUN_HEARTBEAT_EVERY: Duration = Duration::from_secs(30);
const PROGRESS_THROTTLE: Duration = Duration::from_millis(1500);

struct RunHeartbeat(tokio::task::JoinHandle<()>);

impl Drop for RunHeartbeat {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn spawn_run_heartbeat(store: loka_shared::world::WorldStore, run_id: Uuid) -> RunHeartbeat {
    RunHeartbeat(tokio::spawn(async move {
        loop {
            tokio::time::sleep(RUN_HEARTBEAT_EVERY).await;
            let _ = store.heartbeat_run(run_id).await;
        }
    }))
}

#[derive(Debug)]
struct StartedOver(String);
impl std::fmt::Display for StartedOver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for StartedOver {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TurnSettlement {
    Applied,
    Lost,
}

pub async fn process(ctx: &Ctx, agent_id: Uuid) -> Result<()> {
    let agent = ctx
        .store
        .get_agent(agent_id)
        .await?
        .ok_or_else(|| anyhow!("agent {agent_id} missing"))?;
    if let Err(e) = ctx.store.dispatch_guest_inbox(agent_id).await {
        warn!(agent = %agent.slug, error = %e, "Could not hand guest messages to an aside");
    }
    loop {
        if !ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
            return Ok(());
        }
        let items = ctx.store.take_pending_inbox(agent_id, TURN_BATCH).await?;
        if items.is_empty() {
            break;
        }
        let (reset, rest) = loka_shared::world::partition_reset_items(items);
        let (compact_items, rest) = loka_shared::context::partition_compact_items(rest);
        if !reset.is_empty() {
            reset_context(ctx, &agent, &reset).await;
        }
        if !compact_items.is_empty() {
            compact_on_request(ctx, &agent, &compact_items, !reset.is_empty()).await;
        }
        if !reset.is_empty() || !compact_items.is_empty() {
            let _ = ctx.store.announce_context(agent_id).await;
        }
        if rest.is_empty() {
            continue;
        }
        if !ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
            return Ok(());
        }
        let items = rest;
        let ids: Vec<i64> = items.iter().map(|i| i.id).collect();
        ctx.store.set_agent_status(agent_id, "thinking", None).await?;
        let heartbeat = {
            let store = ctx.store.clone();
            let worker = ctx.worker.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    let _ = store.heartbeat_agent_claim(agent_id, &worker).await;
                }
            })
        };
        let typing = ctx.store.turn_typing_places(&agent, &items).await;
        let _ = ctx.store.set_typing(&agent, &typing, true, None, None).await;
        let _ = ctx.store.mark_seen(&agent, &items).await;
        let result = take_turn(ctx, &agent, &items).await;
        heartbeat.abort();
        let _ = ctx.store.set_typing(&agent, &typing, false, None, None).await;
        match result {
            Ok(TurnSettlement::Applied) => {
                if !ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
                    return Ok(());
                }
                ctx.store.finish_inbox(&ids, "done", None).await?;
            }
            Ok(TurnSettlement::Lost) => {
                if ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
                    ctx.store.requeue_inbox(&ids, "turn closed before settlement").await?;
                }
                return Ok(());
            }
            Err(e) if e.is::<StartedOver>() => {
                if !ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
                    return Ok(());
                }
                ctx.store.requeue_inbox_now(&ids, &loka_shared::cli_errors::chain(&e)).await?;
            }
            Err(e) => {
                if !ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
                    return Ok(());
                }
                warn!(agent = %agent.slug, error = %e, "Turn failed, requeueing events");
                ctx.store.requeue_inbox(&ids, &loka_shared::cli_errors::chain(&e)).await?;
                if let Err(error) = ctx.store.recover_main_overflow(agent_id, &loka_shared::cli_errors::chain(&e), false).await {
                    warn!(agent = %agent.slug, %error, "Could not shrink the main session after it overflowed");
                }
                ctx.store
                    .set_agent_status(agent_id, "error", Some(&loka_shared::cli_errors::status_detail_run(&loka_shared::cli_errors::chain(&e), "turn")))
                    .await?;
                ctx.store.pause_for_rejected_key(&agent, &loka_shared::cli_errors::chain(&e)).await?;
                return Err(e);
            }
        }
    }
    if ctx.store.owns_agent_inbox_claim(agent_id, &ctx.worker).await? {
        if let Some(agent) = ctx.store.get_agent(agent_id).await?.filter(|a| a.status != "waiting") {
            ctx.store.set_agent_status(agent_id, "idle", agent.status_detail.as_deref()).await?;
        }
    }
    Ok(())
}

async fn reset_context(ctx: &Ctx, agent: &WorldAgent, items: &[InboxItem]) {
    let ids: Vec<i64> = items.iter().map(|i| i.id).collect();
    if let Err(e) = reset_steps(ctx, agent, &ids).await {
        if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await.unwrap_or(false) {
            return;
        }
        warn!(agent = %agent.slug, error = %e, "Context reset failed");
        let _ = ctx.store.finish_inbox(&ids, "failed", Some(&loka_shared::cli_errors::error_text(&loka_shared::cli_errors::chain(&e)))).await;
    }
}

async fn compact_on_request(ctx: &Ctx, agent: &WorldAgent, items: &[InboxItem], after_reset: bool) {
    let ids: Vec<i64> = items.iter().map(|i| i.id).collect();
    let main = match ctx.store.main_session(agent.id).await {
        Ok(main) => main.filter(|main| main.cli_session_id.is_some()),
        Err(e) => {
            if ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await.unwrap_or(false) {
                let _ = ctx.store.requeue_inbox(&ids, &loka_shared::cli_errors::chain(&e)).await;
            }
            return;
        }
    };
    let compacted = match main {
        Some(main) if !after_reset && loka_shared::context::compact_unsupported(&main.backend).is_none() => {
            let _ = ctx.store.set_agent_status(agent.id, "thinking", None).await;
            let done = compact(ctx, agent, &main, main.context_tokens).await;
            if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await.unwrap_or(false) {
                return;
            }
            let _ = ctx.store.set_agent_status(agent.id, "idle", agent.status_detail.as_deref()).await;
            done
        }
        _ => true,
    };
    if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await.unwrap_or(false) {
        return;
    }
    if !compacted {
        let _ = system_note(ctx, agent, "Compacting the context did not work this time. Try again, or reset the context instead.").await;
    }
    let _ = ctx.store.finish_inbox(&ids, "done", None).await;
}
async fn reset_steps(ctx: &Ctx, agent: &WorldAgent, ids: &[i64]) -> Result<()> {
    let Some(main) = ctx.store.main_session(agent.id).await? else {
        ctx.store.finish_inbox(ids, "done", None).await?;
        return Ok(());
    };
    if main.cli_session_id.is_none() && ctx.store.last_run_id(main.id).await?.is_none() {
        ctx.store.finish_inbox(ids, "done", None).await?;
        return Ok(());
    }
    ctx.warm.evict(main.id).await;
    let kit = super::kit::for_agent(ctx, agent.id).await?;
    let provider_keys = ctx.store.provider_keys_for_agent(agent.id).await?;
    let (agent_environment, mut job_environment, owner_values) = turn_environment(ctx, agent.id, &main.backend).await?;
    let mut environment = provider_keys.clone();
    environment.extend(agent_environment);
    let omp = ctx.store.resolved_omp_config(agent.id, &main.backend).await?;
    let omp_models = omp.map(|omp| omp.models_yml);
    let vertex_broker = prepare_turn_vertex_broker(agent, &main.backend, &main.model, omp_models.as_deref(), &owner_values, &mut job_environment)?;
    let home = super::session_home(ctx, agent, &main).await?;
    let system = prompts::persona(agent, &ctx.owner);
    let run = ctx
        .store
        .create_run(NewRun {
            session_id: main.id,
            agent_id: agent.id,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt: prompts::RESET_PROMPT,
            timeout_secs: TURN_TIMEOUT.as_secs() as i32,
            request: None,
        })
        .await?;
    let fingerprint = prompts::stable_head_fingerprint(&[&system, prompts::RESET_PROMPT]);
    ctx.store.record_stable_head(run.id, &fingerprint).await?;
    let run_heartbeat = spawn_run_heartbeat(ctx.store.clone(), run.id);
    let sid = match &main.cli_session_id {
        Some(sid) => Some(sid.clone()),
        None if main.backend == "claude" => Some(Uuid::new_v4().to_string()),
        None => None,
    };
    let delivery = super::kit::tool_delivery(&main.backend, &main.model, &environment).await;
    let mut servers = kit.servers.clone();
    servers.extend(super::kit::world_server(agent.id, delivery));
    let wired = super::kit::wire(servers, agent.owner_user_id, agent.id, &home, delivery).await?;
    let reset_effort = (main.backend == "omp").then(loka_shared::backends::omp_chat_thinking).flatten();
    let opts = CliOptions {
        working_dir: &home,
        prompt: prompts::RESET_PROMPT,
        system_prompt: Some(&system),
        allowed_tools: None,
        max_turns: TURN_MAX_TURNS,
        model: &main.model,
        mcp_config_json: wired.mcp_json.clone(),
        session_id: sid.as_deref(),
        resume: main.cli_session_id.is_some(),
        event_tx: None,
        image_paths: Vec::new(),
        fork: false,
        lean: true,
        effort: reset_effort.as_deref(),
        fast: false,
        environment: job_environment,
        mcp_has_secrets: kit.has_secret_refs,
        sensitive: !environment.is_empty() || kit.has_secret_refs,
        rewind_to: None,
        approval: Default::default(),
        steer: Default::default(),
        omp_models,
        provider_keys: provider_keys.clone(),
        readable_files: kit.skill_files.clone(),
    };
    let run_call = async {
        let fut = cli::record_spawns(wired.pids.clone(), cli::run(&main.backend, opts));
        match vertex_broker.clone() {
            Some(plan) => crate::vertex_broker::scope_plan(plan, fut).await,
            None => fut.await,
        }
    };
    let outcome = tokio::time::timeout(TURN_TIMEOUT, run_call).await;
    if let Some(broker) = &vertex_broker {
        for (idx, value) in broker.secret_values().into_iter().enumerate() {
            environment.insert(format!("__LOKA_VERTEX_SECRET_{idx}"), value);
        }
    }
    drop(vertex_broker);
    drop(run_heartbeat);
    drop(wired);
    let abort = match outcome {
        Ok(Ok(result)) => {
            let output = redact_secrets(&result.output, environment.values());
            let acc = runs::account(&main, &result);
            let applied = ctx
                .store
                .complete_owned_turn(
                    run.id,
                    agent.id,
                    &ctx.worker,
                    main.id,
                    RunOutcome {
                        status: "completed",
                        output: Some(&output),
                        error: None,
                        cost_usd: acc.cost_usd,
                        input_tokens: runs::token_count(acc.usage.input_tokens),
                        cached_input_tokens: runs::token_count(acc.usage.cached_input_tokens),
                        output_tokens: runs::token_count(acc.usage.output_tokens),
                        cache_write_input_tokens: acc.usage.cache_write_input_tokens.map(runs::token_count),
                        cache_usage_measured: acc.usage.cache_usage_measured,
                    },
                    None,
                    Some(&acc.baseline),
                    None,
                )
                .await?;
            if !applied {
                warn!(agent = %agent.slug, run = %run.id, "Context reset turn finished after it was already closed or lost its claim");
                let _ = ctx.store.settle_wake_for_run(run.id).await;
                return Ok(());
            }
            let since = run.started_at.unwrap_or(run.created_at);
            match ctx.store.notes_updated_since(agent.id, agent.owner_user_id, since).await? {
                true => None,
                false => Some("the notes were not saved (update_my_notes was not called)".to_string()),
            }
        }
        Ok(Err(e)) => {
            let error = redact_secrets(&loka_shared::cli_errors::chain(&e), environment.values());
            finish_failed(ctx, run.id, &error).await;
            if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await? {
                return Ok(());
            }
            if loka_shared::cli_errors::is_context_too_long(&error) {
                system_note(ctx, agent, loka_shared::context::RESET_KEPT_NOTES).await?;
                None
            } else {
                Some(error)
            }
        }
        Err(_) => {
            finish_failed(ctx, run.id, "reset notes turn timed out").await;
            if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await? {
                return Ok(());
            }
            Some("the notes turn timed out".to_string())
        }
    };
    if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await? {
        return Ok(());
    }
    if let Some(reason) = abort {
        system_note(ctx, agent, &format!("Context reset aborted: {reason}. Nothing was forgotten; ask again when ready.")).await?;
        ctx.store.finish_inbox(ids, "done", None).await?;
        return Ok(());
    }
    let notes = ctx
        .store
        .own_notes_skill(agent.id, agent.owner_user_id)
        .await?
        .map(|skill| skill.body)
        .unwrap_or_default();
    let fresh = ctx.store.restart_main_session(agent.id, &agent.cli, &agent.model, &notes).await?;
    ctx.store.mark_context_reset(agent.id, fresh.id, main.id).await?;
    ctx.store.finish_inbox(ids, "done", None).await?;
    info!(agent = %agent.slug, old = %main.id, new = %fresh.id, "Main session reset after saving notes");
    Ok(())
}

async fn take_turn(ctx: &Ctx, agent: &WorldAgent, items: &[InboxItem]) -> Result<TurnSettlement> {
    let turn_started = Instant::now();
    let (main, handoff) = ensure_main_session(ctx, agent).await?;
    let (tasks, rules, kit, skills, provider_keys, environments, omp, teams, before_big_work) = tokio::try_join!(
        async { Ok::<_, anyhow::Error>(referenced_tasks(ctx, items).await) },
        ctx.store.rules_for(agent.owner_user_id, agent.org_id),
        super::kit::for_agent(ctx, agent.id),
        ctx.store.skills_for(agent.id),
        ctx.store.provider_keys_for_agent(agent.id),
        turn_environment(ctx, agent.id, &main.backend),
        ctx.store.resolved_omp_config(agent.id, &main.backend),
        async { Ok::<_, anyhow::Error>(ctx.store.teams_of_agent(agent.id).await.unwrap_or_default()) },
        ctx.store.agent_before_big_work(agent),
    )?;
    let (agent_environment, mut job_environment, owner_values) = environments;
    let mut environment = provider_keys.clone();
    environment.extend(agent_environment);
    let team_ids: Vec<Uuid> = teams.iter().map(|t| t.team.id).collect();
    let rules = loka_shared::world::rules_for_main(rules, agent.id, &team_ids);
    let before_big_work = loka_shared::care::level(&loka_shared::world::without_repo_rules(&rules)).before_big_work(before_big_work);
    let (shared_bd, targeted_bd) = prompts::split_main_rules(&rules, &ctx.owner);
    let before_big_work_text = prompts::before_big_work(before_big_work);
    let teams_text = prompts::teams(&teams, agent.id, "talk");
    let stable_skills = skills
        .into_iter()
        .map(|skill| (skill.name, skill.description))
        .collect::<Vec<_>>();
    let stable_rules = prompts::main_stable_rules(&targeted_bd.text, before_big_work_text, &teams_text, &stable_skills);
    let rules_text = [
        targeted_bd.text.clone(),
        before_big_work_text.to_string(),
        teams_text.clone(),
        kit.skills_index.clone(),
    ]
        .into_iter()
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let system = prompts::persona_with_shared_rules(agent, &ctx.owner, &shared_bd.text);
    let fresh = main.cli_session_id.is_none();
    let rewind = Rewind::from(main.rewind.as_ref());
    let resumes = !fresh || matches!(rewind, Rewind::At { .. });
    let continues = loka_shared::context::resumes_same_session(resumes, false, !matches!(rewind, Rewind::None));
    let mut sent = SentContext::carried(main.context_sent.as_ref(), continues);
    let mut prompt = prompts::turn(items, &tasks);
    let turn_messages_bytes = prompt.len();
    if loka_shared::quests::owner_spoke(items) {
        let note = loka_shared::quests::waiting_plans_note(&ctx.store.waiting_plans(agent.id).await.unwrap_or_default());
        if !note.is_empty() {
            prompt = format!("{prompt}\n\n{note}");
        }
        if prompts::feature_launch_active(loka_shared::features::LaunchScope::Main) {
            let recent = prompts::recent_feature_exposures(&ctx.store, agent).await;
            let launch = prompts::main_feature_launch(items, &recent, &ctx.owner);
            if !launch.is_empty() {
                prompt = format!("{prompt}\n\n{launch}");
            }
        }
        let offer_hint = prompts::onboarding_offer_hint(&ctx.store, agent).await;
        if !offer_hint.is_empty() {
            prompt = format!("{prompt}\n\n{offer_hint}");
        }
    }
    if !fresh {
        let last = prompts::last_replies(&ctx.store.last_turn_replies(agent.id, main.id).await.unwrap_or_default());
        if !last.is_empty() {
            prompt = format!("{last}\n\n{prompt}");
        }
    }
    let memory = handoff.as_deref().or(main.summary.as_deref());
    let memory_bytes = if fresh { memory.map_or(0, str::len) } else { 0 };
    prompt = prompts::prepend_memory_handoff(&prompt, memory, fresh);
    let instructions_sent = prompts::instructions_update(&mut sent, resumes, &system, &rules_text);
    let sent_instructions = instructions_sent.is_some();
    if let Some(update) = instructions_sent {
        prompt = format!("{update}\n\n{prompt}");
    }
    let home = super::session_home(ctx, agent, &main).await?;
    let (image_paths, files_note) = materialize_uploads(ctx, &home, items).await;
    if let Some(note) = files_note {
        prompt = format!("{prompt}\n\n{note}");
    }
    let mut options = TurnOptions::from_items(items);
    let device = serde_json::json!({ "efforts": crate::model_catalog::efforts_snapshot() });
    let saved_effort = crate::efforts::applicable(&ctx.store, agent, &main.backend, options.model.as_deref().unwrap_or(&main.model), Some(&device)).await;
    options.effort = loka_shared::effort::first_set(options.effort.take(), saved_effort.as_deref(), || {
        (main.backend == "omp").then(loka_shared::backends::omp_chat_thinking).flatten()
    });
    if main.backend == "claude" && !options.fast {
        options.fast = ctx.store.any_urgent(&loka_shared::quests::inbox_task_ids(items)).await.unwrap_or(false);
    }
    if !matches!(rewind, Rewind::None) {
        ctx.warm.evict(main.id).await;
    }
    let (sid, resume) = match (&rewind, main.cli_session_id.clone()) {
        (Rewind::At { from, .. }, _) => (Some(from.clone()), true),
        (_, Some(sid)) => (Some(sid), true),
        (_, None) if main.backend == "claude" => (Some(Uuid::new_v4().to_string()), false),
        (_, None) => (None, false),
    };
    let metered = !super::warm::reports_usage(&main.backend) && ctx.store.metered(main.agent_id).await.unwrap_or(true);
    let warm = matches!(rewind, Rewind::None)
        && super::warm::supports_model(&main.backend, options.model.as_deref().unwrap_or(&main.model))
        && !metered
        && ctx.warm.enabled();
    let latest_run = if warm { ctx.store.last_run_id(main.id).await? } else { None };
    let run = ctx
        .store
        .create_run(NewRun {
            session_id: main.id,
            agent_id: agent.id,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt: &prompt,
            timeout_secs: TURN_TIMEOUT.as_secs() as i32,
            request: None,
        })
        .await?;
    let fingerprint = prompts::main_stable_head_fingerprint(&system, &stable_rules);
    ctx.store.record_stable_head(run.id, &fingerprint).await?;
    let run_heartbeat = spawn_run_heartbeat(ctx.store.clone(), run.id);
    let (progress_tx, progress) = spawn_progress(ctx.store.clone(), agent.id, run.id, main.clone(), crate::cli::host_redactor().extended(environment.values()));
    let pids = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u32>::new()));
    let progress_tx = runs::record_pids(progress_tx, pids.clone());
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<String>();
    let stop_watch = runs::spawn_stop_watch(ctx, run.id, stop_tx);
    let delivery = super::kit::tool_delivery(&main.backend, options.model.as_deref().unwrap_or(&main.model), &environment).await;
    let model_name = options.model.as_deref().unwrap_or(&main.model);
    let prefix_sections = loka_shared::ledgers::PrefixSections {
        template_bytes: system.len().saturating_sub(shared_bd.rules_bytes + shared_bd.approvals_bytes),
        rules_bytes: shared_bd.rules_bytes + if sent_instructions { targeted_bd.rules_bytes + before_big_work_text.len() } else { 0 },
        approvals_bytes: shared_bd.approvals_bytes + if sent_instructions { targeted_bd.approvals_bytes } else { 0 },
        notes_skills_bytes: memory_bytes + if sent_instructions { teams_text.len() + kit.skills_index.len() } else { 0 },
        tool_schemas_bytes: super::tool_catalog::estimate_schema_bytes(delivery, super::tool_catalog::Role::Main, kit.servers.len()),
        brief_messages_bytes: turn_messages_bytes,
    };
    if let Err(error) = ctx.store.record_prefix_ledger(loka_shared::ledgers::NewPrefixLedger {
        run_id: run.id,
        agent_id: agent.id,
        session_id: main.id,
        task_id: None,
        role: loka_shared::ledgers::PrefixRole::Main,
        cli: &main.backend,
        model: model_name,
        sections: prefix_sections,
    }).await {
        warn!(run = %run.id, error = %error, "Could not record main turn prefix ledger");
    }
    if let Err(error) = ctx.store.record_wake_start(loka_shared::ledgers::NewWakeLedger {
        run_id: run.id,
        agent_id: agent.id,
        session_id: main.id,
        task_id: None,
        role: loka_shared::ledgers::PrefixRole::Main,
        cli: &main.backend,
        model: model_name,
        cause: loka_shared::ledgers::wake_cause_from_items(items),
        item_count: items.len(),
    }).await {
        warn!(run = %run.id, error = %error, "Could not record main turn wake ledger");
    }
    let mut servers = kit.servers.clone();
    servers.extend(super::kit::world_server(agent.id, delivery));
    let wired = super::kit::wire(servers, agent.owner_user_id, agent.id, &home, delivery).await?;
    let omp_models = omp.map(|omp| omp.models_yml);
    let active_model = options.model.as_deref().unwrap_or(&main.model);
    let vertex_broker = prepare_turn_vertex_broker(agent, &main.backend, active_model, omp_models.as_deref(), &owner_values, &mut job_environment)?;
    let opts = CliOptions {
        working_dir: &home,
        prompt: &prompt,
        system_prompt: Some(&system),
        allowed_tools: None,
        max_turns: TURN_MAX_TURNS,
        model: active_model,
        mcp_config_json: wired.mcp_json.clone(),
        session_id: sid.as_deref(),
        resume,
        event_tx: Some(progress_tx),
        image_paths,
        fork: false,
        lean: true,
        effort: options.effort.as_deref(),
        fast: options.fast,
        environment: job_environment,
        mcp_has_secrets: kit.has_secret_refs,
        sensitive: !environment.is_empty() || kit.has_secret_refs,
        rewind_to: rewind.anchor(),
        approval: Default::default(),
        steer: Default::default(),
        omp_models,
        provider_keys: provider_keys.clone(),
        readable_files: kit.skill_files.clone(),
    };
    let prep_ms = turn_started.elapsed().as_millis() as u64;
    let cli_started = Instant::now();
    let transcript_start = crate::transcripts::capture_start(
        &main.backend,
        if resume && matches!(rewind, Rewind::None) { sid.as_deref() } else { None },
    )
    .await;
    let call = async {
        if warm {
            match ctx.warm.turn(&main.backend, main.id, latest_run, run.id, &opts).await {
                Err(e) if crate::acp::is_unoffered(&e) => cli::run(&main.backend, opts).await.map(|r| (r, None)),
                other => other.map(|(r, t)| (r, Some(t))),
            }
        } else if main.backend == "claude" {
            crate::claude::run_timed(opts).await.map(|(r, t)| (r, Some(t)))
        } else {
            cli::run(&main.backend, opts).await.map(|r| (r, None))
        }
    };
    let scoped_call = async {
        let fut = cli::record_spawns(wired.pids.clone(), call);
        match vertex_broker.clone() {
            Some(plan) => crate::vertex_broker::scope_plan(plan, fut).await,
            None => fut.await,
        }
    };
    let outcome = tokio::select! {
        outcome = tokio::time::timeout(TURN_TIMEOUT, scoped_call) => outcome,
        Ok(by) = stop_rx => {
            let roots = std::mem::take(&mut *pids.lock().unwrap());
            cli::kill_process_trees(roots).await;
            ctx.warm.evict(main.id).await;
            Ok(Err(anyhow!("Stopped by {by}.")))
        }
    };
    if let Some(broker) = &vertex_broker {
        for (idx, value) in broker.secret_values().into_iter().enumerate() {
            environment.insert(format!("__LOKA_VERTEX_SECRET_{idx}"), value);
        }
    }
    drop(vertex_broker);
    stop_watch.abort();
    drop(run_heartbeat);
    drop(wired);
    let mut progress = progress;
    if tokio::time::timeout(Duration::from_secs(5), &mut progress).await.is_err() {
        warn!(run = %run.id, "Turn progress consumer did not drain");
        progress.abort();
        let _ = progress.await;
    }
    let observed_sid = outcome
        .as_ref()
        .ok()
        .and_then(|res| res.as_ref().ok())
        .and_then(|(res, _)| res.session_id.as_deref())
        .or(sid.as_deref());
    let captured_span = crate::transcripts::capture_span_async(
        &main.backend,
        observed_sid,
        transcript_start.as_ref(),
    )
    .await;
    if let Err(err) = ctx
        .store
        .set_run_transcript_pointer(run.id, Some(&main.backend), observed_sid, captured_span.as_ref())
        .await
    {
        warn!(%err, run = %run.id, "Could not save transcript pointer");
    }
    let (result, timing) = match outcome {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            let error = redact_secrets(&loka_shared::cli_errors::chain(&e), environment.values());
            finish_failed(ctx, run.id, &error).await;
            let _ = ctx.store.finish_wake_from_run(run.id, loka_shared::ledgers::WakeOutcome::Failed).await;
            if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await? {
                return Ok(TurnSettlement::Lost);
            }
            if ctx.store.start_over_lost_session(run.id).await? == loka_shared::context::StartOver::Forgotten {
                return Err(StartedOver(error).into());
            }
            if rewind.anchor().is_some() && ctx.store.fall_back_to_replay(main.id).await.unwrap_or(false) {
                warn!(agent = %agent.slug, error = %error, "CLI rewind failed, restarting from the kept transcript");
            }
            return Err(anyhow!(error));
        }
        Err(_) => {
            finish_failed(ctx, run.id, "turn timed out").await;
            let _ = ctx.store.finish_wake_from_run(run.id, loka_shared::ledgers::WakeOutcome::Failed).await;
            if !ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await? {
                return Ok(TurnSettlement::Lost);
            }
            return Err(anyhow!("turn timed out"));
        }
    };
    let cli_ms = cli_started.elapsed().as_millis() as u64;
    settle_turn(
        ctx,
        agent,
        main,
        run.id,
        items,
        &tasks,
        sid.as_deref(),
        &sent,
        &rewind,
        &environment,
        result,
        prep_ms,
        cli_ms,
        turn_started,
        timing.as_ref(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn settle_turn(
    ctx: &Ctx,
    agent: &WorldAgent,
    main: AgentSession,
    run_id: Uuid,
    items: &[InboxItem],
    tasks: &[AgentTask],
    sid: Option<&str>,
    sent: &loka_shared::context::SentContext,
    rewind: &Rewind,
    environment: &std::collections::BTreeMap<String, String>,
    result: cli::CliResult,
    prep_ms: u64,
    cli_ms: u64,
    turn_started: Instant,
    timing: Option<&crate::cli::Timing>,
) -> Result<TurnSettlement> {
    let post_started = Instant::now();
    let output = redact_secrets(&result.output, environment.values());
    let acc = runs::account(&main, &result);
    let used = runs::context_tokens(&main.backend, &result.usage);
    let applied = ctx
        .store
        .complete_owned_turn(
            run_id,
            agent.id,
            &ctx.worker,
            main.id,
            RunOutcome {
                status: "completed",
                output: Some(&output),
                error: None,
                cost_usd: acc.cost_usd,
                input_tokens: runs::token_count(acc.usage.input_tokens),
                cached_input_tokens: runs::token_count(acc.usage.cached_input_tokens),
                output_tokens: runs::token_count(acc.usage.output_tokens),
                cache_write_input_tokens: acc.usage.cache_write_input_tokens.map(runs::token_count),
                cache_usage_measured: acc.usage.cache_usage_measured,
            },
            result.session_id.as_deref().or(sid),
            Some(&acc.baseline),
            Some(used),
        )
        .await?;
    if !applied {
        warn!(agent = %agent.slug, run = %run_id, "Turn finished after it was already closed or lost its claim, skipping settlement");
        let _ = ctx.store.settle_wake_for_run(run_id).await;
        return Ok(TurnSettlement::Lost);
    }
    let _ = ctx.store.announce_context(agent.id).await;
    ctx.store.set_sent_context(main.id, sent).await?;
    ctx.store.set_run_checkpoint(run_id, result.checkpoint.as_deref()).await?;
    if !matches!(rewind, Rewind::None) {
        ctx.store.clear_session_rewind(main.id).await?;
        info!(agent = %agent.slug, "Main session rewound");
    }
    let main = ctx.store.get_session(main.id).await?.unwrap_or(main);

    let (text, actions) = prompts::split_actions(&result.output);
    let problems = prompts::action_problems(&result.output);
    let text = redact_secrets(&text, environment.values());
    let actions = actions
        .into_iter()
        .map(|action| redact_action(action, environment))
        .collect::<Vec<_>>();
    info!(agent = %agent.slug, events = items.len(), actions = actions.len(), cost = acc.cost_usd, "Turn complete");
    let wake_outcome = apply_actions(ctx, agent, &main, run_id, items, tasks, &text, actions, problems).await?;
    let _ = ctx.store.record_tick_outcomes(items, wake_outcome == loka_shared::ledgers::WakeOutcome::Noop).await;
    let _ = ctx.store.finish_wake(run_id, loka_shared::ledgers::WakeFinish {
        outcome: Some(wake_outcome),
        cost_usd: acc.cost_usd,
        input_tokens: acc.usage.input_tokens as i64,
        cached_input_tokens: acc.usage.cached_input_tokens as i64,
        output_tokens: acc.usage.output_tokens as i64,
    }).await;
    log_timing(agent, &main.backend, prep_ms, cli_ms, post_started.elapsed().as_millis() as u64, turn_started, timing);
    if let Some(limit) = prompts::compaction_due(&main.backend, &main.model, used) {
        if ctx.store.should_compact(main.id, run_id, used, limit).await.unwrap_or(true)
            && compact(ctx, agent, &main, used).await
        {
            let _ = ctx.store.announce_context(agent.id).await;
        }
    }
    if let Err(e) = ctx.store.auto_context_cleanup(agent.id, run_id).await {
        warn!(agent = %agent.slug, error = %e, "Automatic context cleanup check failed");
    }
    Ok(TurnSettlement::Applied)
}

fn log_timing(
    agent: &WorldAgent,
    backend: &str,
    prep_ms: u64,
    cli_ms: u64,
    post_ms: u64,
    started: Instant,
    timing: Option<&crate::cli::Timing>,
) {
    let total_ms = started.elapsed().as_millis() as u64;
    let Some(t) = timing else {
        info!(agent = %agent.slug, backend, total_ms, prep_ms, cli_ms, post_ms, "Turn timing");
        return;
    };
    let summary_ms = t.result_ms.zip(t.last_output_ms).map(|(r, l)| r.saturating_sub(l));
    info!(
        agent = %agent.slug,
        backend,
        warm = t.warm,
        spawned = t.spawned,
        total_ms,
        prep_ms,
        cli_ms,
        post_ms,
        spawn_ms = t.spawn_ms,
        init_ms = ?t.init_ms,
        first_output_ms = ?t.first_output_ms,
        last_output_ms = ?t.last_output_ms,
        result_ms = ?t.result_ms,
        summary_ms = ?summary_ms,
        api_ms = ?t.api_ms,
        model_turns = ?t.model_turns,
        tool_calls = t.tool_calls,
        "Turn timing"
    );
    let labels = [("backend", backend), ("start", if t.spawned { "cold" } else { "warm" })];
    if let Some(ms) = t.first_output_ms {
        loka_shared::telemetry::observe("turn_first_output_seconds", &labels, ms as f64 / 1000.0);
    }
    loka_shared::telemetry::observe("turn_result_seconds", &labels, total_ms as f64 / 1000.0);
}

fn redact_secrets<'a>(text: &str, values: impl Iterator<Item = &'a String>) -> String {
    crate::cli::host_redactor().extended(values).redact(text)
}

async fn turn_environment(
    ctx: &Ctx,
    agent_id: Uuid,
    backend: &str,
) -> Result<(
    std::collections::BTreeMap<String, String>,
    std::collections::BTreeMap<String, String>,
    std::collections::BTreeSet<String>,
)> {
    let keys = ctx.store.keys_for_agent(agent_id).await?;
    let environment = keys.values.clone();
    let job_keys = ctx.store.job_keys(agent_id, backend, "turn", None, false, keys).await?;
    Ok((environment, job_keys.values, job_keys.owner_values))
}

fn prepare_turn_vertex_broker(
    agent: &WorldAgent,
    backend: &str,
    model: &str,
    omp_models: Option<&str>,
    owner_values: &std::collections::BTreeSet<String>,
    job_environment: &mut std::collections::BTreeMap<String, String>,
) -> Result<Option<std::sync::Arc<crate::vertex_broker::VertexBrokerPlan>>> {
    let vertex_file = loka_shared::runners::VertexFileRun {
        on_mac: cfg!(target_os = "macos"),
        brokered: true,
        private_agent: agent.visibility == "private",
        room_answer: false,
        agent_cli: &agent.cli,
        agent_model: &agent.model,
        agent_runner: agent.runner_id,
        backend,
        kind: "turn",
        model,
        runner: None,
        owner_values,
        models_yml: omp_models,
        environment: job_environment,
    };
    let (vertex_adc_path, vertex_adc_denied) = vertex_file.resolve();
    if let Some(reason) = vertex_adc_denied.as_deref() {
        warn!(agent = %agent.id, reason, "Vertex login file not shared with this turn");
    }
    let Some(path) = vertex_adc_path else {
        return Ok(None);
    };
    let valid = crate::omp::validated_vertex_adc_path(&path)?;
    let plan = crate::vertex_broker::VertexBroker::prepare_for_run(valid, model, job_environment)?;
    job_environment.remove("GOOGLE_APPLICATION_CREDENTIALS");
    Ok(Some(plan))
}

fn redact_action(
    action: Action,
    environment: &std::collections::BTreeMap<String, String>,
) -> Action {
    let redact = |text: String| redact_secrets(&text, environment.values());
    match action {
        Action::Reply { text, next } => Action::Reply { text: redact(text), next: next.into_iter().map(redact).collect() },
        Action::StartTask { task_id, brief, clarification_source, review, reviewer, time_limit_minutes, milestones, quest } => Action::StartTask {
            task_id,
            brief: brief.map(redact),
            clarification_source: clarification_source.map(redact),
            review,
            reviewer,
            time_limit_minutes,
            milestones: milestones.into_iter().map(redact).collect(),
            quest,
        },
        Action::Status { text } => Action::Status { text: redact(text) },
        Action::Escalate { text } => Action::Escalate { text: redact(text) },
        Action::Ask { text, choices, clarify_request, clarify_source } => Action::Ask {
            text: redact(text),
            choices: choices.into_iter().map(redact).collect(),
            clarify_request,
            clarify_source,
        },
        Action::Drafts { text, items } => Action::Drafts {
            text: redact(text),
            items: items
                .into_iter()
                .map(|d| prompts::Draft {
                    to: d.to.map(redact),
                    subject: d.subject.map(redact),
                    body: redact(d.body),
                    diff: d.diff.map(redact),
                    ..d
                })
                .collect(),
        },
    }
}

async fn compact(
    ctx: &Ctx,
    agent: &WorldAgent,
    main: &AgentSession,
    used: i64,
) -> bool {
    let Some(sid) = main.cli_session_id.clone() else {
        return false;
    };
    info!(agent = %agent.slug, tokens = used, backend = %main.backend, "Compacting main session");
    ctx.warm.evict(main.id).await;
    let Ok(home) = super::session_home(ctx, agent, main).await else {
        return false;
    };
    let omp_models = ctx.store.resolved_omp_config(agent.id, &main.backend).await.ok().flatten().map(|omp| omp.models_yml);
    let Ok(provider_keys) = ctx.store.provider_keys_for_agent(agent.id).await else {
        return false;
    };
    let Ok((agent_environment, mut job_environment, owner_values)) = turn_environment(ctx, agent.id, &main.backend).await else {
        return false;
    };
    let mut environment = provider_keys.clone();
    environment.extend(agent_environment);
    let Ok(vertex_broker) = prepare_turn_vertex_broker(agent, &main.backend, &main.model, omp_models.as_deref(), &owner_values, &mut job_environment) else {
        return false;
    };
    let Ok(run) = ctx
        .store
        .create_run(NewRun {
            session_id: main.id,
            agent_id: agent.id,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt: prompts::COMPACT_PROMPT,
            timeout_secs: TURN_TIMEOUT.as_secs() as i32,
            request: None,
        })
        .await
    else {
        return false;
    };
    let run_heartbeat = spawn_run_heartbeat(ctx.store.clone(), run.id);
    let opts = CliOptions {
        working_dir: &home,
        prompt: prompts::COMPACT_PROMPT,
        system_prompt: None,
        allowed_tools: None,
        max_turns: 1,
        model: &main.model,
        mcp_config_json: None,
        session_id: Some(&sid),
        resume: true,
        event_tx: None,
        image_paths: Vec::new(),
        fork: false,
        lean: true,
        effort: None,
        fast: false,
        environment: job_environment,
        mcp_has_secrets: false,
        sensitive: !environment.is_empty(),
        rewind_to: None,
        approval: Default::default(),
        steer: Default::default(),
        omp_models,
        provider_keys,
        readable_files: Vec::new(),
    };
    let compact_call = async {
        let fut = cli::run(&main.backend, opts);
        match vertex_broker.clone() {
            Some(plan) => crate::vertex_broker::scope_plan(plan, fut).await,
            None => fut.await,
        }
    };
    let outcome = tokio::time::timeout(TURN_TIMEOUT, compact_call).await;
    if let Some(broker) = &vertex_broker {
        for (idx, value) in broker.secret_values().into_iter().enumerate() {
            environment.insert(format!("__LOKA_VERTEX_SECRET_{idx}"), value);
        }
    }
    drop(vertex_broker);
    drop(run_heartbeat);
    match outcome {
        Ok(Ok(result)) => {
            let acc = runs::account(main, &result);
            let applied = ctx
                .store
                .complete_owned_turn(
                    run.id,
                    agent.id,
                    &ctx.worker,
                    main.id,
                    RunOutcome {
                        status: "completed",
                        output: Some("compacted"),
                        error: None,
                        cost_usd: acc.cost_usd,
                        input_tokens: runs::token_count(acc.usage.input_tokens),
                        cached_input_tokens: runs::token_count(acc.usage.cached_input_tokens),
                        output_tokens: runs::token_count(acc.usage.output_tokens),
                        cache_write_input_tokens: acc.usage.cache_write_input_tokens.map(runs::token_count),
                        cache_usage_measured: acc.usage.cache_usage_measured,
                    },
                    result.session_id.as_deref(),
                    Some(&acc.baseline),
                    Some(0),
                )
                .await
                .unwrap_or(false);
            if !applied {
                warn!(agent = %agent.slug, run = %run.id, "Compaction turn finished after it was already closed or lost its claim");
                let _ = ctx.store.settle_wake_for_run(run.id).await;
                return false;
            }
            let _ = ctx.store.forget_sent_context(main.id).await;
            let _ = ctx.store.set_run_checkpoint(run.id, result.checkpoint.as_deref()).await;
            let _ = ctx
                .store
                .emit(NewEvent::new("session.compacted").agent(agent.id).session(main.id).payload(json!({ "tokens_before": used })), None)
                .await;
            true
        }
        Ok(Err(e)) => {
            let error = redact_secrets(&loka_shared::cli_errors::chain(&e), environment.values());
            finish_failed(ctx, run.id, &error).await;
            if let Err(e) = ctx.store.recover_main_overflow(agent.id, &error, true).await {
                warn!(agent = %agent.slug, error = %e, "Could not queue a context reset after a compaction that overflowed");
            }
            false
        }
        Err(_) => {
            finish_failed(ctx, run.id, "compaction timed out").await;
            false
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn apply_actions(
    ctx: &Ctx,
    agent: &WorldAgent,
    main: &AgentSession,
    run_id: Uuid,
    items: &[InboxItem],
    tasks: &[AgentTask],
    text: &str,
    actions: Vec<Action>,
    mut problems: Vec<String>,
) -> Result<loka_shared::ledgers::WakeOutcome> {
    let actions_count = actions.len();
    let mut replied = false;
    let mut started: Vec<Uuid> = Vec::new();
    let mut retry_continuations = HashSet::new();
    let mut attempted_continuations = HashSet::new();
    let clarifying = prompts::clarification_targets(&actions, items, tasks);
    let single_start = actions.iter().filter(|action| matches!(action, Action::StartTask { .. })).count() == 1;
    let thread = ctx.store.reply_thread(agent, items).await?;
    let root = loka_shared::replies::reply_root(items);
    for action in &actions {
        match action {
            Action::Reply { text, next } if !text.trim().is_empty() => {
                reply(ctx, agent, main, run_id, text, next, thread, root).await?;
                replied = true;
            }
            Action::StartTask { task_id, brief, clarification_source, review, reviewer, time_limit_minutes, milestones, quest } => match super::quests::start_target(&ctx.store, agent, task_id).await {
                Ok(id) if !started.contains(&id) && !clarifying.contains(&id) => {
                    let continuation = match super::quests::clarification_for_start(
                        items,
                        id,
                        clarification_source.as_deref(),
                        single_start,
                    ) {
                        Ok(continuation) => continuation,
                        Err(problem) => {
                            problems.push(problem);
                            continue;
                        }
                    };
                    if let Some(item) = continuation.filter(|item| clarification_continuation_task(item).is_some()) {
                        if !ctx.store.clarification_continuation_open(item).await? {
                            continue;
                        }
                    }
                    if let Some(item) = continuation {
                        attempted_continuations.insert(item.id);
                    }
                    if let Err(e) = super::quests::apply_choice(&ctx.store, id, quest).await {
                        if let Some(item) = continuation {
                            retry_continuations.insert(item.id);
                        }
                        problems.push(format!("Could not set the quest options on task {id}: {e}"));
                        continue;
                    }
                    super::quests::seed_milestones(&ctx.store, agent.id, id, milestones).await;
                    let choice = reviewer.as_ref().and_then(ReviewerChoice::from_value);
                    let start_brief = match continuation {
                        Some(item) => super::quests::StartBrief::Clarification(item),
                        None => super::quests::StartBrief::Ordinary(brief.as_deref()),
                    };
                    match runs::start_task(
                        ctx,
                        agent,
                        main,
                        id,
                        start_brief,
                        review.unwrap_or(ctx.store.care_for_task(agent, id).await.reviews()) || choice.is_some(),
                        choice.as_ref(),
                    )
                    .await
                    {
                        Ok(Some(outcome)) => {
                            info!(agent = %agent.slug, task = %id, resumed = outcome.resumed, session = %outcome.session_id, run = %outcome.run_id, "Start queued a run");
                            started.push(id);
                            if let Some(minutes) = time_limit_minutes {
                                if let Err(e) = ctx.store.set_task_time_limit(id, Some(*minutes)).await {
                                    problems.push(format!("Could not set the time limit on task {id}: {e}"));
                                }
                            }
                        }
                        Ok(None) => {}
                        Err(e) => {
                            if let Some(item) = continuation {
                                retry_continuations.insert(item.id);
                            }
                            warn!(agent = %agent.slug, task = %id, error = %e, "Could not start task");
                            problems.push(format!("Could not start task {id}: {e}"));
                        }
                    }
                }
                Ok(_) => {}
                Err(problem) => problems.push(problem),
            },
            Action::Escalate { text } | Action::Ask { text, .. } | Action::Drafts { text, .. } if !text.trim().is_empty() => {
                let drafts = match action {
                    Action::Drafts { items, .. } => prompts::clean_drafts(items),
                    _ => Vec::new(),
                };
                let text = if drafts.is_empty() { prompts::plain_dashes(text) } else { prompts::drafts_body(text, &drafts) };
                let text = ctx.store.expand_message_links(&text, agent.id).await;
                let choices: Vec<String> = match action {
                    Action::Ask { choices, .. } => choices
                        .iter()
                        .map(|c| prompts::plain_dashes(c.trim()))
                        .filter(|c| !c.is_empty())
                        .take(4)
                        .collect(),
                    _ => Vec::new(),
                };
                let clarify_request = match action {
                    Action::Ask { clarify_request: true, clarify_source, .. } => {
                        prompts::clarification_origin(items, tasks, clarify_source.as_deref())
                    }
                    _ => None,
                };
                let clarification = clarify_request.is_some();
                let message = NewMessage {
                    agent_id: agent.id,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent.id),
                    body: &text,
                    session_id: Some(main.id),
                    run_id: Some(run_id),
                    meta: if drafts.is_empty() {
                        json!({ "kind": "ask", "choices": choices.clone(), "clarify_request": clarify_request })
                    } else {
                        json!({ "kind": "ask", "choices": [], "drafts": drafts })
                    },
                };
                if clarification {
                    let outcome = ctx
                        .store
                        .post_main_request_clarification(&agent.name, &choices, message)
                        .await?;
                    if outcome == loka_shared::world::MainClarificationPost::Refused {
                        reply(
                            ctx,
                            agent,
                            main,
                            run_id,
                            loka_shared::world::CLARIFICATION_POST_REFUSED,
                            &[],
                            thread,
                            root,
                        )
                        .await?;
                    }
                    replied = true;
                } else {
                    let msg = ctx.store.insert_message(message).await?;
                    ctx.store
                        .emit(
                            NewEvent::new("message.created")
                                .agent(agent.id)
                                .session(main.id)
                                .run(run_id)
                                .payload(json!({ "message_id": msg.id, "author": agent.name, "author_kind": "agent", "body": text, "ask": true })),
                            None,
                        )
                        .await?;
                    replied = true;
                    ctx.store
                        .emit(
                            NewEvent::new("attention.requested")
                                .agent(agent.id)
                                .session(main.id)
                                .run(run_id)
                                .payload(json!({ "text": text, "agent": agent.name, "message_id": msg.id, "choices": choices, "clarification": clarification })),
                            None,
                        )
                        .await?;
                    ctx.store.set_agent_status(agent.id, "waiting", Some(&truncate(&text, 120))).await?;
                }
            }
            Action::Status { text } => {
                ctx.store.set_agent_status(agent.id, "thinking", Some(&truncate(text, 120))).await?;
            }
            _ => {}
        }
    }
    let had_message = items.iter().any(|i| {
        i.kind == "message" && i.payload.get("author_kind").and_then(Value::as_str) != Some("agent")
    });
    if had_message && !replied && !text.trim().is_empty() {
        reply(ctx, agent, main, run_id, text, &[], thread, root).await?;
        replied = true;
    }
    for item in items.iter().filter(|i| {
        i.kind == "task.assigned" && i.payload.get("subscribed").and_then(Value::as_bool) != Some(true)
    }) {
        if attempted_continuations.contains(&item.id) {
            continue;
        }
        let Some(id) = item.payload.get("task_id").and_then(Value::as_str).and_then(|s| s.parse::<Uuid>().ok()) else {
            continue;
        };
        let resume = item.payload.get("resume").and_then(Value::as_bool) == Some(true);
        if started.contains(&id)
            || clarifying.contains(&id)
            || (replied && !resume)
            || ctx.store.quest_has_parts(id).await.unwrap_or(false)
            || super::quests::assigned_elsewhere(&ctx.store, id, agent.id).await
        {
            continue;
        }
        if let Some(continuation) = clarification_continuation_task(item) {
            if continuation != id || !ctx.store.clarification_continuation_open(item).await? {
                continue;
            }
        }
        let note = item.payload.get("brief").and_then(Value::as_str).filter(|note| !note.trim().is_empty());
        let continuation = clarification_continuation_task(item).map(|_| item);
        let start_brief = match continuation {
            Some(item) => super::quests::StartBrief::Clarification(item),
            None => super::quests::StartBrief::Ordinary(note.or((!text.trim().is_empty()).then_some(text))),
        };
        match runs::start_task(ctx, agent, main, id, start_brief, false, None).await {
            Ok(_) => {}
            Err(e) => {
                if let Some(item) = continuation {
                    retry_continuations.insert(item.id);
                }
                warn!(agent = %agent.slug, task = %id, error = %e, "Could not auto-start task");
                problems.push(format!("Could not start task {id}: {e}"));
            }
        }
    }
    if !retry_continuations.is_empty() {
        ctx.store
            .requeue_clarification_starts(&retry_continuations.into_iter().collect::<Vec<_>>())
            .await?;
    }
    super::quests::tell_agent(&ctx.store, agent, run_id, items, &problems).await?;
    Ok(loka_shared::ledgers::classify_turn_outcome(replied, actions_count, !started.is_empty(), !text.trim().is_empty(), false))
}

#[cfg(test)]
pub(crate) async fn apply_actions_for_contract(
    ctx: &Ctx,
    agent: &WorldAgent,
    main: &AgentSession,
    run_id: Uuid,
    item: &InboxItem,
    task: &AgentTask,
    action: Action,
) -> Result<()> {
    let _ = apply_actions(
        ctx,
        agent,
        main,
        run_id,
        std::slice::from_ref(item),
        std::slice::from_ref(task),
        "",
        vec![action],
        Vec::new(),
    )
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn reply(ctx: &Ctx, agent: &WorldAgent, main: &AgentSession, run_id: Uuid, text: &str, next: &[String], thread: Option<Uuid>, root: Option<Uuid>) -> Result<()> {
    let text = &ctx.store.expand_message_links(&prompts::plain_dashes(text), agent.id).await;
    let msg = ctx
        .store
        .insert_reply(NewMessage {
            agent_id: agent.id,
            author_kind: "agent",
            author_user_id: None,
            author_agent_id: Some(agent.id),
            body: text,
            session_id: Some(main.id),
            run_id: Some(run_id),
            meta: prompts::with_next(in_thread(Value::Null, thread), next),
        }, root)
        .await?;
    ctx.store
        .emit(
            NewEvent::new("message.created")
                .agent(agent.id)
                .session(main.id)
                .run(run_id)
                .payload(in_thread(json!({ "message_id": msg.id, "author": agent.name, "author_kind": "agent", "body": text, "reply_to": msg.reply_to }), thread)),
            None,
        )
        .await?;
    Ok(())
}

#[derive(Default)]
struct TurnOptions {
    model: Option<String>,
    effort: Option<String>,
    fast: bool,
}

impl TurnOptions {
    fn from_items(items: &[InboxItem]) -> Self {
        let Some(o) = items.iter().rev().find_map(|i| i.payload.get("options").filter(|o| o.is_object())) else {
            return Self::default();
        };
        let text = |k: &str| {
            o.get(k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty() && v.len() <= 80 && !v.starts_with('-'))
                .map(String::from)
        };
        Self {
            model: text("model"),
            effort: text("effort").filter(|e| matches!(e.as_str(), "minimal" | "low" | "medium" | "high" | "xhigh" | "max")),
            fast: o.get("fast").and_then(Value::as_bool).unwrap_or(false),
        }
    }
}

async fn materialize_uploads(ctx: &Ctx, home: &std::path::Path, items: &[InboxItem]) -> (Vec<std::path::PathBuf>, Option<String>) {
    materialize_attached_uploads(ctx, home, prompts::attached_ids(items.iter().map(|item| &item.payload))).await
}

pub(super) async fn materialize_attached_uploads(
    ctx: &Ctx,
    home: &std::path::Path,
    attached: prompts::AttachedIds,
) -> (Vec<std::path::PathBuf>, Option<String>) {
    if attached.images.is_empty() && attached.files.is_empty() {
        return (Vec::new(), None);
    }
    let dir = home.join(".uploads");
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        warn!(error = %e, "Could not create uploads dir");
        return (Vec::new(), None);
    }
    let mut paths = Vec::new();
    for id in attached.images {
        match ctx.store.get_upload(id, None).await {
            Ok(Some((mime, bytes))) => {
                let ext = match mime.as_str() {
                    "image/jpeg" => "jpg",
                    "image/gif" => "gif",
                    "image/webp" => "webp",
                    _ => "png",
                };
                let path = dir.join(format!("{id}.{ext}"));
                match tokio::fs::write(&path, bytes).await {
                    Ok(()) => paths.push(path),
                    Err(e) => warn!(error = %e, "Could not write upload"),
                }
            }
            Ok(None) => warn!(upload = %id, "Upload missing"),
            Err(e) => warn!(error = %e, "Could not read upload"),
        }
    }
    let mut saved = Vec::new();
    let mut skipped = Vec::new();
    let mut total = 0usize;
    for (id, name) in attached.files {
        match ctx.store.get_upload(id, None).await {
            Ok(Some((mime, bytes))) => {
                let file_name = loka_shared::media::attachment_file_name(id, &name, &mime);
                if !loka_shared::media::fits_caps(&mut total, bytes.len()) {
                    skipped.push(file_name);
                    continue;
                }
                let path = dir.join(&file_name);
                match tokio::fs::write(&path, &bytes).await {
                    Ok(()) => {
                        saved.push((path.display().to_string(), mime));
                    }
                    Err(e) => warn!(error = %e, "Could not write upload"),
                }
            }
            Ok(None) => warn!(upload = %id, "Upload missing"),
            Err(e) => warn!(error = %e, "Could not read upload"),
        }
    }
    (paths, loka_shared::media::attached_files_note(&saved, &skipped))
}

async fn system_note(ctx: &Ctx, agent: &WorldAgent, text: &str) -> Result<()> {
    ctx.store
        .insert_message(NewMessage {
            agent_id: agent.id,
            author_kind: "system",
            author_user_id: None,
            author_agent_id: None,
            body: text,
            session_id: None,
            run_id: None,
            meta: serde_json::Value::Null,
        })
        .await?;
    Ok(())
}

async fn finish_failed(ctx: &Ctx, run_id: Uuid, error: &str) {
    let _ = ctx
        .store
        .finish_run(
            run_id,
            RunOutcome {
                status: "failed",
                output: None,
                error: Some(error),
                cost_usd: 0.0,
                input_tokens: 0,
                cached_input_tokens: 0,
                output_tokens: 0,
                cache_write_input_tokens: None,
                cache_usage_measured: false,
            },
        )
        .await;
}

pub(super) async fn ensure_main_session(ctx: &Ctx, agent: &WorldAgent) -> Result<(AgentSession, Option<String>)> {
    let mut handoff = None;
    if let Some(s) = ctx.store.main_session(agent.id).await? {
        if s.backend == agent.cli {
            if s.model != agent.model {
                ctx.store.set_session_model(s.id, &agent.model).await?;
                info!(agent = %agent.slug, from = %s.model, to = %agent.model, "Switched main session model");
                return Ok((ctx.store.get_session(s.id).await?.unwrap_or(s), None));
            }
            return Ok((s, None));
        }
        handoff = Some(write_handoff(ctx, agent, &s).await?);
        ctx.store.set_session_status(s.id, "archived", handoff.as_deref()).await?;
        info!(agent = %agent.slug, from = %s.backend, to = %agent.cli, "Moved agent to a new backend");
    }
    let home = super::ensure_agent_home(ctx, agent).await?.to_string_lossy().to_string();
    let session = ctx
        .store
        .create_session(NewSession {
            agent_id: agent.id,
            role: "main",
            backend: &agent.cli,
            model: &agent.model,
            parent_session_id: None,
            task_id: None,
            working_dir: Some(&home),
            usage_baseline: json!({}),
        })
        .await?;
    info!(agent = %agent.slug, session = %session.id, "Created main session");
    Ok((session, handoff))
}

async fn write_handoff(ctx: &Ctx, agent: &WorldAgent, old: &AgentSession) -> Result<String> {
    ctx.warm.evict(old.id).await;
    let Some(sid) = old.cli_session_id.clone() else {
        return Ok("(no earlier memory)".to_string());
    };
    let provider_keys = ctx.store.provider_keys_for_agent(agent.id).await?;
    let (agent_environment, mut job_environment, owner_values) = turn_environment(ctx, agent.id, &old.backend).await?;
    let mut environment = provider_keys.clone();
    environment.extend(agent_environment);
    let omp_models = ctx.store.resolved_omp_config(agent.id, &old.backend).await.ok().flatten().map(|omp| omp.models_yml);
    let vertex_broker = prepare_turn_vertex_broker(agent, &old.backend, &old.model, omp_models.as_deref(), &owner_values, &mut job_environment)?;
    let prompt = "[handoff] You are about to move to a new mind and this conversation will end. Write down everything your next self needs to stay you: who you are and how you talk, the people you work with and what they like, every task you worked on with its outcome and files, the decisions made and why, promises you made, and anything you were about to do. The brevity rules do not apply to this one message: be complete, use as many lines as needed. Plain text, no actions block.";
    let home = super::session_home(ctx, agent, old).await?;
    let run = ctx
        .store
        .create_run(NewRun {
            session_id: old.id,
            agent_id: agent.id,
            task_id: None,
            kind: "turn",
            status: "running",
            fork_from: None,
            prompt,
            timeout_secs: TURN_TIMEOUT.as_secs() as i32,
            request: None,
        })
        .await;
    let run_heartbeat = run.as_ref().ok().map(|run| spawn_run_heartbeat(ctx.store.clone(), run.id));
    let opts = CliOptions {
        working_dir: &home,
        prompt,
        system_prompt: None,
        allowed_tools: None,
        max_turns: TURN_MAX_TURNS,
        model: &old.model,
        mcp_config_json: None,
        session_id: Some(&sid),
        resume: true,
        event_tx: None,
        image_paths: Vec::new(),
        fork: false,
        lean: true,
        effort: None,
        fast: false,
        environment: job_environment,
        mcp_has_secrets: false,
        sensitive: !environment.is_empty(),
        rewind_to: None,
        approval: Default::default(),
        steer: Default::default(),
        omp_models,
        provider_keys: provider_keys.clone(),
        readable_files: Vec::new(),
    };
    let work = recent_work(ctx, agent).await;
    let handoff_call = async {
        let fut = cli::run(&old.backend, opts);
        match vertex_broker.clone() {
            Some(plan) => crate::vertex_broker::scope_plan(plan, fut).await,
            None => fut.await,
        }
    };
    let outcome = tokio::time::timeout(TURN_TIMEOUT, handoff_call).await;
    if let Some(broker) = &vertex_broker {
        for (idx, value) in broker.secret_values().into_iter().enumerate() {
            environment.insert(format!("__LOKA_VERTEX_SECRET_{idx}"), value);
        }
    }
    drop(vertex_broker);
    drop(run_heartbeat);
    let narrative = match outcome {
        Ok(Ok(result)) => {
            let output = redact_secrets(&result.output, environment.values());
            let applied = if let Ok(run) = run {
                let acc = runs::account(old, &result);
                ctx.store
                    .complete_owned_turn(
                        run.id,
                        agent.id,
                        &ctx.worker,
                        old.id,
                        RunOutcome {
                            status: "completed",
                            output: Some(&output),
                            error: None,
                            cost_usd: acc.cost_usd,
                            input_tokens: runs::token_count(acc.usage.input_tokens),
                            cached_input_tokens: runs::token_count(acc.usage.cached_input_tokens),
                            output_tokens: runs::token_count(acc.usage.output_tokens),
                            cache_write_input_tokens: acc.usage.cache_write_input_tokens.map(runs::token_count),
                            cache_usage_measured: acc.usage.cache_usage_measured,
                        },
                        None,
                        Some(&acc.baseline),
                        None,
                    )
                    .await
                    .unwrap_or(false)
            } else {
                ctx.store.owns_agent_inbox_claim(agent.id, &ctx.worker).await.unwrap_or(false)
            };
            if !applied {
                return Err(anyhow!("handoff turn closed before settlement"));
            }
            prompts::split_actions(&output).0
        }
        other => {
            let error = redact_secrets(&match other {
                Ok(Err(e)) => loka_shared::cli_errors::chain(&e),
                _ => "timed out".to_string(),
            }, environment.values());
            warn!(agent = %agent.slug, error = %error, "Handoff failed; starting fresh");
            if let Ok(run) = run {
                finish_failed(ctx, run.id, &error).await;
            }
            format!("(your previous mind could not write a handoff: {error})")
        }
    };
    if work.is_empty() {
        Ok(narrative)
    } else {
        Ok(format!("{narrative}\n\nYour recent quests, from the Loka records:\n{work}"))
    }
}

async fn recent_work(ctx: &Ctx, agent: &WorldAgent) -> String {
    match ctx.store.agent_tasks(Some(agent.id), false, 20).await {
        Ok(tasks) => tasks
            .into_iter()
            .map(|t| {
                let mut line = format!("- [{}] {}", t.status, t.title);
                if let Some(pr) = t.pr_url {
                    line.push_str(&format!(" (PR {pr})"));
                }
                if let Some(r) = t.result_content.filter(|r| !r.trim().is_empty()) {
                    line.push_str(&format!(": {}", r.chars().take(300).collect::<String>()));
                }
                line
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Err(e) => {
            warn!(error = %e, "Could not load recent work for handoff");
            String::new()
        }
    }
}

async fn referenced_tasks(ctx: &Ctx, items: &[InboxItem]) -> Vec<AgentTask> {
    ctx.db
        .get_tasks(&loka_shared::quests::referenced_task_ids(items))
        .await
        .unwrap_or_default()
}

fn truncate(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn spawn_progress(
    store: loka_shared::world::WorldStore,
    agent_id: Uuid,
    run_id: Uuid,
    session: AgentSession,
    redactor: cli::Redactor,
) -> (cli::EventSender, tokio::task::JoinHandle<()>) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<cli::StreamEvent>();
    let task = tokio::spawn(async move {
        let started = Instant::now();
        let elapsed_ms = |s: Instant| s.elapsed().as_millis() as u64;
        let mut last = Instant::now() - PROGRESS_THROTTLE;
        let mut usage_throttle = cli::UsageThrottle::new(runs::LIVE_USAGE_EVERY);
        let live_ctx = store
            .run_live_context(run_id)
            .await
            .ok()
            .flatten()
            .filter(loka_shared::world::RunLiveContext::owner_allowed);
        let mut coalescer = live_ctx
            .is_some()
            .then(|| loka_shared::live_stream::LiveCoalescer::new("turn", redactor.clone()));
        let mut ticker = tokio::time::interval(Duration::from_millis(
            loka_shared::live_stream::COALESCE_WINDOW_MS,
        ));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                biased;
                maybe = rx.recv() => {
                    let Some(event) = maybe else { break; };
                    match &event {
                        cli::StreamEvent::Thinking { text, done } => {
                            if let (Some(c), Some(ctx)) = (coalescer.as_mut(), live_ctx.as_ref()) {
                                let frames = c.push_thinking(text, *done, elapsed_ms(started));
                                if !frames.is_empty() {
                                    loka_shared::live_stream::broadcast(&store, agent_id, None, run_id, ctx, &redactor, frames).await;
                                }
                            }
                            continue;
                        }
                        cli::StreamEvent::Submessage { text, done } => {
                            if let (Some(c), Some(ctx)) = (coalescer.as_mut(), live_ctx.as_ref()) {
                                let frames = c.push_submessage(text, *done, elapsed_ms(started));
                                if !frames.is_empty() {
                                    loka_shared::live_stream::broadcast(&store, agent_id, None, run_id, ctx, &redactor, frames).await;
                                }
                            }
                            continue;
                        }
                        cli::StreamEvent::TextDelta { text, done } => {
                            if let (Some(c), Some(ctx)) = (coalescer.as_mut(), live_ctx.as_ref()) {
                                let frames = c.push_text(text, *done, elapsed_ms(started));
                                if !frames.is_empty() {
                                    loka_shared::live_stream::broadcast(&store, agent_id, None, run_id, ctx, &redactor, frames).await;
                                }
                            }
                            continue;
                        }
                        cli::StreamEvent::ToolUse { .. } => {
                            if let (Some(c), Some(ctx)) = (coalescer.as_mut(), live_ctx.as_ref()) {
                                let frames = c.on_tool(elapsed_ms(started));
                                if !frames.is_empty() {
                                    loka_shared::live_stream::broadcast(&store, agent_id, None, run_id, ctx, &redactor, frames).await;
                                }
                            }
                        }
                        cli::StreamEvent::Usage(usage) => {
                            if let Some(usage) = usage_throttle.push(*usage) {
                                runs::record_live_usage(&store, run_id, &session, usage).await;
                            }
                            continue;
                        }
                        cli::StreamEvent::SessionStarted { session_id } => {
                            if let Err(error) = store.set_session_cli_id(session.id, session_id).await {
                                warn!(%error, session = %session.id, "Could not save CLI session checkpoint");
                            }
                            continue;
                        }
                        _ => {}
                    }
                    let raw_bytes = event.raw_bytes();
                    let raw_bytes = (raw_bytes > 0).then_some(raw_bytes as i64);
                    let event = event.redacted_clip(&redactor, loka_shared::run_recording::EVENT_MAX_CHARS);
                    let _ = match &event {
                        cli::StreamEvent::ToolUse { tool, input_summary } => {
                            store.insert_run_event_sized(run_id, "tool", Some(tool), input_summary, raw_bytes).await
                        }
                        cli::StreamEvent::ToolResult { tool, output } => {
                            store.insert_run_event_sized(run_id, "result", Some(tool), output, raw_bytes).await
                        }
                        cli::StreamEvent::AssistantText(text) => {
                            store.insert_run_event_sized(run_id, "text", None, text, raw_bytes).await
                        }
                        cli::StreamEvent::Error(err) => {
                            store.insert_run_event_sized(run_id, "error", None, err, raw_bytes).await
                        }
                        _ => continue,
                    };
                    let cli::StreamEvent::ToolUse { tool, input_summary } = event else {
                        continue;
                    };
                    if last.elapsed() < PROGRESS_THROTTLE {
                        continue;
                    }
                    last = Instant::now();
                    let text = loka_shared::progress::phrase(&tool, &redactor.clip(&input_summary, cli::TOOL_INPUT_MAX_CHARS));
                    let _ = store.emit_progress(agent_id, run_id, "turn", &text).await;
                }
                _ = ticker.tick(), if coalescer.as_ref().is_some_and(loka_shared::live_stream::LiveCoalescer::has_pending) => {
                    if let (Some(c), Some(ctx)) = (coalescer.as_mut(), live_ctx.as_ref()) {
                        let frames = c.flush_due(elapsed_ms(started));
                        if !frames.is_empty() {
                            loka_shared::live_stream::broadcast(&store, agent_id, None, run_id, ctx, &redactor, frames).await;
                        }
                    }
                }
            }
        }
        if let Some(usage) = usage_throttle.finish() {
            runs::record_live_usage(&store, run_id, &session, usage).await;
        }
        if let (Some(c), Some(ctx)) = (coalescer.as_mut(), live_ctx.as_ref()) {
            let frames = c.finish(elapsed_ms(started));
            if !frames.is_empty() {
                loka_shared::live_stream::broadcast(&store, agent_id, None, run_id, ctx, &redactor, frames).await;
            }
        }
    });
    (tx, task)
}

#[cfg(test)]
mod tests {
    use super::{redact_action, settle_turn, spawn_progress, Rewind, TurnSettlement};
    use crate::cli::{CliResult, Redactor, StreamEvent, Usage};
    use crate::config::Config;
    use crate::world::prompts::{self, Action};
    use crate::world::Ctx;
    use loka_shared::db::Database;
    use loka_shared::world::{NewRun, WorldStore};
    use std::collections::BTreeMap;
    use std::time::Instant;
    use uuid::Uuid;

    async fn test_ctx(worker: &str) -> anyhow::Result<Option<Ctx>> {
        let Ok(url) = std::env::var("STEER_TEST_DATABASE_URL") else {
            return Ok(None);
        };
        let db = Database::connect(&url).await?;
        let store = WorldStore::new(db.pool().clone());
        let config = Config {
            database_url: url,
            github_token: String::new(),
            repos_dir: std::env::temp_dir(),
            workspaces_dir: std::env::temp_dir(),
            backends: Default::default(),
            repos: Vec::new(),
            skills: Vec::new(),
            mcp_servers: Vec::new(),
            signing: None,
        };
        Ok(Some(Ctx {
            config,
            db,
            store,
            worker: worker.into(),
            owner: "Owner".into(),
            max_review_rounds: 1,
            reviews_enabled: false,
            warm: crate::world::warm::Pool::new(1),
            bus: Default::default(),
        }))
    }
    #[test]
    fn preserves_action_type_when_secret_matches_control_value() {
        let environment = BTreeMap::from([("TOKEN".to_string(), "start_task".to_string())]);
        let (_, actions) = prompts::split_actions(
            r#"<!-- actions [{"type":"start_task","task_id":"abc","brief":"start_task"}] actions -->"#,
        );
        let action = redact_action(actions.into_iter().next().unwrap(), &environment);
        assert!(matches!(
            action,
            Action::StartTask { task_id, brief, .. }
                if task_id == "abc" && brief.as_deref() == Some("[REDACTED]")
        ));
    }

    #[tokio::test]
    async fn local_turn_records_clipped_event_raw_bytes_and_triggers_auto_context_cleanup() -> anyhow::Result<()> {
        let worker = format!("turn-test-{}", Uuid::new_v4().simple());
        let Some(ctx) = test_ctx(&worker).await? else {
            return Ok(());
        };
        let pool = ctx.db.pool();
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Owner', 'write') RETURNING id")
            .bind(format!("turn-bytes-{tag}@test.local"))
            .fetch_one(pool)
            .await?;
        let agent_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (owner_user_id, slug, name, cli, model, inbox_claimed_by, inbox_claimed_at)
             VALUES ($1, $2, 'Cursor Turn', 'cursor', 'sonnet', $3, NOW()) RETURNING id",
        )
        .bind(owner)
        .bind(format!("cursor-turn-{tag}"))
        .bind(&worker)
        .fetch_one(pool)
        .await?;
        let session_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, context_tokens)
             VALUES ($1, 'main', 'cursor', 'sonnet', 'cur-1', 0) RETURNING id",
        )
        .bind(agent_id)
        .fetch_one(pool)
        .await?;
        let run = ctx
            .store
            .create_run(NewRun {
                session_id,
                agent_id,
                task_id: None,
                kind: "turn",
                status: "running",
                fork_from: None,
                prompt: "Read the large file",
                timeout_secs: 600,
                request: None,
            })
            .await?;
        let main_session = ctx.store.get_session(session_id).await?.expect("session");
        let (tx, progress) = spawn_progress(ctx.store.clone(), agent_id, run.id, main_session, Redactor::default());
        tx.send(StreamEvent::ToolResult {
            tool: "Read".into(),
            output: "x".repeat(700_000),
        })?;
        drop(tx);
        progress.await?;

        let (body_len, raw_bytes): (i32, Option<i64>) = sqlx::query_as(
            "SELECT octet_length(body), raw_bytes FROM session_run_events WHERE run_id = $1 AND kind = 'result'",
        )
        .bind(run.id)
        .fetch_one(pool)
        .await?;
        assert_eq!(body_len as usize, loka_shared::run_recording::EVENT_MAX_CHARS);
        assert_eq!(raw_bytes, Some(700_000));

        let agent = ctx.store.get_agent(agent_id).await?.expect("agent");
        let main = ctx.store.get_session(session_id).await?.expect("session");
        let settled = settle_turn(
            &ctx,
            &agent,
            main,
            run.id,
            &[],
            &[],
            Some("cur-1"),
            &loka_shared::context::SentContext::default(),
            &Rewind::None,
            &BTreeMap::new(),
            CliResult {
                output: "Done reading.".into(),
                session_id: Some("cur-1".into()),
                cost_usd: 0.0,
                exit_code: 0,
                usage: Usage::default(),
                checkpoint: None,
            },
            0,
            0,
            Instant::now(),
            None,
        )
        .await?;
        assert_eq!(settled, TurnSettlement::Applied);

        let reset_queued: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM agent_inbox WHERE agent_id = $1 AND kind = 'context.reset' AND status = 'pending')",
        )
        .bind(agent_id)
        .fetch_one(pool)
        .await?;
        assert!(reset_queued, "local main turn with clipped 700 KB tool result must trigger auto_context_cleanup reset");

        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(pool).await?;
        Ok(())
    }

    #[tokio::test]
    async fn swept_or_unowned_local_turn_skips_session_update_and_actions() -> anyhow::Result<()> {
        let worker = format!("turn-guard-{}", Uuid::new_v4().simple());
        let Some(ctx) = test_ctx(&worker).await? else {
            return Ok(());
        };
        let pool = ctx.db.pool();
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Owner', 'write') RETURNING id")
            .bind(format!("turn-guard-{tag}@test.local"))
            .fetch_one(pool)
            .await?;
        let agent_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (owner_user_id, slug, name, cli, model, inbox_claimed_by, inbox_claimed_at)
             VALUES ($1, $2, 'Guard Turn', 'claude', 'sonnet', $3, NOW()) RETURNING id",
        )
        .bind(owner)
        .bind(format!("guard-turn-{tag}"))
        .bind(&worker)
        .fetch_one(pool)
        .await?;
        let session_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, context_tokens)
             VALUES ($1, 'main', 'claude', 'sonnet', NULL, 0) RETURNING id",
        )
        .bind(agent_id)
        .fetch_one(pool)
        .await?;
        let swept_run = ctx
            .store
            .create_run(NewRun {
                session_id,
                agent_id,
                task_id: None,
                kind: "turn",
                status: "running",
                fork_from: None,
                prompt: "Hello",
                timeout_secs: 600,
                request: None,
            })
            .await?;
        sqlx::query("UPDATE session_runs SET heartbeat_at = NOW() - INTERVAL '10 minutes' WHERE id = $1")
            .bind(swept_run.id)
            .execute(pool)
            .await?;
        let swept = ctx.store.sweep_stale(300, 300).await?;
        assert!(swept.iter().any(|r| r.id == swept_run.id));
        let agent = ctx.store.get_agent(agent_id).await?.expect("agent");
        let main = ctx.store.get_session(session_id).await?.expect("session");
        let settled = settle_turn(
            &ctx,
            &agent,
            main.clone(),
            swept_run.id,
            &[],
            &[],
            None,
            &loka_shared::context::SentContext::default(),
            &Rewind::None,
            &BTreeMap::new(),
            CliResult {
                output: "Late reply that must not post".into(),
                session_id: Some("late-cli".into()),
                cost_usd: 0.1,
                exit_code: 0,
                usage: Usage { input_tokens: 100, cached_input_tokens: 0, output_tokens: 50, context_tokens: 42_000, ..Default::default() },
                checkpoint: None,
            },
            0,
            0,
            Instant::now(),
            None,
        )
        .await?;
        assert_eq!(settled, TurnSettlement::Lost);
        let run_status: String = sqlx::query_scalar("SELECT status FROM session_runs WHERE id = $1").bind(swept_run.id).fetch_one(pool).await?;
        assert_eq!(run_status, "failed");
        let (cli_id, ctx_tokens): (Option<String>, i64) =
            sqlx::query_as("SELECT cli_session_id, context_tokens::bigint FROM agent_sessions WHERE id = $1").bind(session_id).fetch_one(pool).await?;
        assert_eq!((cli_id, ctx_tokens), (None, 0));
        let replies: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE agent_id = $1 AND author_kind = 'agent'")
            .bind(agent_id)
            .fetch_one(pool)
            .await?;
        assert_eq!(replies, 0);

        let unowned_run = ctx
            .store
            .create_run(NewRun {
                session_id,
                agent_id,
                task_id: None,
                kind: "turn",
                status: "running",
                fork_from: None,
                prompt: "Hello again",
                timeout_secs: 600,
                request: None,
            })
            .await?;
        sqlx::query("UPDATE agent_profiles SET inbox_claimed_by = 'other-worker' WHERE id = $1")
            .bind(agent_id)
            .execute(pool)
            .await?;
        let settled = settle_turn(
            &ctx,
            &agent,
            main,
            unowned_run.id,
            &[],
            &[],
            None,
            &loka_shared::context::SentContext::default(),
            &Rewind::None,
            &BTreeMap::new(),
            CliResult {
                output: "Stolen claim reply must not post".into(),
                session_id: Some("stolen-cli".into()),
                cost_usd: 0.1,
                exit_code: 0,
                usage: Usage { input_tokens: 100, cached_input_tokens: 0, output_tokens: 50, context_tokens: 50_000, ..Default::default() },
                checkpoint: None,
            },
            0,
            0,
            Instant::now(),
            None,
        )
        .await?;
        assert_eq!(settled, TurnSettlement::Lost);
        let unowned_status: String = sqlx::query_scalar("SELECT status FROM session_runs WHERE id = $1").bind(unowned_run.id).fetch_one(pool).await?;
        assert_eq!(unowned_status, "failed");
        let (cli_id, ctx_tokens): (Option<String>, i64) =
            sqlx::query_as("SELECT cli_session_id, context_tokens::bigint FROM agent_sessions WHERE id = $1").bind(session_id).fetch_one(pool).await?;
        assert_eq!((cli_id, ctx_tokens), (None, 0));
        let replies: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE agent_id = $1 AND author_kind = 'agent'")
            .bind(agent_id)
            .fetch_one(pool)
            .await?;
        assert_eq!(replies, 0);

        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(pool).await?;
        Ok(())
    }
}
