use chrono::{TimeZone, Utc};
use loka_shared::conditional_schedules::QuestWaitView;
use loka_shared::models::AgentTask;
use loka_shared::reports::Report;
use loka_shared::runners::RunnerView;
use loka_shared::todos::Todo;
use loka_shared::world::{AgentMessage, SessionRun, SessionRunView, WorldAgent, WorldEvent};
use serde_json::{json, Value};
use std::path::PathBuf;
use uuid::Uuid;

fn fixed_uuid(n: u128) -> Uuid {
    Uuid::from_u128(0x11111111_2222_4333_8444_000000000000 + n)
}

fn fixed_time(secs: i64) -> chrono::DateTime<Utc> {
    Utc.timestamp_opt(1_796_980_000 + secs, 0).single().unwrap()
}

fn canonical_bundle() -> Value {
    let org_id = fixed_uuid(1);
    let user_id = fixed_uuid(2);
    let agent_id = fixed_uuid(3);
    let runner_id = fixed_uuid(4);
    let task_id = fixed_uuid(5);
    let session_id = fixed_uuid(6);
    let run_id = fixed_uuid(7);
    let message_id = fixed_uuid(8);
    let report_id = fixed_uuid(9);
    let todo_id = fixed_uuid(10);
    let wait_id = fixed_uuid(11);
    let created = fixed_time(0);
    let updated = fixed_time(120);
    let expires = fixed_time(900);

    let agent = WorldAgent {
        id: agent_id,
        slug: "abhi".into(),
        name: "Abhi".into(),
        avatar_emoji: "A".into(),
        cli: "claude".into(),
        model: "sonnet".into(),
        system_prompt_addendum: Some("Stay concise.".into()),
        persona: Some("Calm builder".into()),
        role: "coder".into(),
        look: json!({ "species": "human", "palette": "slate" }),
        gear: json!([]),
        status: "thinking".into(),
        status_detail: Some("Running verification".into()),
        owner_user_id: Some(user_id),
        visibility: "private".into(),
        paused_reason: None,
        archived_at: None,
        archive_delete_at: None,
        tags: vec!["core".into(), "world".into()],
        expertise: Some("Rust and TypeScript".into()),
        runner_id: Some(runner_id),
        runner_name: Some("Studio Mac".into()),
        created_at: created,
        revoked_powers: vec![],
        approval_mode: "ask".into(),
        reviewer: None,
        daily_budget_usd: Some(25.0),
        daily_token_budget: None,
        org_id: Some(org_id),
        quest_context: "fresh".into(),
        asking: "balanced".into(),
        crew_variants: json!([]),
        is_main: true,
        jobs: json!([
            {
                "run_id": run_id,
                "session_id": session_id,
                "task_id": task_id,
                "kind": "task",
                "status": "running",
                "title": "Verify DTO parity",
                "activity": "Checking schemas",
                "waiting": null,
                "started_at": created
            }
        ]),
    };

    let task = AgentTask {
        id: task_id,
        user_id,
        assignee_user_id: Some(user_id),
        title: "Verify DTO parity".into(),
        description: Some("Lock Rust and TS shapes together.".into()),
        repo: Some("acme/castle".into()),
        kind: "code".into(),
        output_target: Some("pr".into()),
        output_ref: None,
        source: Some("chat".into()),
        parent_task_id: None,
        target_branch: Some("main".into()),
        status: "in_progress".into(),
        priority: "high".into(),
        position: 1.0,
        branch: Some("dto-parity".into()),
        pr_url: Some("https://github.com/acme/castle/pull/365".into()),
        pr_number: Some(365),
        plan_content: None,
        result_content: None,
        feedback: None,
        not_before: None,
        agent_session_id: Some("cli-sess-42".into()),
        error_message: None,
        cli: Some("claude".into()),
        model: Some("sonnet".into()),
        task_number: Some(42),
        cost_usd: 0.42,
        external_source: None,
        external_id: None,
        external_url: None,
        slack_channel: None,
        slack_thread_ts: None,
        assigned_agent_id: Some(agent_id),
        planner_agent_id: None,
        implementer_agent_id: Some(agent_id),
        reviewer_agent_id: None,
        orchestrator: None,
        policy_matches: None,
        created_at: Some(created),
        updated_at: Some(updated),
        started_at: Some(created),
        completed_at: None,
        time_limit_secs: Some(3600),
        org_id: Some(org_id),
        past_prs: None,
        continue_from_task_id: None,
        capability_grant: None,
        handoff_note: Some("Ready for verification".into()),
    };

    let run = SessionRun {
        id: run_id,
        session_id,
        agent_id,
        task_id: Some(task_id),
        kind: "task".into(),
        status: "running".into(),
        fork_from: None,
        prompt: "Run contract checks".into(),
        output: Some("All checks passed".into()),
        error: None,
        timeout_secs: 1800,
        cost_usd: 0.15,
        input_tokens: 2400,
        cached_input_tokens: 1800,
        cache_usage_measured: true,
        cache_write_input_tokens: Some(300),
        output_tokens: 450,
        stable_head_fingerprint: Some("ignored-on-wire".into()),
        created_at: created,
        started_at: Some(created),
        finished_at: None,
        request: Some(json!({ "from": "Ana", "text": "Verify contracts" })),
        cli_backend: Some("claude".into()),
        cli_session_id: Some("cli-sess-42".into()),
        transcript_span: None,
    };

    let ui_card = json!({
        "root": "summary",
        "elements": {
            "summary": {
                "type": "Card",
                "props": {
                    "title": "Contract Gate",
                    "subtitle": "All lanes green"
                },
                "children": ["metric_row"]
            },
            "metric_row": {
                "type": "Metric",
                "props": {
                    "label": "Pass Rate",
                    "value": "100%",
                    "hint": "Warm run"
                }
            }
        }
    });

    let message = AgentMessage {
        id: message_id,
        agent_id,
        session_id: Some(session_id),
        run_id: Some(run_id),
        author_kind: "agent".into(),
        author_user_id: None,
        author_agent_id: Some(agent_id),
        body: "Verification complete.".into(),
        created_at: updated,
        session_role: Some("task".into()),
        meta: json!({
            "kind": "ui",
            "title": "Contract Gate",
            "status": "done",
            "task_id": task_id,
            "ui": ui_card
        }),
        edited_at: None,
        reply_to: None,
        reply_count: 0,
        last_reply_at: None,
        reply_authors: None,
        seen_at: Some(updated),
        kind: String::new(),
        asked_by_session: None,
        answered_by: None,
        routes_to: None,
        decision_status: None,
    };

    let event = WorldEvent {
        seq: 101,
        event_type: "task.updated".into(),
        agent_id: Some(agent_id),
        session_id: Some(session_id),
        run_id: Some(run_id),
        task_id: Some(task_id),
        actor_user_id: Some(user_id),
        payload: json!({ "status": "in_progress", "quiet": false }),
        created_at: updated,
        org_id: Some(org_id),
        quest_scope: None,
    };

    let runner = RunnerView {
        id: runner_id,
        name: "Studio Mac".into(),
        platform: "macos".into(),
        status: "online".into(),
        last_seen_at: Some(updated),
        owner_user_id: user_id,
        capabilities: json!({ "clis": ["claude", "codex", "omp"] }),
        created_at: created,
        shared: false,
        screen_access: true,
        app_control: false,
    };

    let workspace = Report {
        id: report_id,
        owner_user_id: user_id,
        author_agent_id: Some(agent_id),
        author_user_id: None,
        title: "Phase 0 Board".into(),
        slug: "phase-0-board".into(),
        body: "Live workspace overview".into(),
        tags: vec!["phase-0".into()],
        folder: "plans/loka".into(),
        pinned: true,
        visibility: "private".into(),
        links: vec![],
        revision: 3,
        task_id: Some(task_id),
        created_at: created,
        updated_at: updated,
        org_id: Some(org_id),
        kind: "canvas".into(),
        canvas: Some(json!({
            "items": [
                {
                    "id": "item-1",
                    "kind": "note",
                    "x": 120.0,
                    "y": 80.0,
                    "w": 280.0,
                    "h": 140.0,
                    "title": "Pre-merge gate",
                    "text": "Keep verify.sh under 45s warm"
                }
            ],
            "edges": [
                {
                    "id": "edge-1",
                    "from": "item-1",
                    "to": "item-1",
                    "label": "checks"
                }
            ]
        })),
        practice: None,
        challenge_id: None,
        channel_id: None,
        format: "markdown".into(),
        share_token: Some("never-serialized".into()),
    };

    let todo = Todo {
        id: todo_id,
        owner_user_id: user_id,
        text: "Review Phase 0 PR 0.4".into(),
        priority: 1,
        position: Some(100.0),
        added_by_agent: Some(agent_id),
        added_by_user: None,
        source: Some(json!({ "kind": "quest", "id": task_id })),
        due_at: Some(expires),
        nudge_at: None,
        nudge_count: 0,
        repeat_nudge: false,
        last_nudged_at: None,
        status: "open".into(),
        done_at: None,
        started_at: None,
        added_at: created,
        updated_at: updated,
        proposals: serde_json::to_value(vec![loka_shared::todos::Proposal {
            kind: "task".into(),
            label: "Run verify.sh".into(),
            agent: Some("Abhi".into()),
            repo: Some("acme/castle".into()),
            body: "Run ./scripts/verify.sh before merge".into(),
            ..loka_shared::todos::Proposal::default()
        }])
        .unwrap(),
        decision: None,
    };

    let quest_wait = QuestWaitView {
        id: wait_id,
        task_id,
        session_id,
        reason: "Waiting for CI pipeline".into(),
        kind: "http".into(),
        interval_secs: 60,
        checks_run: 2,
        last_checked_at: Some(updated),
        last_signal_state: "waiting".into(),
        last_signal_summary: Some("HTTP 200 pending".into()),
        condition_summary: "json path status == green".into(),
        expires_at: expires,
        created_at: created,
    };

    let roundtrip_agent: WorldAgent = serde_json::from_value(serde_json::to_value(&agent).unwrap()).unwrap();
    let roundtrip_task: AgentTask = serde_json::from_value(serde_json::to_value(&task).unwrap()).unwrap();
    let roundtrip_run: SessionRun = serde_json::from_value(serde_json::to_value(&run).unwrap()).unwrap();
    let roundtrip_message: AgentMessage = serde_json::from_value(serde_json::to_value(&message).unwrap()).unwrap();
    let roundtrip_event: WorldEvent = serde_json::from_value(serde_json::to_value(&event).unwrap()).unwrap();
    let roundtrip_runner: RunnerView = serde_json::from_value(serde_json::to_value(&runner).unwrap()).unwrap();
    let roundtrip_workspace: Report = serde_json::from_value(serde_json::to_value(&workspace).unwrap()).unwrap();
    let roundtrip_todo: Todo = serde_json::from_value(serde_json::to_value(&todo).unwrap()).unwrap();
    let roundtrip_wait: QuestWaitView = serde_json::from_value(serde_json::to_value(&quest_wait).unwrap()).unwrap();

    assert_eq!(roundtrip_agent.id, agent_id);
    assert_eq!(roundtrip_task.id, task_id);
    assert!(roundtrip_run.stable_head_fingerprint.is_none());
    assert_eq!(roundtrip_message.id, message_id);
    assert_eq!(roundtrip_event.seq, 101);
    assert_eq!(roundtrip_runner.id, runner_id);
    assert!(roundtrip_workspace.share_token.is_none());
    assert_eq!(roundtrip_todo.id, todo_id);
    assert_eq!(roundtrip_wait.id, wait_id);
    let run_view = SessionRunView {
        run: roundtrip_run,
        retryable: false,
        retry_mode: None,
        steered_into: None,
        interrupt: false,
        waiting_for: None,
    };

    json!({
        "agent": roundtrip_agent,
        "task": roundtrip_task,
        "run": run_view,
        "message": roundtrip_message,
        "event": roundtrip_event,
        "runner": roundtrip_runner,
        "ui_card": ui_card,
        "workspace": roundtrip_workspace,
        "todo": roundtrip_todo,
        "quest_wait": roundtrip_wait
    })
}

fn fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("dto_parity.json")
}

#[test]
fn canonical_dto_parity_fixture_matches_rust_wire_serialization() {
    let actual = canonical_bundle();
    let serialized = format!("{}\n", serde_json::to_string_pretty(&actual).unwrap());
    let path = fixture_path();
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(&path, &serialized).unwrap();
    }
    let expected_raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("missing {}: {e} (run with UPDATE_GOLDEN=1 to generate)", path.display()));
    let expected: Value = serde_json::from_str(&expected_raw).unwrap();
    assert_eq!(actual, expected, "Rust DTO serialization drifted from {}", path.display());
}
