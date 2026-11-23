use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

use loka_shared::terminal::{TerminalJob, TermFrame};

use crate::remote_runner::RunnerApi;
use crate::terminal::{connect_api, send_frame};

pub const NOT_RUNNING: &str = "not_running";
pub const CLOSED: &str = "closed";
const LOOK_AGAIN: Duration = Duration::from_secs(3);
const PING_EVERY: Duration = Duration::from_secs(25);
const MAX_FPS: u32 = 30;
const PASTE_MAX_CHARS: usize = 2000;
const VIEWER_OUTPUT_FRAMES: usize = 8;

#[derive(Debug, PartialEq)]
enum FromBrowser {
    Frame { frame: TermFrame, seq: u64 },
    Page(TermFrame),
    Showing(bool),
}

fn from_browser(text: &str) -> Option<FromBrowser> {
    let value: Value = serde_json::from_str(text).ok()?;
    match value.get("type")?.as_str()? {
        "frame" => {
            let seq = value.get("seq").and_then(Value::as_u64).unwrap_or(0);
            let data = value.get("data")?.as_str()?.to_string();
            let meta = value.get("metadata");
            let size = |key: &str| meta.and_then(|m| m.get(key)).and_then(Value::as_f64).map(|v| v.round().max(0.0) as u32).unwrap_or(0);
            Some(FromBrowser::Frame { frame: TermFrame::Frame { seq, data, width: size("deviceWidth"), height: size("deviceHeight") }, seq })
        }
        "url" => Some(FromBrowser::Page(TermFrame::Page { url: value.get("url")?.as_str()?.to_string() })),
        "status" => value.get("screencasting").and_then(Value::as_bool).map(FromBrowser::Showing),
        _ => None,
    }
}

fn to_browser(frame: &TermFrame) -> Vec<Value> {
    match frame {
        TermFrame::Mouse { event, x, y, button, clicks, dx, dy, modifiers } => {
            let mut message = json!({ "type": "input_mouse", "eventType": event, "x": x, "y": y, "modifiers": modifiers });
            if let Some(button) = button {
                message["button"] = json!(button);
            }
            if let Some(clicks) = clicks {
                message["clickCount"] = json!(clicks);
            }
            if dx.is_some() || dy.is_some() {
                message["deltaX"] = json!(dx.unwrap_or(0.0));
                message["deltaY"] = json!(dy.unwrap_or(0.0));
            }
            vec![message]
        }
        TermFrame::Key { event, key, code, text, key_code, modifiers } => {
            let mut message = json!({ "type": "input_keyboard", "eventType": event, "key": key, "modifiers": modifiers });
            if let Some(code) = code {
                message["code"] = json!(code);
            }
            if let Some(text) = text {
                message["text"] = json!(text);
            }
            if let Some(key_code) = key_code {
                message["windowsVirtualKeyCode"] = json!(key_code);
            }
            vec![message]
        }
        TermFrame::Paste { text } => text
            .chars()
            .filter(|c| !c.is_control() || *c == '\n')
            .take(PASTE_MAX_CHARS)
            .map(|c| json!({ "type": "input_keyboard", "eventType": "char", "key": c.to_string(), "text": if c == '\n' { "\r".to_string() } else { c.to_string() } }))
            .collect(),
        _ => Vec::new(),
    }
}

enum FromViewer {
    Gone,
    Input(TermFrame),
    Nothing,
}

enum ViewerOutput {
    Frame { frame: TermFrame, ack: Option<(u64, u64)> },
    Ping,
}

fn from_viewer(message: Option<Result<Message, tokio_tungstenite::tungstenite::Error>>) -> FromViewer {
    match message {
        Some(Ok(Message::Text(text))) => match serde_json::from_str::<TermFrame>(text.as_str()) {
            Ok(TermFrame::Close { .. }) => FromViewer::Gone,
            Ok(frame) => FromViewer::Input(frame),
            Err(_) => FromViewer::Nothing,
        },
        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => FromViewer::Gone,
        Some(Ok(_)) => FromViewer::Nothing,
    }
}

async fn write_viewer<W>(
    mut write: W,
    mut output: mpsc::Receiver<ViewerOutput>,
    acknowledgements: mpsc::UnboundedSender<(u64, u64)>,
) -> Result<()>
where
    W: futures_util::Sink<Message> + Unpin,
    W::Error: std::error::Error + Send + Sync + 'static,
{
    while let Some(message) = output.recv().await {
        match message {
            ViewerOutput::Frame { frame, ack } => {
                send_frame(&mut write, &frame).await?;
                if let Some(ack) = ack {
                    let _ = acknowledgements.send(ack);
                }
            }
            ViewerOutput::Ping => write.send(Message::Ping(Vec::new().into())).await?,
        }
    }
    Ok(())
}

async fn queue_viewer(output: &mpsc::Sender<ViewerOutput>, frame: TermFrame, ack: Option<(u64, u64)>) -> Result<()> {
    output.send(ViewerOutput::Frame { frame, ack }).await.context("viewer output closed")
}

async fn write_browser_input<W>(write: &mut W, frame: &TermFrame)
where
    W: futures_util::Sink<Message> + Unpin,
{
    for message in to_browser(frame) {
        if write.send(Message::Text(message.to_string().into())).await.is_err() {
            break;
        }
    }
}

async fn write_browser_ack<W>(write: &mut W, seq: u64)
where
    W: futures_util::Sink<Message> + Unpin,
{
    let _ = write.send(Message::Text(json!({ "type": "ack", "seq": seq }).to_string().into())).await;
}

async fn find_port(root: &Path, job: &TerminalJob, agent_id: Uuid, own: bool) -> Option<u16> {
    let (root, view, quest) = (root.to_path_buf(), job.id, job.task_id);
    tokio::task::spawn_blocking(move || crate::browser::stream_port(&root, agent_id, view, own, quest)).await.ok().flatten()
}

async fn open_page(root: PathBuf, agent_id: Uuid, view: Uuid, url: String) -> Option<String> {
    match tokio::task::spawn_blocking(move || crate::browser::open_for_owner(&root, agent_id, view, &url)).await {
        Ok(Ok(())) => None,
        Ok(Err(refusal)) => Some(format!("Could not open that page: {refusal}")),
        Err(_) => Some("Could not open that page".to_string()),
    }
}

pub async fn run_session(api: &RunnerApi, root: &Path, job: TerminalJob) -> Result<()> {
    let agent_id = job.agent_id.context("browser view without an agent")?;
    let watched = watch(api, root, &job, agent_id).await;
    let (root, view) = (root.to_path_buf(), job.id);
    let _ = tokio::task::spawn_blocking(move || crate::browser::close_run(&root, agent_id, view)).await;
    watched
}

async fn watch(api: &RunnerApi, root: &Path, job: &TerminalJob, agent_id: Uuid) -> Result<()> {
    let (viewer_write, mut viewer_read) = connect_api(api, job.id).await?.split();
    let (viewer_tx, viewer_rx) = mpsc::channel(VIEWER_OUTPUT_FRAMES);
    let (ack_tx, mut ack_rx) = mpsc::unbounded_channel();
    let mut viewer_output = tokio::task::JoinSet::new();
    viewer_output.spawn(write_viewer(viewer_write, viewer_rx, ack_tx));
    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await;
    let mut told: Option<&str> = None;
    let mut own = false;
    let mut epoch = 0u64;
    'session: loop {
        let local = match find_port(root, job, agent_id, own).await {
            Some(port) => tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/?pacing=ack&maxFps={MAX_FPS}")).await.ok(),
            None => None,
        };
        let Some((local, _)) = local else {
            let reason = told.unwrap_or(NOT_RUNNING);
            if told.is_none() {
                queue_viewer(&viewer_tx, TermFrame::Idle { reason: reason.to_string() }, None).await?;
                told = Some(reason);
            }
            let wait = tokio::time::sleep(LOOK_AGAIN);
            tokio::pin!(wait);
            loop {
                tokio::select! {
                    _ = &mut wait => break,
                    message = viewer_read.next() => match from_viewer(message) {
                        FromViewer::Gone => break 'session,
                        FromViewer::Input(TermFrame::Open { url }) => {
                            match open_page(root.to_path_buf(), agent_id, job.id, url).await {
                                Some(message) => queue_viewer(&viewer_tx, TermFrame::Error { message }, None).await?,
                                None => own = true,
                            }
                            break;
                        }
                        _ => {}
                    },
                    _ = ping.tick() => viewer_tx.send(ViewerOutput::Ping).await.context("viewer output closed")?,
                    result = viewer_output.join_next() => return result.context("viewer output stopped")?.context("viewer output failed")?,
                }
            }
            continue;
        };
        epoch = epoch.wrapping_add(1);
        let local_epoch = epoch;
        let (mut browser_write, mut browser_read) = local.split();
        let mut showing = false;
        loop {
            tokio::select! {
                message = browser_read.next() => match message {
                    Some(Ok(Message::Text(text))) => match from_browser(text.as_str()) {
                        Some(FromBrowser::Frame { frame, seq }) => {
                            if frame.runner_output_fits() {
                                queue_viewer(&viewer_tx, frame, Some((local_epoch, seq))).await?;
                            } else {
                                write_browser_ack(&mut browser_write, seq).await;
                            }
                        }
                        Some(FromBrowser::Page(page)) => queue_viewer(&viewer_tx, page, None).await?,
                        Some(FromBrowser::Showing(false)) if showing => {
                            showing = false;
                            queue_viewer(&viewer_tx, TermFrame::Idle { reason: NOT_RUNNING.to_string() }, None).await?;
                        }
                        Some(FromBrowser::Showing(true)) => showing = true,
                        Some(FromBrowser::Showing(false)) | None => {}
                    },
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => {
                        queue_viewer(&viewer_tx, TermFrame::Idle { reason: CLOSED.to_string() }, None).await?;
                        told = Some(CLOSED);
                        break;
                    }
                    Some(Ok(_)) => {}
                },
                message = viewer_read.next() => match from_viewer(message) {
                    FromViewer::Gone => break 'session,
                    FromViewer::Input(TermFrame::Open { url }) => {
                        match open_page(root.to_path_buf(), agent_id, job.id, url).await {
                            Some(message) => queue_viewer(&viewer_tx, TermFrame::Error { message }, None).await?,
                            None if !own => {
                                own = true;
                                continue 'session;
                            }
                            None => {}
                        }
                    }
                    FromViewer::Input(frame) => {
                        write_browser_input(&mut browser_write, &frame).await;
                    }
                    FromViewer::Nothing => {}
                },
                Some((ack_epoch, seq)) = ack_rx.recv() => {
                    if ack_epoch == local_epoch {
                        write_browser_ack(&mut browser_write, seq).await;
                    }
                },
                _ = ping.tick() => viewer_tx.send(ViewerOutput::Ping).await.context("viewer output closed")?,
                result = viewer_output.join_next() => return result.context("viewer output stopped")?.context("viewer output failed")?,
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_from_the_browser_stream_become_view_frames() {
        let frame = r#"{"type":"frame","seq":41,"data":"AAAA","metadata":{"deviceWidth":1280,"deviceHeight":720.4,"pageScaleFactor":1}}"#;
        assert_eq!(
            from_browser(frame),
            Some(FromBrowser::Frame { frame: TermFrame::Frame { seq: 41, data: "AAAA".into(), width: 1280, height: 720 }, seq: 41 })
        );
        assert_eq!(from_browser(r#"{"type":"url","url":"https://example.com/a"}"#), Some(FromBrowser::Page(TermFrame::Page { url: "https://example.com/a".into() })));
        assert_eq!(from_browser(r#"{"type":"status","screencasting":false,"engine":"chrome"}"#), Some(FromBrowser::Showing(false)));
        assert_eq!(from_browser(r#"{"type":"status","engine":"chrome"}"#), None);
        assert_eq!(from_browser(r#"{"type":"console","text":"hi"}"#), None);
        assert_eq!(from_browser(r#"{"type":"frame","seq":1}"#), None);
        assert_eq!(from_browser("not json"), None);
    }

    #[test]
    fn viewer_input_becomes_browser_stream_input() {
        let click = TermFrame::Mouse { event: "mousePressed".into(), x: 10.0, y: 20.0, button: Some("left".into()), clicks: Some(1), dx: None, dy: None, modifiers: 8 };
        assert_eq!(
            to_browser(&click),
            vec![json!({"type": "input_mouse", "eventType": "mousePressed", "x": 10.0, "y": 20.0, "button": "left", "clickCount": 1, "modifiers": 8})]
        );
        let wheel = TermFrame::Mouse { event: "mouseWheel".into(), x: 1.0, y: 2.0, button: None, clicks: None, dx: None, dy: Some(120.0), modifiers: 0 };
        assert_eq!(to_browser(&wheel)[0]["deltaY"], json!(120.0));
        assert_eq!(to_browser(&wheel)[0]["deltaX"], json!(0.0));
        let key = TermFrame::Key { event: "keyDown".into(), key: "Backspace".into(), code: Some("Backspace".into()), text: None, key_code: Some(8), modifiers: 0 };
        assert_eq!(
            to_browser(&key),
            vec![json!({"type": "input_keyboard", "eventType": "keyDown", "key": "Backspace", "code": "Backspace", "windowsVirtualKeyCode": 8, "modifiers": 0})]
        );
        let paste = to_browser(&TermFrame::Paste { text: "a\u{7}b\n".into() });
        assert_eq!(paste.iter().map(|m| m["text"].as_str().unwrap()).collect::<Vec<_>>(), vec!["a", "b", "\r"]);
        assert!(paste.iter().all(|m| m["eventType"] == "char"));
        assert_eq!(to_browser(&TermFrame::Paste { text: "x".repeat(5000) }).len(), PASTE_MAX_CHARS);
        assert!(to_browser(&TermFrame::In { data: "ls\r".into() }).is_empty());
        assert!(to_browser(&TermFrame::Open { url: "https://example.com".into() }).is_empty());
    }

    #[tokio::test]
    async fn stalled_viewer_does_not_block_control_and_acks_after_delivery() {
        let (delivered_tx, mut delivered_rx) = mpsc::unbounded_channel();
        let sink = futures_util::sink::unfold(delivered_tx, |delivered, message| async move {
            tokio::time::sleep(Duration::from_millis(150)).await;
            delivered.send(message).unwrap();
            Ok::<_, std::convert::Infallible>(delivered)
        });
        let (viewer_tx, viewer_rx) = mpsc::channel(VIEWER_OUTPUT_FRAMES);
        let (ack_tx, mut ack_rx) = mpsc::unbounded_channel();
        let writer = tokio::spawn(write_viewer(Box::pin(sink), viewer_rx, ack_tx));
        let frame = TermFrame::Frame { seq: 41, data: "AAAA".into(), width: 1280, height: 720 };
        let key = TermFrame::Key {
            event: "keyDown".into(),
            key: "a".into(),
            code: Some("KeyA".into()),
            text: Some("a".into()),
            key_code: Some(65),
            modifiers: 0,
        };
        let (browser_tx, mut browser_rx) = mpsc::unbounded_channel();
        let browser_sink = futures_util::sink::unfold(browser_tx, |browser, message| async move {
            browser.send(message).unwrap();
            Ok::<_, std::convert::Infallible>(browser)
        });
        let mut browser_write = Box::pin(browser_sink);
        let started = tokio::time::Instant::now();

        queue_viewer(&viewer_tx, frame.clone(), Some((7, 41))).await.unwrap();
        tokio::time::timeout(Duration::from_millis(50), write_browser_input(&mut browser_write, &key)).await.unwrap();
        let Message::Text(input) = tokio::time::timeout(Duration::from_millis(50), browser_rx.recv()).await.unwrap().unwrap() else {
            panic!("unexpected browser input")
        };
        assert_eq!(serde_json::from_str::<Value>(input.as_str()).unwrap()["type"], "input_keyboard");
        assert!(ack_rx.try_recv().is_err());

        let ack = tokio::time::timeout(Duration::from_millis(500), ack_rx.recv()).await.unwrap().unwrap();
        assert_eq!(ack, (7, 41));
        assert!(started.elapsed() >= Duration::from_millis(150));
        write_browser_ack(&mut browser_write, ack.1).await;
        let Message::Text(ack) = browser_rx.recv().await.unwrap() else { panic!("unexpected browser acknowledgement") };
        assert_eq!(serde_json::from_str::<Value>(ack.as_str()).unwrap(), json!({ "type": "ack", "seq": 41 }));
        let delivered = delivered_rx.recv().await.unwrap();
        let Message::Text(text) = delivered else { panic!("unexpected viewer message") };
        assert_eq!(serde_json::from_str::<TermFrame>(text.as_str()).unwrap(), frame);

        drop(viewer_tx);
        writer.await.unwrap().unwrap();
    }
}
