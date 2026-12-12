#[allow(unused_imports)]
use super::*;

pub(super) fn speaker(kind: &str, name: Option<String>) -> String {
    let name = name.unwrap_or_default();
    let tag = loka_shared::channels::person_handle(&name);
    if kind == "user" && !tag.is_empty() {
        format!("{name} (@{tag})")
    } else {
        name
    }
}

pub async fn serve() -> Result<()> {
    let database_url = std::env::var("DATABASE_URL")?;
    let caller_id: Uuid = std::env::var("WORLD_AGENT_ID")?.parse()?;
    let db = Database::connect(&database_url).await?;
    let store = WorldStore::new(db.pool().clone());
    let caller = store
        .get_agent(caller_id)
        .await?
        .ok_or_else(|| anyhow!("agent {caller_id} not found"))?;
    let quick = std::env::var("WORLD_QUICK_SESSION").ok().and_then(|id| id.parse::<Uuid>().ok());
    let aside_env = std::env::var("WORLD_ASIDE_SESSION").unwrap_or_default();
    let aside_session = aside_env.parse::<Uuid>().ok();
    let aside = aside_env == "1" || aside_session.is_some();
    let task_session = std::env::var("WORLD_TASK_SESSION").ok().and_then(|id| id.parse::<Uuid>().ok());
    let task_run = std::env::var("WORLD_TASK_RUN").ok().and_then(|id| id.parse::<Uuid>().ok());
    let quest = match task_session {
        Some(session) => store.get_session(session).await?.and_then(|s| s.task_id),
        None => None,
    };
    let asking = match quest {
        Some(task) => store.room_asking(task).await?.is_some_and(|room| room.mode().asks()),
        None => false,
    };
    let main_scope = if aside || task_session.is_some() || quick.is_some() {
        None
    } else {
        store.main_session(caller_id).await?.map(|session| session.id)
    };
    let result_scope = local_result_scope(task_session, quick, aside, aside_session, main_scope);
    let is_review = std::env::var("WORLD_REVIEW_SESSION").ok().as_deref() == Some("1");
    let server = Server::new(store, db, caller)
        .in_quest(quest, if is_review { task_session } else { quest.and(task_session) })
        .in_run(task_run)
        .in_quick(quick)
        .in_aside(aside, aside_session)
        .result_scope(result_scope)
        .delivering(Delivery::from_env());
    let server = if is_review {
        server.in_review()
    } else if task_session.is_some() {
        server.read_only().asking(asking)
    } else {
        server
    };
    let server = std::sync::Arc::new(server);
    serve_stdio(tokio::io::stdin(), tokio::io::stdout(), move |msg| {
        let server = server.clone();
        async move { server.jsonrpc(&msg).await }
    })
    .await
}

pub(super) const MAX_CONCURRENT_MCP_REQUESTS: usize = 32;

pub(super) async fn serve_stdio<R, W, F, Fut>(reader: R, writer: W, handle: F) -> Result<()>
where
    R: tokio::io::AsyncRead + Unpin,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
    F: Fn(Value) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Option<Value>> + Send + 'static,
{
    let mut lines = BufReader::new(reader).lines();
    let writer = std::sync::Arc::new(tokio::sync::Mutex::new(writer));
    let limiter = std::sync::Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_MCP_REQUESTS));
    let handle = std::sync::Arc::new(handle);
    let mut tasks = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            biased;
            Some(joined) = tasks.join_next(), if !tasks.is_empty() => {
                match joined {
                    Ok(Ok(())) => {}
                    Ok(Err(err)) => return Err(err),
                    Err(err) => return Err(err.into()),
                }
            }
            next = lines.next_line() => {
                let Some(line) = next? else {
                    break;
                };
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let permit = limiter.clone().acquire_owned().await?;
                let writer = writer.clone();
                let handle = handle.clone();
                tasks.spawn(async move {
                    let _permit = permit;
                    let Some(response) = handle(msg).await else {
                        return Ok(());
                    };
                    let payload = format!("{response}\n");
                    let mut out = writer.lock().await;
                    out.write_all(payload.as_bytes()).await?;
                    out.flush().await?;
                    Ok::<(), anyhow::Error>(())
                });
            }
        }
    }
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(Ok(())) => {}
            Ok(Err(err)) => return Err(err),
            Err(err) => return Err(err.into()),
        }
    }
    Ok(())
}

pub(super) fn arg_text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty())
}

pub(super) fn tool_result_number(args: &Value, key: &str, default: usize) -> Result<usize> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => value
            .as_u64()
            .and_then(|number| usize::try_from(number).ok())
            .ok_or_else(|| anyhow!("{key} must be a non-negative whole number")),
    }
}

pub(super) fn local_result_scope(task_session: Option<Uuid>, quick: Option<Uuid>, aside: bool, aside_session: Option<Uuid>, main: Option<Uuid>) -> Uuid {
    task_session
        .or(quick)
        .or(aside_session)
        .or_else(|| (!aside).then_some(main).flatten())
        .unwrap_or_else(Uuid::new_v4)
}

pub(super) fn agent_visible_to(caller_owner: Option<Uuid>, agent_owner: Option<Uuid>, visibility: &str) -> bool {
    visibility == "public" || agent_manageable_by(caller_owner, agent_owner)
}

pub(super) fn agent_manageable_by(caller_owner: Option<Uuid>, agent_owner: Option<Uuid>) -> bool {
    caller_owner.is_some() && caller_owner == agent_owner
}

pub(super) fn device_label(agent: &WorldAgent) -> String {
    match (agent.runner_id, &agent.runner_name) {
        (Some(id), Some(name)) => format!("{} ({})", name, &id.to_string()[..8]),
        (Some(id), None) => format!("device {}", &id.to_string()[..8]),
        _ => "the cloud".into(),
    }
}

pub(super) fn person_label(person: &loka_shared::access::Person) -> String {
    person
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| person.email.as_deref().and_then(|e| e.split('@').next()).map(String::from))
        .unwrap_or_else(|| "Someone".into())
}

pub(super) fn person_label_with_handle(person: &loka_shared::access::Person) -> String {
    let label = person_label(person);
    let handle = loka_shared::channels::person_display_handle(person.name.as_deref(), person.email.as_deref());
    if handle.is_empty() {
        label
    } else {
        format!("{label} (@{handle})")
    }
}

pub(super) fn format_org_people(people: &[loka_shared::access::Person], owner: Option<Uuid>) -> Vec<String> {
    people
        .iter()
        .map(|p| {
            let role = p.world_role.as_deref().unwrap_or("member");
            let tag = if Some(p.id) == owner { format!("{role}, your owner") } else { role.to_string() };
            format!("- {} [{tag}]", person_label_with_handle(p))
        })
        .collect()
}

pub(super) fn short(text: &str, max: usize) -> String {
    let flat = text.replace('\n', " ");
    if flat.chars().count() <= max {
        flat
    } else {
        format!("{}…", flat.chars().take(max).collect::<String>())
    }
}

pub(super) fn slugify(name: &str) -> String {
    let mut out = String::new();
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "agent".into()
    } else {
        out
    }
}

pub fn task_config_json_for(agent_id: Uuid, task_session: Uuid, task_run: Option<Uuid>, delivery: Delivery) -> Option<String> {
    let mut config: Value = serde_json::from_str(&config_json_for(agent_id, None, None, delivery)?).ok()?;
    let env = config.pointer_mut("/mcpServers/world/env")?.as_object_mut()?;
    env.insert("WORLD_TASK_SESSION".into(), json!(task_session.to_string()));
    if let Some(run_id) = task_run {
        env.insert("WORLD_TASK_RUN".into(), json!(run_id.to_string()));
    }
    Some(config.to_string())
}

pub fn review_config_json_for(agent_id: Uuid, review_session: Uuid, review_run: Option<Uuid>, delivery: Delivery) -> Option<String> {
    let mut config: Value = serde_json::from_str(&task_config_json_for(agent_id, review_session, review_run, delivery)?).ok()?;
    let env = config.pointer_mut("/mcpServers/world/env")?.as_object_mut()?;
    env.insert("WORLD_REVIEW_SESSION".into(), json!("1"));
    Some(config.to_string())
}

#[derive(Clone, Copy)]
pub(super) struct MeterStamp {
    pub(super) emitted_at: std::time::Instant,
    pub(super) tool_calls: u64,
}

pub(super) static METER_EMITS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<Uuid, MeterStamp>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

pub(super) fn meter_emits() -> &'static std::sync::Mutex<std::collections::HashMap<Uuid, MeterStamp>> {
    &METER_EMITS
}

pub(super) fn meter_silent_for(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "submit_report"
            | "submit_verdict"
            | "report_harness_issue"
            | "wait_for_condition"
            | "reasoning_checkpoint"
            | "find_tools"
            | "read_tool_result"
            | "features"
    )
}

pub(super) fn looks_like_json(text: &str) -> bool {
    let trimmed = text.trim();
    ((trimmed.starts_with('{') && trimmed.ends_with('}')) || (trimmed.starts_with('[') && trimmed.ends_with(']')))
        && serde_json::from_str::<Value>(trimmed).is_ok()
}

pub(super) fn tool_result_content(text: String, meter: Option<&str>) -> Vec<Value> {
    let Some(meter) = meter.filter(|line| !line.is_empty()) else {
        return vec![json!({ "type": "text", "text": text })];
    };
    if looks_like_json(&text) {
        vec![
            json!({ "type": "text", "text": text }),
            json!({ "type": "text", "text": meter }),
        ]
    } else if text.is_empty() {
        vec![json!({ "type": "text", "text": meter })]
    } else {
        vec![json!({ "type": "text", "text": format!("{text}\n\n{meter}") })]
    }
}

pub fn config_json_for(agent_id: Uuid, quick: Option<Uuid>, aside: Option<Uuid>, delivery: Delivery) -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let mut env = serde_json::Map::new();
    env.insert("WORLD_AGENT_ID".into(), json!(agent_id.to_string()));
    if let Some(quick) = quick {
        env.insert("WORLD_QUICK_SESSION".into(), json!(quick.to_string()));
    }
    if let Some(aside) = aside {
        env.insert("WORLD_ASIDE_SESSION".into(), json!(aside.to_string()));
    }
    if delivery != Delivery::Full {
        env.insert("WORLD_TOOL_DELIVERY".into(), json!(delivery.as_str()));
    }
    for key in ["DATABASE_URL", "REDIS_URL", "WORLD_PUBLIC_API_URL", "AGENT_WEBHOOK_URL", "WORLD_FEEDS_ALLOW_PRIVATE", "SLACK_BOT_TOKEN"] {
        if let Ok(v) = std::env::var(key) {
            env.insert(key.into(), json!(v));
        }
    }
    Some(
        json!({ "mcpServers": { "world": { "command": exe.to_string_lossy(), "args": ["mcp"], "env": env } } })
            .to_string(),
    )
}

pub(super) fn budget_line(name: &str, today: f64, budget: Option<f64>, tokens: i64, token_budget: Option<i64>) -> String {
    let short = loka_shared::usage::tokens;
    let money = match budget {
        Some(limit) => format!("${today:.2} of ${limit:.2}"),
        None => format!("${today:.2}"),
    };
    let used = match token_budget {
        Some(limit) => format!("{} of {} tokens", short(tokens), short(limit)),
        None => format!("{} tokens", short(tokens)),
    };
    let reached = budget.is_some_and(|limit| today >= limit) || token_budget.is_some_and(|limit| tokens >= limit);
    let tail = if reached {
        ", budget reached, paused until 00:00 UTC"
    } else if budget.is_none() && token_budget.is_none() {
        ", no daily budget"
    } else {
        ""
    };
    format!("- {name}: {money} and {used} today{tail}")
}

pub(super) fn merge_look(current: &Value, patch: &Value) -> Value {
    let (Some(base), Some(changes)) = (current.as_object(), patch.as_object()) else {
        return patch.clone();
    };
    let mut merged = base.clone();
    for (key, value) in changes {
        if value.is_null() {
            merged.remove(key);
        } else {
            merged.insert(key.clone(), value.clone());
        }
    }
    Value::Object(merged)
}

pub(super) fn string_list(value: Option<&Value>) -> Option<Vec<String>> {
    match value? {
        Value::Array(items) => Some(items.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect()),
        Value::String(text) => Some(text.split([',', ' ']).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect()),
        _ => None,
    }
}
