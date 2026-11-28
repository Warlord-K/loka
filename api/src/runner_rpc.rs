use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket};
use futures_util::future::BoxFuture;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

pub const RPC_FRAME_MAX: usize = 4 * 1024 * 1024;
pub const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(25);
const RUNNER_SILENCE: Duration = Duration::from_secs(90);
const PENDING_MAX: usize = 1000;
const PENDING_STALE: Duration = Duration::from_secs(60);

type Tx = mpsc::UnboundedSender<String>;

pub trait RpcBus: Send + Sync + 'static {
    fn publish(&self, replica: &str, payload: String);
    fn claim(&self, runner: Uuid, replica: &str);
    fn release(&self, runner: Uuid, replica: &str);
    fn locate(&self, runner: Uuid) -> BoxFuture<'static, Option<String>>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RpcError {
    Offline,
    Timeout,
    Busy,
    Remote(String),
}

struct PendingCall {
    origin_replica: String,
    call_id: Uuid,
    at: Instant,
}

struct RunnerLink {
    conn: Uuid,
    tx: Tx,
    next: u64,
    pending: HashMap<u64, PendingCall>,
}

#[derive(Default)]
struct Inner {
    runners: HashMap<Uuid, RunnerLink>,
    callers: HashMap<Uuid, oneshot::Sender<Result<Value, RpcError>>>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Envelope {
    Call {
        runner: Uuid,
        origin_replica: String,
        call_id: Uuid,
        cmd: String,
        args: Value,
    },
    Reply {
        call_id: Uuid,
        ok: Option<Value>,
        err: Option<String>,
        offline: bool,
        busy: bool,
    },
}

pub struct RpcHub {
    replica: String,
    inner: Mutex<Inner>,
    bus: Option<Arc<dyn RpcBus>>,
}

impl RpcHub {
    pub fn new(replica: String, bus: Option<Arc<dyn RpcBus>>) -> Arc<Self> {
        Arc::new(Self {
            replica,
            inner: Mutex::new(Inner::default()),
            bus,
        })
    }

    pub fn replica(&self) -> &str {
        &self.replica
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn register_runner(&self, runner: Uuid) -> (Uuid, mpsc::UnboundedReceiver<String>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let conn = Uuid::new_v4();
        let old = self.lock().runners.insert(
            runner,
            RunnerLink {
                conn,
                tx,
                next: 1,
                pending: HashMap::new(),
            },
        );
        if let Some(old) = old {
            self.fail_link(old);
        }
        self.claim(runner);
        (conn, rx)
    }

    pub fn claim(&self, runner: Uuid) {
        if let Some(bus) = &self.bus {
            bus.claim(runner, &self.replica);
        }
    }

    pub fn runner_gone(&self, runner: Uuid, conn: Uuid) {
        let link = {
            let mut inner = self.lock();
            match inner.runners.get(&runner) {
                Some(link) if link.conn == conn => inner.runners.remove(&runner),
                _ => None,
            }
        };
        if let Some(link) = link {
            if let Some(bus) = &self.bus {
                bus.release(runner, &self.replica);
            }
            self.fail_link(link);
        }
    }

    fn fail_link(&self, link: RunnerLink) {
        for pending in link.pending.into_values() {
            self.deliver_reply(&pending.origin_replica, pending.call_id, Err(RpcError::Offline));
        }
    }

    pub fn runner_local(&self, runner: Uuid) -> bool {
        self.lock().runners.contains_key(&runner)
    }

    pub async fn online(&self, runner: Uuid) -> bool {
        if self.runner_local(runner) {
            return true;
        }
        match &self.bus {
            Some(bus) => bus.locate(runner).await.is_some(),
            None => false,
        }
    }

    pub async fn call(
        &self,
        runner: Uuid,
        cmd: &str,
        args: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        let call_id = Uuid::new_v4();
        let (tx, rx) = oneshot::channel();
        self.lock().callers.insert(call_id, tx);

        if self.runner_local(runner) {
            self.dispatch_local(runner, self.replica.clone(), call_id, cmd.to_string(), args);
        } else {
            let located = match &self.bus {
                Some(bus) => bus.locate(runner).await,
                None => None,
            };
            match (located, &self.bus) {
                (Some(remote), Some(bus)) if remote != self.replica => {
                    let envelope = Envelope::Call {
                        runner,
                        origin_replica: self.replica.clone(),
                        call_id,
                        cmd: cmd.to_string(),
                        args,
                    };
                    if let Ok(payload) = serde_json::to_string(&envelope) {
                        bus.publish(&remote, payload);
                    } else {
                        self.lock().callers.remove(&call_id);
                        return Err(RpcError::Remote("Failed to encode RPC request".into()));
                    }
                }
                _ => {
                    self.lock().callers.remove(&call_id);
                    return Err(RpcError::Offline);
                }
            }
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(RpcError::Offline),
            Err(_) => {
                self.lock().callers.remove(&call_id);
                Err(RpcError::Timeout)
            }
        }
    }

    fn dispatch_local(
        &self,
        runner: Uuid,
        origin_replica: String,
        call_id: Uuid,
        cmd: String,
        args: Value,
    ) {
        let failure = {
            let mut inner = self.lock();
            match inner.runners.get_mut(&runner) {
                None => Some(RpcError::Offline),
                Some(link) => {
                    let now = Instant::now();
                    if link.pending.len() >= PENDING_MAX {
                        link.pending
                            .retain(|_, pending| now.duration_since(pending.at) < PENDING_STALE);
                    }
                    if link.pending.len() >= PENDING_MAX {
                        Some(RpcError::Busy)
                    } else {
                        let n = link.next;
                        link.next += 1;
                        link.pending.insert(
                            n,
                            PendingCall {
                                origin_replica: origin_replica.clone(),
                                call_id,
                                at: now,
                            },
                        );
                        let frame = json!({ "id": n, "cmd": cmd, "args": args }).to_string();
                        if link.tx.send(frame).is_err() {
                            link.pending.remove(&n);
                            Some(RpcError::Offline)
                        } else {
                            None
                        }
                    }
                }
            }
        };
        if let Some(err) = failure {
            self.deliver_reply(&origin_replica, call_id, Err(err));
        }
    }

    pub fn on_runner_frame(&self, runner: Uuid, conn: Uuid, text: &str) {
        let Ok(frame) = serde_json::from_str::<Value>(text) else {
            return;
        };
        let Some(id) = frame.get("id").and_then(Value::as_u64) else {
            return;
        };
        let pending = {
            let mut inner = self.lock();
            inner
                .runners
                .get_mut(&runner)
                .filter(|link| link.conn == conn)
                .and_then(|link| link.pending.remove(&id))
        };
        let Some(pending) = pending else {
            return;
        };
        let result = match frame.get("err") {
            Some(err) => Err(RpcError::Remote(
                err.as_str().unwrap_or("Runner RPC failed").to_string(),
            )),
            None => Ok(frame.get("ok").cloned().unwrap_or(Value::Null)),
        };
        self.deliver_reply(&pending.origin_replica, pending.call_id, result);
    }

    fn deliver_reply(&self, origin_replica: &str, call_id: Uuid, result: Result<Value, RpcError>) {
        if origin_replica == self.replica {
            if let Some(tx) = self.lock().callers.remove(&call_id) {
                let _ = tx.send(result);
            }
            return;
        }
        if let Some(bus) = &self.bus {
            let envelope = match result {
                Ok(ok) => Envelope::Reply {
                    call_id,
                    ok: Some(ok),
                    err: None,
                    offline: false,
                    busy: false,
                },
                Err(RpcError::Offline) => Envelope::Reply {
                    call_id,
                    ok: None,
                    err: None,
                    offline: true,
                    busy: false,
                },
                Err(RpcError::Busy) => Envelope::Reply {
                    call_id,
                    ok: None,
                    err: None,
                    offline: false,
                    busy: true,
                },
                Err(RpcError::Timeout) => Envelope::Reply {
                    call_id,
                    ok: None,
                    err: Some("Runner RPC timed out".into()),
                    offline: false,
                    busy: false,
                },
                Err(RpcError::Remote(message)) => Envelope::Reply {
                    call_id,
                    ok: None,
                    err: Some(message),
                    offline: false,
                    busy: false,
                },
            };
            if let Ok(payload) = serde_json::to_string(&envelope) {
                bus.publish(origin_replica, payload);
            }
        }
    }

    pub fn on_bus_message(&self, payload: &str) {
        let Ok(envelope) = serde_json::from_str::<Envelope>(payload) else {
            return;
        };
        match envelope {
            Envelope::Call {
                runner,
                origin_replica,
                call_id,
                cmd,
                args,
            } => {
                if self.runner_local(runner) {
                    self.dispatch_local(runner, origin_replica, call_id, cmd, args);
                } else {
                    self.deliver_reply(&origin_replica, call_id, Err(RpcError::Offline));
                }
            }
            Envelope::Reply {
                call_id,
                ok,
                err,
                offline,
                busy,
            } => {
                let outcome = if offline {
                    Err(RpcError::Offline)
                } else if busy {
                    Err(RpcError::Busy)
                } else if let Some(message) = err {
                    Err(RpcError::Remote(message))
                } else {
                    Ok(ok.unwrap_or(Value::Null))
                };
                if let Some(tx) = self.lock().callers.remove(&call_id) {
                    let _ = tx.send(outcome);
                }
            }
        }
    }
}

enum Outgoing {
    Ping,
    Close,
}

pub async fn serve_runner(socket: WebSocket, hub: Arc<RpcHub>, runner: Uuid) {
    serve_runner_with(socket, hub, runner, PING_EVERY, RUNNER_SILENCE).await
}

async fn serve_runner_with(
    socket: WebSocket,
    hub: Arc<RpcHub>,
    runner: Uuid,
    ping_every: Duration,
    silence_limit: Duration,
) {
    let (conn, mut rx) = hub.register_runner(runner);
    tracing::info!(%runner, replica = hub.replica(), "runner rpc connected");
    let (mut write, mut read) = socket.split();
    let (ctrl_tx, mut ctrl_rx) = mpsc::unbounded_channel::<Outgoing>();
    let writer = async move {
        loop {
            tokio::select! {
                outgoing = rx.recv() => match outgoing {
                    Some(frame) => {
                        if write.send(Message::Text(frame.into())).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                },
                ctrl = ctrl_rx.recv() => match ctrl {
                    Some(Outgoing::Ping) => {
                        if write.send(Message::Ping(Vec::new().into())).await.is_err() {
                            break;
                        }
                    }
                    Some(Outgoing::Close) => {
                        let _ = write.close().await;
                        break;
                    }
                    None => break,
                }
            }
        }
    };
    tokio::pin!(writer);
    let mut tick = tokio::time::interval(ping_every);
    tick.tick().await;
    let mut heard = Instant::now();
    let mut close = false;
    loop {
        tokio::select! {
            incoming = read.next() => {
                if let Some(Ok(_)) = &incoming {
                    heard = Instant::now();
                }
                match incoming {
                    Some(Ok(Message::Text(text))) => hub.on_runner_frame(runner, conn, text.as_str()),
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
            _ = &mut writer => break,
            _ = tick.tick() => {
                if !hub.runner_local(runner) {
                    break;
                }
                if heard.elapsed() >= silence_limit {
                    tracing::info!(%runner, replica = hub.replica(), "runner rpc stopped answering");
                    close = true;
                    break;
                }
                hub.claim(runner);
                if ctrl_tx.send(Outgoing::Ping).is_err() {
                    break;
                }
            }
        }
    }
    if close {
        let _ = ctrl_tx.send(Outgoing::Close);
        let _ = tokio::time::timeout(ping_every, &mut writer).await;
    }
    hub.runner_gone(runner, conn);
    tracing::info!(%runner, replica = hub.replica(), "runner rpc disconnected");
}
#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct MemoryBus {
        presence: Mutex<HashMap<Uuid, String>>,
        hubs: Mutex<HashMap<String, Arc<RpcHub>>>,
    }

    impl MemoryBus {
        fn attach(&self, hub: Arc<RpcHub>) {
            self.hubs
                .lock()
                .unwrap()
                .insert(hub.replica().to_string(), hub);
        }
    }

    impl RpcBus for MemoryBus {
        fn publish(&self, replica: &str, payload: String) {
            if let Some(hub) = self.hubs.lock().unwrap().get(replica).cloned() {
                hub.on_bus_message(&payload);
            }
        }

        fn claim(&self, runner: Uuid, replica: &str) {
            self.presence
                .lock()
                .unwrap()
                .insert(runner, replica.to_string());
        }

        fn release(&self, runner: Uuid, replica: &str) {
            let mut map = self.presence.lock().unwrap();
            if map.get(&runner).map(String::as_str) == Some(replica) {
                map.remove(&runner);
            }
        }

        fn locate(&self, runner: Uuid) -> BoxFuture<'static, Option<String>> {
            let found = self.presence.lock().unwrap().get(&runner).cloned();
            Box::pin(async move { found })
        }
    }

    #[tokio::test]
    async fn local_and_cross_replica_sealed_rpc_roundtrip_and_offline() {
        let bus = Arc::new(MemoryBus::default());
        let hub_a = RpcHub::new("replica-a".into(), Some(bus.clone()));
        let hub_b = RpcHub::new("replica-b".into(), Some(bus.clone()));
        bus.attach(hub_a.clone());
        bus.attach(hub_b.clone());

        let runner = Uuid::new_v4();
        assert!(!hub_b.online(runner).await);
        assert_eq!(
            hub_b.call(runner, "transcript_read", json!({}), Duration::from_secs(1)).await,
            Err(RpcError::Offline)
        );

        let (conn, mut rx) = hub_a.register_runner(runner);
        assert!(hub_a.online(runner).await);
        assert!(hub_b.online(runner).await);

        let responder_hub = hub_a.clone();
        let responder = tokio::spawn(async move {
            while let Some(raw) = rx.recv().await {
                let req: Value = serde_json::from_str(&raw).unwrap();
                let id = req["id"].as_u64().unwrap();
                let reply = json!({ "id": id, "ok": { "echo": req["args"]["v"] } });
                responder_hub.on_runner_frame(runner, conn, &reply.to_string());
            }
        });

        let local_res = hub_a
            .call(runner, "transcript_read", json!({"v": 1}), Duration::from_secs(2))
            .await
            .unwrap();
        assert_eq!(local_res["echo"], 1);

        let remote_res = hub_b
            .call(runner, "transcript_read", json!({"v": 2}), Duration::from_secs(2))
            .await
            .unwrap();
        assert_eq!(remote_res["echo"], 2);

        hub_a.runner_gone(runner, conn);
        assert!(!hub_b.online(runner).await);
        assert_eq!(
            hub_b.call(runner, "transcript_read", json!({}), Duration::from_secs(1)).await,
            Err(RpcError::Offline)
        );
        responder.abort();
    }

    #[tokio::test]
    async fn rpc_times_out_when_runner_does_not_reply() {
        let hub = RpcHub::new("solo".into(), None);
        let runner = Uuid::new_v4();
        let (conn, _rx) = hub.register_runner(runner);
        let result = hub
            .call(runner, "transcript_read", json!({}), Duration::from_millis(50))
            .await;
        assert_eq!(result, Err(RpcError::Timeout));
        hub.runner_gone(runner, conn);
    }
}
