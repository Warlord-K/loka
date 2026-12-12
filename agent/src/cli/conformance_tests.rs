use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use serde_json::json;

use super::adapter::{InterruptStrategy, McpStrategy};
use super::{
    compaction_run, honours_read_only, registry, session_id_from_init, steerable, Approval,
    CliOptions, SteerSlot, StoredTranscriptRoots, StreamEvent, TranscriptKind, COMPACT_PROMPT,
};
use crate::transcripts::confinement::{open_transcript, TranscriptRoots};
use crate::transcripts::{supports_jsonl_span, TranscriptStart};
use loka_shared::transcripts::TranscriptSpan;

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "loka-adapter-conformance-{label}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn registry_covers_every_agent_cli_and_round_trips() {
    let all = registry().all();
    assert_eq!(all.len(), loka_shared::backends::AGENT_CLIS.len());
    assert_eq!(all.len(), loka_shared::backends::BACKEND_META.len());

    let mut names = BTreeSet::new();
    for adapter in all {
        assert!(names.insert(adapter.name()), "duplicate adapter {}", adapter.name());
        assert!(loka_shared::backends::is_agent_cli(adapter.name()));
        let found = registry().for_cli(adapter.name()).expect("registered adapter");
        assert_eq!(found.name(), adapter.name());

        let meta = loka_shared::backends::meta(adapter.name()).expect("shared backend meta");
        assert_eq!(meta.id, adapter.name());
        assert!(!meta.default_model.is_empty(), "{}: empty default_model", adapter.name());
        assert_eq!(meta.preassigns_session_id, adapter.capabilities().preassigns_session_id, "{}", adapter.name());
        assert_eq!(meta.supports_vertex_keys, adapter.capabilities().supports_vertex_adc_file, "{}", adapter.name());
    }

    for cli in loka_shared::backends::AGENT_CLIS {
        assert!(registry().for_cli(cli).is_some(), "missing adapter for {cli}");
        assert!(loka_shared::backends::meta(cli).is_some(), "missing shared meta for {cli}");
    }
    assert!(registry().for_cli("nonexistent-cli").is_none());
    assert_eq!(registry().default_adapter().name(), "claude");
    assert_eq!(registry().for_cli_or_default("nonexistent-cli").name(), "claude");
}

#[test]
fn all_adapters_satisfy_binary_preflight_and_capability_contracts() {
    let mut mcp_strategies = BTreeSet::new();

    for adapter in registry().all() {
        let name = adapter.name();
        let caps = adapter.capabilities();
        let probe = adapter.preflight();

        assert!(!adapter.binary_name().is_empty(), "{name}: empty binary_name");
        assert_eq!(probe.bin, adapter.binary_name(), "{name}: preflight bin mismatch");
        assert!(!probe.args.is_empty(), "{name}: preflight args empty");
        assert!(!probe.hint.is_empty(), "{name}: preflight hint empty");
        assert!(!probe.hint.contains('\u{2014}'), "{name}: em dash in hint");

        assert!(caps.supports_resume, "{name}: must support resume");
        assert!(caps.supports_fork, "{name}: must support fork");
        assert!(caps.steerable, "{name}: must be steerable");
        assert!(caps.honours_read_only, "{name}: must honour read-only");
        assert!(caps.warm_sessions, "{name}: must support warm sessions");

        assert_eq!(steerable(name), caps.steerable, "{name}: steerable mismatch");
        assert_eq!(honours_read_only(name), caps.honours_read_only, "{name}: honours_read_only mismatch");
        assert_eq!(crate::world::warm::supports(name), caps.warm_sessions, "{name}: warm::supports mismatch");
        assert_eq!(crate::world::warm::reports_usage(name), caps.warm_reports_usage, "{name}: warm::reports_usage mismatch");
        assert_eq!(crate::cmd_hub::Hook::for_backend(name), caps.cmd_hub_hook, "{name}: cmd_hub hook mismatch");
        assert_eq!(supports_jsonl_span(name), caps.transcript_kind == TranscriptKind::Jsonl, "{name}: jsonl span mismatch");

        match caps.interrupt_strategy {
            InterruptStrategy::NativeControl | InterruptStrategy::AbortThenSteer => {
                assert!(caps.native_steer, "{name}: native interrupt strategy requires native_steer");
            }
            InterruptStrategy::StopAndResume => {
                assert!(!caps.native_steer, "{name}: StopAndResume implies relay steering");
            }
        }

        let strategy_tag = match caps.mcp_strategy {
            McpStrategy::TempConfigFile => "temp_config_file",
            McpStrategy::InlineCliOverrides => "inline_cli_overrides",
            McpStrategy::PluginDirectory => "plugin_directory",
            McpStrategy::PerRunConfigDir => "per_run_config_dir",
            McpStrategy::RunConfigFile => "run_config_file",
        };
        assert!(mcp_strategies.insert(strategy_tag), "{name}: duplicate MCP strategy {strategy_tag}");

        let unique_efforts: BTreeSet<&str> = caps.effort_levels.iter().copied().collect();
        assert_eq!(unique_efforts.len(), caps.effort_levels.len(), "{name}: duplicate effort levels");
        assert!(caps.effort_levels.iter().all(|e| !e.is_empty()), "{name}: empty effort level");
        if name != "cursor" {
            for level in ["low", "medium", "high"] {
                assert!(caps.effort_levels.contains(&level), "{name}: missing effort {level}");
            }
        }

        assert_eq!(
            adapter.supports_warm_model("arbitrary-model"),
            crate::world::warm::supports_model(name, "arbitrary-model"),
            "{name}: warm::supports_model mismatch"
        );
        if caps.warm_uses_acp {
            assert_eq!(
                adapter.supports_warm_model("arbitrary-model"),
                crate::acp::offers("arbitrary-model"),
                "{name}: ACP warm model gate"
            );
        } else {
            assert!(adapter.supports_warm_model("arbitrary-model"), "{name}: non-ACP warm supports arbitrary model");
        }

        assert!(adapter.brokers_github(Approval::Full), "{name}: must broker github in Full");
        assert!(adapter.brokers_github(Approval::Auto), "{name}: must broker github in Auto");
        assert_eq!(
            adapter.brokers_github(Approval::ReadOnly),
            name != "omp",
            "{name}: ReadOnly github broker mismatch"
        );

        let dir = PathBuf::from(".");
        let opts = CliOptions {
            working_dir: &dir,
            prompt: COMPACT_PROMPT,
            system_prompt: None,
            allowed_tools: None,
            max_turns: 1,
            model: "sonnet",
            mcp_config_json: None,
            session_id: Some("sid-1"),
            resume: true,
            event_tx: None,
            image_paths: Vec::new(),
            fork: false,
            lean: true,
            effort: None,
            fast: false,
            environment: Default::default(),
            mcp_has_secrets: false,
            sensitive: false,
            rewind_to: None,
            approval: Approval::Full,
            steer: SteerSlot::default(),
            omp_models: None,
            provider_keys: Default::default(),
            readable_files: Vec::new(),
        };
        assert_eq!(compaction_run(name, &opts), caps.explicit_compaction_run, "{name}: compaction_run mismatch");
    }

    assert_eq!(
        registry().for_cli("omp").unwrap().capabilities().interrupt_strategy,
        InterruptStrategy::AbortThenSteer
    );
    assert_eq!(
        registry().for_cli("claude").unwrap().capabilities().interrupt_strategy,
        InterruptStrategy::NativeControl
    );
    assert_eq!(
        registry().for_cli("codex").unwrap().capabilities().interrupt_strategy,
        InterruptStrategy::NativeControl
    );
}

#[test]
fn all_adapters_init_session_id_and_stream_contract() {
    let init_claude = json!({"type": "system", "subtype": "init", "session_id": "s-init"});
    let init_codex = json!({"type": "thread.started", "thread_id": "t-init"});
    let unrelated = json!({"type": "assistant", "session_id": "ignored"});

    for adapter in registry().all() {
        let name = adapter.name();
        assert_eq!(session_id_from_init(name, &unrelated), None, "{name}: unrelated event");
        match name {
            "claude" | "cursor" => {
                assert_eq!(session_id_from_init(name, &init_claude), Some("s-init"), "{name}");
                assert_eq!(session_id_from_init(name, &init_codex), None, "{name}");
            }
            "codex" => {
                assert_eq!(session_id_from_init(name, &init_codex), Some("t-init"), "{name}");
                assert_eq!(session_id_from_init(name, &init_claude), None, "{name}");
            }
            _ => {
                assert_eq!(session_id_from_init(name, &init_claude), None, "{name}");
                assert_eq!(session_id_from_init(name, &init_codex), None, "{name}");
            }
        }

        let lines: Vec<String> = match name {
            "claude" => vec![
                r#"{"type":"system","subtype":"init","session_id":"c-1"}"#.into(),
                r#"{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"done"}],"usage":{"input_tokens":10,"cache_read_input_tokens":5,"cache_creation_input_tokens":2,"output_tokens":4}}}"#.into(),
                r#"{"type":"result","session_id":"c-1","result":"done","total_cost_usd":0.01,"usage":{"input_tokens":10,"cache_read_input_tokens":5,"cache_creation_input_tokens":2,"output_tokens":4}}"#.into(),
            ],
            "codex" => vec![
                r#"{"type":"thread.started","thread_id":"c-1"}"#.into(),
                r#"{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"done"}}"#.into(),
                r#"{"type":"turn.completed","usage":{"input_tokens":15,"cached_input_tokens":5,"output_tokens":4}}"#.into(),
            ],
            "cursor" => vec![
                r#"{"type":"system","subtype":"init","session_id":"c-1"}"#.into(),
                r#"{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}"#.into(),
                r#"{"type":"result","session_id":"c-1","result":"done","usage":{"inputTokens":10,"cacheReadTokens":5,"cacheWriteTokens":2,"outputTokens":4}}"#.into(),
            ],
            "omp" => vec![
                r#"{"type":"session","id":"c-1"}"#.into(),
                r#"{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"usage":{"input":10,"cacheRead":5,"cacheWrite":2,"output":4,"cost":{"total":0.01}}}}"#.into(),
            ],
            "opencode" => vec![
                r#"{"type":"text","sessionID":"c-1","part":{"messageID":"m1","text":"done"}}"#.into(),
                r#"{"type":"step_finish","sessionID":"c-1","part":{"messageID":"m1","cost":0.01,"tokens":{"input":10,"output":4,"reasoning":0,"cache":{"read":5,"write":2}}}}"#.into(),
            ],
            _ => unreachable!(),
        };
        let (events, sid, usage) = adapter.parse_contract_stream(&lines);
        assert_eq!(sid.as_deref(), Some("c-1"), "{name}: session id");
        assert!(
            events.iter().any(|e| matches!(e, StreamEvent::SessionStarted { session_id } if session_id == "c-1")),
            "{name}: missing SessionStarted"
        );
        assert!(usage.input_tokens > 0 && usage.output_tokens > 0, "{name}: usage missing");
    }
}

#[test]
fn all_adapters_transcript_and_storage_contracts() {
    let base = temp_dir("transcripts");
    let root = base.join("runner");
    let claude_dir = base.join("claude");
    let claude_proj = claude_dir.join("projects/-Users-test-repo");
    let codex_dir = base.join("codex");
    let codex_day = codex_dir.join("sessions/2026/12/11");
    let omp_sessions = root.join("omp/sessions");
    let cursor_dir = base.join("cursor");
    let thread_id = "11111111-2222-3333-4444-555555555555";
    let cursor_chat = cursor_dir.join("chats/0123456789abcdef0123456789abcdef").join(thread_id);

    for dir in [&claude_proj, &codex_day, &omp_sessions, &cursor_chat] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(claude_proj.join(format!("{thread_id}.jsonl")), "{}\n").unwrap();
    fs::write(codex_day.join(format!("rollout-2026-12-11T10-00-00-{thread_id}.jsonl")), "{}\n").unwrap();
    fs::write(omp_sessions.join(format!("2026-12-11_{thread_id}.jsonl")), "{}\n").unwrap();
    fs::write(cursor_chat.join("store.db"), b"sqlite").unwrap();

    let roots = TranscriptRoots {
        claude_projects: Some(claude_dir.join("projects")),
        codex_sessions: Some(codex_dir.join("sessions")),
        omp_sessions: Some(omp_sessions.clone()),
        cursor_dir: Some(cursor_dir.clone()),
        forbidden_prefixes: Vec::new(),
    };
    let stored = StoredTranscriptRoots {
        root: &root,
        claude_dir: &claude_dir,
        codex_dir: Some(&codex_dir),
        cursor_dir: Some(&cursor_dir),
    };
    let span = TranscriptSpan {
        start_byte: Some(42),
        end_byte: Some(84),
        start_root: Some("root-1".into()),
        ..Default::default()
    };

    for adapter in registry().all() {
        let name = adapter.name();
        let kind = adapter.capabilities().transcript_kind;

        assert_eq!(adapter.transcript_parser().is_some(), kind == TranscriptKind::Jsonl, "{name}: parser parity");

        match kind {
            TranscriptKind::Jsonl => {
                assert_eq!(adapter.transcript_start_from_span(Some(&span)), Some(TranscriptStart::Byte(42)), "{name}");
                assert!(adapter.locate_transcript_file(&roots, thread_id).is_some(), "{name}: locate transcript");
                assert!(open_transcript(&roots, name, thread_id).is_some(), "{name}: confined open");
                assert!(open_transcript(&roots, name, "../escape").is_none(), "{name}: traversal blocked");
                assert!(adapter.has_stored_transcript(&stored, thread_id), "{name}: stored present");
                assert!(!adapter.has_stored_transcript(&stored, "00000000-0000-0000-0000-000000000000"), "{name}: stored absent");
                assert!(adapter.keeps_stored_sessions(&stored), "{name}: keeps sessions");
            }
            TranscriptKind::CursorSqlite => {
                assert_eq!(
                    adapter.transcript_start_from_span(Some(&span)),
                    Some(TranscriptStart::CursorRoot(Some("root-1".into()))),
                    "{name}"
                );
                assert!(adapter.locate_transcript_file(&roots, thread_id).is_none(), "{name}");
                assert!(adapter.has_stored_transcript(&stored, thread_id), "{name}: stored present");
                assert!(!adapter.has_stored_transcript(&stored, "00000000-0000-0000-0000-000000000000"), "{name}: stored absent");
                assert!(adapter.keeps_stored_sessions(&stored), "{name}: keeps sessions");
            }
            TranscriptKind::None => {
                assert_eq!(adapter.transcript_start_from_span(Some(&span)), None, "{name}");
                assert!(adapter.locate_transcript_file(&roots, thread_id).is_none(), "{name}");
                assert!(!adapter.keeps_stored_sessions(&stored), "{name}: does not keep sessions");
            }
        }
    }

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn all_adapters_setup_scan_and_env_validation_contracts() {
    for adapter in registry().all() {
        let name = adapter.name();
        assert!(adapter.validate_runner_environment().is_ok(), "{name}: default env valid");

        match adapter.setup_scan() {
            Some(spec) => {
                assert!(!spec.display_name.is_empty(), "{name}: display name");
                assert_ne!(name, "opencode", "opencode has no setup scan");
            }
            None => {
                assert_eq!(name, "opencode", "{name}: unexpected missing setup_scan");
            }
        }
    }
}
