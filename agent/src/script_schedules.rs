use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use loka_shared::script_schedules::{output_hash, ScriptJob, ScriptResult, MAX_OUTPUT_BYTES};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::sandbox_wrap;

async fn read_capped<R: AsyncReadExt + Unpin>(mut reader: R, cap: usize) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut buf = [0u8; 2048];
    let mut truncated = false;
    loop {
        match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                if out.len() < cap {
                    let take = (cap - out.len()).min(n);
                    out.extend_from_slice(&buf[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (out, truncated)
}

async fn join_capped(handle: tokio::task::JoinHandle<(Vec<u8>, bool)>) -> (Vec<u8>, bool) {
    let abort = handle.abort_handle();
    match tokio::time::timeout(Duration::from_secs(2), handle).await {
        Ok(Ok(data)) => data,
        Ok(Err(_)) => (Vec::new(), false),
        Err(_) => {
            abort.abort();
            (Vec::new(), true)
        }
    }
}

pub async fn run(job: &ScriptJob) -> ScriptResult {
    let working_dir = match job.spec.cwd.as_deref() {
        Some(path) => PathBuf::from(path),
        None => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    };
    if !working_dir.is_dir() {
        return ScriptResult::failed(format!("working directory {} does not exist", working_dir.display()));
    }
    let mut cmd = Command::new("/bin/sh");
    cmd.arg("-c")
        .arg(&job.spec.command)
        .current_dir(&working_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let spec = sandbox_wrap::Spec {
        working_dir,
        read_only: true,
        hide_github_logins: true,
        ..Default::default()
    };
    let (cmd, _temp) = match sandbox_wrap::wrap("script", cmd, &spec, &BTreeMap::new()) {
        Ok(wrapped) => wrapped,
        Err(err) => return ScriptResult::failed(format!("sandbox unavailable for script schedule: {}", loka_shared::cli_errors::chain(&err))),
    };
    run_command(cmd, Duration::from_secs(job.spec.timeout_secs), job.spec.timeout_secs).await
}

async fn run_command(mut cmd: Command, timeout: Duration, reported_timeout_secs: u64) -> ScriptResult {
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => return ScriptResult::failed(format!("could not start script: {err}")),
    };
    let child_pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_task = tokio::spawn(async move {
        match stdout {
            Some(r) => read_capped(r, MAX_OUTPUT_BYTES).await,
            None => (Vec::new(), false),
        }
    });
    let err_task = tokio::spawn(async move {
        match stderr {
            Some(r) => read_capped(r, MAX_OUTPUT_BYTES).await,
            None => (Vec::new(), false),
        }
    });
    let wait_result = tokio::time::timeout(timeout, child.wait()).await;
    let (exit_code, timed_out, error) = match wait_result {
        Ok(Ok(status)) => (status.code().unwrap_or(-1), false, None),
        Ok(Err(err)) => (-1, false, Some(format!("script wait failed: {err}"))),
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = child_pid {
                unsafe {
                    libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
                }
            }
            let _ = child.kill().await;
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
            (-1, true, Some(format!("script timed out after {reported_timeout_secs}s")))
        }
    };
    let (stdout_bytes, out_trunc) = join_capped(out_task).await;
    let (stderr_bytes, err_trunc) = join_capped(err_task).await;
    let mut combined = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let stderr_text = String::from_utf8_lossy(&stderr_bytes);
    if !stderr_text.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&stderr_text);
    }
    let mut truncated = out_trunc || err_trunc;
    if combined.len() > MAX_OUTPUT_BYTES {
        let mut cut = MAX_OUTPUT_BYTES;
        while cut > 0 && !combined.is_char_boundary(cut) {
            cut -= 1;
        }
        combined.truncate(cut);
        truncated = true;
    }
    let hash = output_hash(&combined);
    ScriptResult {
        exit_code,
        output: combined,
        output_hash: hash,
        timed_out,
        truncated,
        error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[tokio::test]
    async fn timed_out_script_with_backgrounded_grandchild_returns_promptly() {
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c")
            .arg("sleep 30 & wait")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let started = Instant::now();
        let result = run_command(cmd, Duration::from_millis(250), 5).await;
        assert!(started.elapsed() < Duration::from_secs(3), "took {:?}", started.elapsed());
        assert!(result.timed_out, "{result:?}");
        assert_eq!(result.exit_code, -1);
    }
}
