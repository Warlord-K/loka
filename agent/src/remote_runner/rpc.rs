use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use loka_shared::transcripts::{ReadTranscriptRequest, RPC_CMD_READ_TRANSCRIPT};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, Semaphore};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tracing::{debug, info, warn};

use super::RunnerApi;

const RPC_FRAME_MAX: usize = 4 * 1024 * 1024;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(20);
const PING_EVERY: Duration = Duration::from_secs(25);
const SILENCE_LIMIT: Duration = Duration::from_secs(90);
const MAX_CONCURRENT_RPCS: usize = 8;

#[derive(Deserialize)]
struct RpcRequest {
    id: u64,
    cmd: String,
    #[serde(default)]
    args: Value,
}

enum Control {
    Ping,
    Close,
}

pub fn spawn(api: RunnerApi) -> tokio::task::JoinHandle<()> {
    tokio::spawn(run_loop(api))
}

async fn run_loop(api: RunnerApi) {
    let mut delay = Duration::from_secs(1);
    let mut announced_down = false;
    loop {
        let started = std::time::Instant::now();
        match connect_and_serve(&api).await {
            Ok(()) => {
                announced_down = false;
                debug!("Runner RPC socket closed cleanly, reconnecting");
            }
            Err(error) => {
                if !announced_down || started.elapsed() > Duration::from_secs(60) {
                    warn!(%error, "Runner RPC socket disconnected, retrying");
                    announced_down = true;
                } else {
                    debug!(%error, "Runner RPC reconnect retry failed");
                }
            }
        }
        if started.elapsed() > Duration::from_secs(30) {
            delay = Duration::from_secs(1);
        }
        tokio::time::sleep(delay).await;
        delay = (delay * 2).min(Duration::from_secs(30));
    }
}

async fn connect_and_serve(api: &RunnerApi) -> anyhow::Result<()> {
    let url = api.rpc_socket_url();
    let token = api.runner_token().to_string();
    serve_url(&url, &token, PING_EVERY, SILENCE_LIMIT).await
}

async fn serve_url(
    url: &str,
    token: &str,
    ping_every: Duration,
    silence_limit: Duration,
) -> anyhow::Result<()> {
    let mut request = url.into_client_request()?;
    request
        .headers_mut()
        .insert("Authorization", format!("Runner {token}").parse()?);
    let config = WebSocketConfig::default()
        .max_message_size(Some(RPC_FRAME_MAX))
        .max_frame_size(Some(RPC_FRAME_MAX));
    let (socket, _) = tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        tokio_tungstenite::connect_async_with_config(request, Some(config), true),
    )
    .await
    .map_err(|_| anyhow::anyhow!("RPC websocket handshake timed out"))??;

    info!("Runner RPC socket connected");
    let (mut write, mut read) = socket.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let (ctrl_tx, mut ctrl_rx) = mpsc::unbounded_channel::<Control>();
    let writer = async move {
        loop {
            tokio::select! {
                frame = out_rx.recv() => match frame {
                    Some(text) => {
                        write.send(Message::Text(text.into())).await?;
                    }
                    None => return Ok::<(), anyhow::Error>(()),
                },
                ctrl = ctrl_rx.recv() => match ctrl {
                    Some(Control::Ping) => {
                        tokio::time::timeout(silence_limit, write.send(Message::Ping(Vec::new().into())))
                            .await
                            .map_err(|_| anyhow::anyhow!("RPC ping timed out"))??;
                    }
                    Some(Control::Close) => {
                        let _ = write.close().await;
                        return Ok(());
                    }
                    None => return Ok(()),
                }
            }
        }
    };
    tokio::pin!(writer);

    let heard = Arc::new(Mutex::new(tokio::time::Instant::now()));
    let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_RPCS));
    let incoming_heard = heard.clone();
    let runner_token = Arc::new(token.to_string());
    let incoming = async move {
        loop {
            let next = read.next().await;
            if let Some(Ok(_)) = &next {
                if let Ok(mut guard) = incoming_heard.lock() {
                    *guard = tokio::time::Instant::now();
                }
            }
            match next {
                Some(Ok(Message::Text(text))) => {
                    let Ok(req) = serde_json::from_str::<RpcRequest>(text.as_str()) else {
                        continue;
                    };
                    let out_tx = out_tx.clone();
                    let sem = sem.clone();
                    let runner_token = runner_token.clone();
                    tokio::spawn(async move {
                        let Ok(_permit) = sem.acquire_owned().await else {
                            return;
                        };
                        let reply = dispatch(req, &runner_token).await;
                        let _ = out_tx.send(reply.to_string());
                    });
                }
                Some(Ok(Message::Close(_))) | None => return Ok::<(), anyhow::Error>(()),
                Some(Ok(_)) => {}
                Some(Err(error)) => return Err(error.into()),
            }
        }
    };
    tokio::pin!(incoming);

    let mut ping = tokio::time::interval(ping_every);
    ping.tick().await;
    let maintenance_tx = ctrl_tx.clone();
    let maintenance = async move {
        loop {
            ping.tick().await;
            let silent = heard
                .lock()
                .map(|at| at.elapsed() >= silence_limit)
                .unwrap_or(true);
            if silent {
                return Err::<(), anyhow::Error>(anyhow::anyhow!("RPC server stopped answering"));
            }
            if maintenance_tx.send(Control::Ping).is_err() {
                return Err(anyhow::anyhow!("RPC writer stopped"));
            }
        }
    };
    tokio::pin!(maintenance);

    let (outcome, should_close) = tokio::select! {
        res = &mut incoming => (res, false),
        res = &mut writer => (res, false),
        res = &mut maintenance => (res, true),
    };
    if should_close {
        let _ = ctrl_tx.send(Control::Close);
        let _ = tokio::time::timeout(ping_every, &mut writer).await;
    }
    outcome
}

async fn dispatch(req: RpcRequest, runner_token: &str) -> Value {
    match req.cmd.as_str() {
        RPC_CMD_READ_TRANSCRIPT => {
            let parsed = serde_json::from_value::<ReadTranscriptRequest>(req.args);
            match parsed {
                Ok(read_req) => {
                    let response = crate::transcripts::read_transcript_async(
                        read_req,
                        Some(runner_token.to_string()),
                    )
                    .await;
                    match serde_json::to_value(response) {
                        Ok(val) => json!({ "id": req.id, "ok": val }),
                        Err(_) => json!({ "id": req.id, "err": "Failed to encode transcript response" }),
                    }
                }
                Err(_) => json!({ "id": req.id, "err": "Invalid transcript request" }),
            }
        }
        _ => json!({ "id": req.id, "err": "Unknown runner RPC command" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dispatch_rejects_unknown_command_and_handles_unsupported_backend() {
        let unknown = dispatch(
            RpcRequest {
                id: 7,
                cmd: "nope".into(),
                args: json!({}),
            },
            "tok",
        )
        .await;
        assert_eq!(unknown["id"], 7);
        assert!(unknown.get("err").is_some());

        let unsupported = dispatch(
            RpcRequest {
                id: 8,
                cmd: RPC_CMD_READ_TRANSCRIPT.into(),
                args: json!({
                    "cli_backend": "opencode",
                    "cli_session_id": "abc-123"
                }),
            },
            "tok",
        )
        .await;
        assert_eq!(unsupported["id"], 8);
        assert_eq!(unsupported["ok"]["state"], "unsupported");
    }
}
