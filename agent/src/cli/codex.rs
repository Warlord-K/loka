use std::path::{Path, PathBuf};

use anyhow::Result;
use futures_util::future::BoxFuture;
use serde_json::{json, Value};

use super::adapter::{
    env_dir, CliCapabilities, CliRuntimeAdapter, InterruptStrategy, McpStrategy, PreflightProbe,
    SetupActivitySource, SetupMcpSource, SetupScanSpec, StoredTranscriptRoots, TranscriptKind,
    WarmPrepared,
};
use super::{CliOptions, CliResult};

pub struct CodexAdapter;

pub static ADAPTER: CodexAdapter = CodexAdapter;

const EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh"];

const CAPABILITIES: CliCapabilities = CliCapabilities {
    supports_resume: true,
    supports_fork: true,
    steerable: true,
    native_steer: true,
    interrupt_strategy: InterruptStrategy::NativeControl,
    summarized_thinking: true,
    mcp_strategy: McpStrategy::InlineCliOverrides,
    transcript_kind: TranscriptKind::Jsonl,
    honours_read_only: true,
    warm_sessions: true,
    warm_reports_usage: true,
    warm_uses_acp: false,
    warm_direct_sessions: false,
    explicit_compaction_run: true,
    preassigns_session_id: false,
    uses_key_proxy: true,
    cmd_hub_hook: None,
    supports_host_exec_broker: false,
    supports_checkpointed_storage: false,
    needs_skill_readable_files: false,
    supports_vertex_adc_file: false,
    always_report_in_tools_check: true,
    effort_levels: EFFORTS,
    supports_native_persistent_reasoning: false,
};

impl CliRuntimeAdapter for CodexAdapter {
    fn name(&self) -> &'static str {
        "codex"
    }

    fn binary_name(&self) -> &'static str {
        "codex"
    }

    fn capabilities(&self) -> &'static CliCapabilities {
        &CAPABILITIES
    }

    fn preflight(&self) -> PreflightProbe {
        PreflightProbe {
            bin: "codex",
            args: &["--version"],
            is_login_probe: false,
            hint: "install @openai/codex and run `codex login`",
        }
    }

    fn run<'a>(&'a self, opts: CliOptions<'a>) -> BoxFuture<'a, Result<CliResult>> {
        Box::pin(crate::codex::run(opts))
    }

    fn discover_models(&self) -> BoxFuture<'_, Result<Vec<crate::model_catalog::ModelOption>>> {
        Box::pin(async {
            let mut cmd = crate::model_catalog::command("codex")?;
            cmd.arg("app-server");
            let requests = [
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "clientInfo": { "name": "loka", "version": env!("CARGO_PKG_VERSION") }
                    }
                }),
                json!({ "jsonrpc": "2.0", "method": "initialized" }),
                json!({ "jsonrpc": "2.0", "id": 2, "method": "model/list", "params": {} }),
            ];
            let response = crate::model_catalog::converse(cmd, &requests, |v| {
                v.get("id").and_then(Value::as_i64) == Some(2)
            })
            .await?;
            anyhow::ensure!(
                response.pointer("/result/data").is_some_and(Value::is_array),
                "Codex returned no model list"
            );
            Ok(crate::model_catalog::parse_codex(&response))
        })
    }

    fn check_tool_status(&self) -> BoxFuture<'_, Option<Value>> {
        Box::pin(async { Some(crate::tools_check::by_exit("codex", &["login", "status"]).await) })
    }

    fn session_id_from_init<'a>(&self, event: &'a Value) -> Option<&'a str> {
        if event.get("type").and_then(Value::as_str) == Some("thread.started") {
            event.get("thread_id").and_then(Value::as_str)
        } else {
            None
        }
    }

    fn spawn_warm<'a>(
        &'a self,
        opts: &'a CliOptions<'a>,
        _prepared: WarmPrepared,
    ) -> BoxFuture<'a, Result<crate::world::warm::WarmProc>> {
        Box::pin(async move {
            Ok(crate::world::warm::WarmProc::Codex(
                crate::codex::app_server::AppServer::spawn(opts).await?,
            ))
        })
    }

    fn locate_transcript_file<'a>(
        &self,
        roots: &'a crate::transcripts::confinement::TranscriptRoots,
        session_id: &str,
    ) -> Option<(&'a Path, PathBuf)> {
        let root = roots.codex_sessions.as_deref()?;
        let found = crate::transcripts::confinement::find_codex_file(root, session_id)?;
        Some((root, found))
    }

    fn transcript_parser(&self) -> Option<crate::transcripts::Parser> {
        Some(crate::transcripts::Parser::codex())
    }

    fn has_stored_transcript(&self, storage: &StoredTranscriptRoots<'_>, session_id: &str) -> bool {
        match storage.codex_dir {
            Some(codex) => crate::codex::find_rollout(&codex.join("sessions"), session_id).is_some(),
            None => true,
        }
    }

    fn keeps_stored_sessions(&self, storage: &StoredTranscriptRoots<'_>) -> bool {
        storage.codex_dir.is_some()
    }

    fn setup_scan(&self) -> Option<SetupScanSpec> {
        let codex_dir = env_dir("CODEX_HOME", ".codex");
        Some(SetupScanSpec {
            display_name: "Codex",
            activity_source: SetupActivitySource::TranscriptsDir(codex_dir.join("sessions")),
            mcp_source: SetupMcpSource::CodexToml {
                config_path: codex_dir.join("config.toml"),
            },
            global_instruction_file: Some(codex_dir.join("AGENTS.md")),
            repo_instruction_file: Some("AGENTS.md"),
        })
    }

    #[cfg(test)]
    fn parse_contract_stream(
        &self,
        lines: &[String],
    ) -> (Vec<super::StreamEvent>, Option<String>, super::Usage) {
        crate::codex::parse_contract_stream(lines)
    }
}
