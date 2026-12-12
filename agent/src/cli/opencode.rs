use anyhow::Result;
use futures_util::future::BoxFuture;
use serde_json::{json, Value};

use super::adapter::{
    CliCapabilities, CliRuntimeAdapter, InterruptStrategy, McpStrategy, PreflightProbe,
    StoredTranscriptRoots, TranscriptKind, WarmPrepared,
};
use super::{CliOptions, CliResult};

pub struct OpenCodeAdapter;

pub static ADAPTER: OpenCodeAdapter = OpenCodeAdapter;

const EFFORTS: &[&str] = &["low", "medium", "high", "max"];

const CAPABILITIES: CliCapabilities = CliCapabilities {
    supports_resume: true,
    supports_fork: true,
    steerable: true,
    native_steer: false,
    interrupt_strategy: InterruptStrategy::StopAndResume,
    summarized_thinking: false,
    mcp_strategy: McpStrategy::RunConfigFile,
    transcript_kind: TranscriptKind::None,
    honours_read_only: true,
    warm_sessions: true,
    warm_reports_usage: true,
    warm_uses_acp: true,
    warm_direct_sessions: false,
    explicit_compaction_run: true,
    preassigns_session_id: false,
    uses_key_proxy: true,
    cmd_hub_hook: Some(crate::cmd_hub::Hook::Shell),
    supports_host_exec_broker: false,
    supports_checkpointed_storage: false,
    needs_skill_readable_files: false,
    supports_vertex_adc_file: false,
    always_report_in_tools_check: false,
    effort_levels: EFFORTS,
    supports_native_persistent_reasoning: false,
};

impl CliRuntimeAdapter for OpenCodeAdapter {
    fn name(&self) -> &'static str {
        loka_shared::backends::OPENCODE
    }

    fn binary_name(&self) -> &'static str {
        "opencode"
    }

    fn capabilities(&self) -> &'static CliCapabilities {
        &CAPABILITIES
    }

    fn preflight(&self) -> PreflightProbe {
        PreflightProbe {
            bin: "opencode",
            args: &["--version"],
            is_login_probe: false,
            hint: "install opencode, set OPENROUTER_API_KEY and WORLD_ENABLE_OPENCODE=1",
        }
    }

    fn run<'a>(&'a self, opts: CliOptions<'a>) -> BoxFuture<'a, Result<CliResult>> {
        Box::pin(crate::opencode::run(opts))
    }

    fn discover_models(&self) -> BoxFuture<'_, Result<Vec<crate::model_catalog::ModelOption>>> {
        Box::pin(async {
            let mut cmd = crate::model_catalog::command("opencode")?;
            cmd.arg("models");
            let text = crate::model_catalog::output(cmd).await?;
            Ok(crate::model_catalog::parse_lines(&text, |line| line.contains('/')))
        })
    }

    fn check_tool_status(&self) -> BoxFuture<'_, Option<Value>> {
        Box::pin(async {
            if !self.is_available_on_runner() {
                return None;
            }
            Some(json!({
                "installed": true,
                "signed_in": std::env::var_os("OPENROUTER_API_KEY").is_some()
            }))
        })
    }

    fn spawn_warm<'a>(
        &'a self,
        opts: &'a CliOptions<'a>,
        _prepared: WarmPrepared,
    ) -> BoxFuture<'a, Result<crate::world::warm::WarmProc>> {
        Box::pin(async move {
            let setup = crate::opencode::acp_setup(opts).await?;
            Ok(crate::world::warm::WarmProc::OpencodeAcp(
                crate::acp::AcpProc::spawn(setup, opts).await?,
            ))
        })
    }

    fn has_stored_transcript(&self, _storage: &StoredTranscriptRoots<'_>, _session_id: &str) -> bool {
        crate::remote_runner::storage::has_opencode_database()
    }

    fn keeps_stored_sessions(&self, _storage: &StoredTranscriptRoots<'_>) -> bool {
        false
    }

    #[cfg(test)]
    fn parse_contract_stream(
        &self,
        lines: &[String],
    ) -> (Vec<super::StreamEvent>, Option<String>, super::Usage) {
        crate::opencode::parse_contract_stream(lines)
    }
}
