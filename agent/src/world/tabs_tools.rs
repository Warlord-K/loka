use anyhow::{anyhow, bail, Result};
use loka_shared::runners::RunnerStore;
use loka_shared::world::{NewEvent, WorldAgent, WorldStore};
use serde_json::{json, Map, Value};
use url::Url;
use uuid::Uuid;

pub const TABS_TOOLS: &[&str] = &["manage_tabs"];
const ACTIONS: &[&str] = &["open", "focus", "close", "move", "list"];
const KINDS: &[&str] = &["report", "quest", "agent", "channel", "patch", "agentbrowser", "terminal", "browser", "web", "marketplace", "tab"];
pub(crate) const PLACEMENTS: &[&str] = &["here", "center", "split_left", "split_right", "split_down"];
const OLDER_PLACEMENTS: &[(&str, &str)] = &[("left", "split_left"), ("right", "split_right"), ("bottom", "split_down")];
const TARGET_FIELDS: &[&str] = &["kind", "id", "title", "url", "summary"];

pub fn tools(tool: fn(&str, &str, Value, &[&str]) -> Value) -> Vec<Value> {
    vec![tool(
        "manage_tabs",
        "Ask your owner's active desktop-sized Loka web or Mac session to open, focus, close, move, split or list tabs. Use it only when your verified owner asks in this private turn. open makes a tab; open or move with placement split_left, split_right or split_down puts it in a split beside the focused pane. list asks the active browser to show its current tab list so your owner can give you an exact tab key for a later focus, close or move. The request is queued to an open UI and gives no live confirmation, so never claim that the tab changed. It does not work in the native iPhone app.",
        json!({
            "action": { "type": "string", "enum": ACTIONS, "description": "open, focus, close, move or list" },
            "target": {
                "type": "object",
                "additionalProperties": false,
                "description": "The tab or content to act on; omit for list",
                "properties": {
                    "kind": { "type": "string", "enum": KINDS, "description": "report, quest, agent, channel, patch, agentbrowser, terminal, browser, web, marketplace or tab" },
                    "id": { "type": "string", "description": "Report, quest, agent, channel, patch upload, device or exact listed tab key, as required by kind" },
                    "title": { "type": "string", "description": "Optional short plain title" },
                    "url": { "type": "string", "description": "web only: absolute http or https URL without credentials" },
                    "summary": { "type": "string", "description": "patch only: optional plain summary" }
                },
                "required": ["kind"]
            },
            "placement": { "type": "string", "enum": PLACEMENTS, "description": "Where to open or move it: here, center, split_left, split_right or split_down. open defaults to center; move requires one" }
        }),
        &["action"],
    )]
}

pub fn gate(trusted_device: bool, others_spoke: bool, private_turn: bool) -> Result<()> {
    if !trusted_device {
        bail!("tabs belong to your owner's own Loka session, so they cannot be changed from a device someone else shared");
    }
    if others_spoke {
        bail!("someone other than your owner spoke in this turn, so you cannot change your owner's tabs from it; ask your owner directly");
    }
    if !private_turn {
        bail!("this turn is visible to other people or agents, so you cannot change your owner's tabs from it; ask them in your private chat");
    }
    Ok(())
}

fn plain(raw: Option<&str>, label: &str, max: usize) -> Result<Option<String>> {
    let Some(raw) = raw else { return Ok(None) };
    if raw.chars().any(|c| c.is_control() && !c.is_whitespace()) {
        bail!("{label} must be plain text");
    }
    let value = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if value.is_empty() {
        return Ok(None);
    }
    if value.chars().count() > max {
        bail!("{label} is at most {max} characters");
    }
    Ok(Some(value))
}

fn required<'a>(target: &'a Map<String, Value>, field: &str, kind: &str) -> Result<&'a str> {
    target
        .get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("{kind} needs {field}"))
}

fn clean_url(raw: &str) -> Result<String> {
    let url = Url::parse(raw.trim()).map_err(|_| anyhow!("web needs an absolute http or https URL"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        bail!("web needs an absolute http or https URL without credentials");
    }
    Ok(url.to_string())
}

fn exact_tab_key(raw: &str) -> Result<String> {
    let value = raw.trim();
    if value.is_empty() {
        bail!("tab needs id");
    }
    if value.chars().count() > 200 || value.chars().any(|c| c.is_control() || c.is_whitespace()) {
        bail!("tab id must be the exact key shown by list");
    }
    Ok(value.to_string())
}

async fn owned_agent(store: &WorldStore, caller: &WorldAgent, wanted: &str) -> Result<WorldAgent> {
    let owner = caller.owner_user_id.ok_or_else(|| anyhow!("you do not work for anyone"))?;
    store
        .find_agent_in(caller.org_id, wanted.trim().trim_start_matches('@'))
        .await?
        .filter(|agent| agent.owner_user_id == Some(owner))
        .ok_or_else(|| anyhow!("no agent called {wanted} works for your owner; use world_agents for exact agent and people handles"))
}

async fn device(store: &WorldStore, owner: Uuid, wanted: &str) -> Result<(Uuid, String)> {
    let wanted = wanted.trim();
    let key = wanted.to_lowercase();
    let devices = RunnerStore::new(store.pool().clone()).list(owner).await?;
    if let Some(found) = devices.iter().find(|device| device.name.to_lowercase() == key || (key.len() >= 4 && device.id.to_string().starts_with(&key))) {
        return Ok((found.id, found.name.clone()));
    }
    let partial: Vec<_> = devices.iter().filter(|device| device.name.to_lowercase().contains(&key)).collect();
    match partial.as_slice() {
        [found] => Ok((found.id, found.name.clone())),
        [] => bail!("no device called {wanted}; use devices to see them"),
        _ => bail!("{wanted} matches more than one device; use its id from devices"),
    }
}

async fn target(store: &WorldStore, caller: &WorldAgent, raw: &Value) -> Result<Value> {
    let value = raw.as_object().ok_or_else(|| anyhow!("target must be an object"))?;
    if let Some(field) = value.keys().find(|field| !TARGET_FIELDS.contains(&field.as_str())) {
        bail!("unknown target field {field}");
    }
    let kind = value.get("kind").and_then(Value::as_str).map(str::trim).ok_or_else(|| anyhow!("target kind is required"))?;
    if !KINDS.contains(&kind) {
        bail!("target kind must be one of {}", KINDS.join(", "));
    }
    let owner = caller.owner_user_id.ok_or_else(|| anyhow!("you do not work for anyone"))?;
    let org = caller.org_id.ok_or_else(|| anyhow!("you are not in an organization"))?;
    let title = plain(value.get("title").and_then(Value::as_str), "title", 120)?;
    let summary = plain(value.get("summary").and_then(Value::as_str), "summary", 300)?;
    let mut out = Map::new();
    out.insert("kind".into(), json!(kind));
    match kind {
        "report" => {
            let wanted = required(value, "id", kind)?.trim_start_matches("report:");
            let report = store.find_report(owner, org, wanted).await?.ok_or_else(|| anyhow!("no report matches {wanted}; use list_reports"))?;
            out.insert("id".into(), json!(report.id));
            out.insert("title".into(), json!(report.title));
        }
        "quest" => {
            let wanted = required(value, "id", kind)?.trim_start_matches("quest:");
            let quest = super::quests::find_task(store, caller.org_id, wanted, "open").await.map_err(|problem| anyhow!(problem))?;
            let reachable = if quest.user_id == owner {
                true
            } else if let Some(agent) = quest.assigned_agent_id {
                store.get_agent(agent).await?.is_some_and(|agent| agent.owner_user_id == Some(owner))
            } else {
                false
            };
            if !reachable {
                bail!("you can open only your owner's quests");
            }
            out.insert("id".into(), json!(quest.id));
            out.insert("title".into(), json!(quest.title));
        }
        "agent" | "agentbrowser" => {
            let agent = owned_agent(store, caller, required(value, "id", kind)?).await?;
            out.insert("id".into(), json!(agent.id));
            out.insert("title".into(), json!(agent.name));
        }
        "channel" => {
            let wanted = required(value, "id", kind)?;
            let channel = store.find_channel(caller.org_id, wanted).await?.ok_or_else(|| anyhow!("no channel matches {wanted}"))?;
            if !store.agent_reaches_channel(channel.id, caller.id, true).await? {
                bail!("that is a private conversation you cannot open");
            }
            out.insert("id".into(), json!(channel.id));
            out.insert("title".into(), json!(channel.name));
        }
        "patch" => {
            let id = Uuid::parse_str(required(value, "id", kind)?).map_err(|_| anyhow!("patch id must be a full upload UUID"))?;
            out.insert("id".into(), json!(id));
            if let Some(title) = title {
                out.insert("title".into(), json!(title));
            }
            if let Some(summary) = summary {
                out.insert("summary".into(), json!(summary));
            }
        }
        "terminal" => {
            if let Some(wanted) = value.get("id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()) {
                let (id, name) = device(store, owner, wanted).await?;
                out.insert("id".into(), json!(id));
                out.insert("title".into(), json!(name));
            } else if let Some(title) = title {
                out.insert("title".into(), json!(title));
            }
        }
        "web" => {
            out.insert("url".into(), json!(clean_url(required(value, "url", kind)?)?));
            if let Some(title) = title {
                out.insert("title".into(), json!(title));
            }
        }
        "tab" => {
            let id = exact_tab_key(required(value, "id", kind)?)?;
            out.insert("id".into(), json!(id));
            if let Some(title) = title {
                out.insert("title".into(), json!(title));
            }
        }
        "browser" | "marketplace" => {
            if let Some(title) = title {
                out.insert("title".into(), json!(title));
            }
        }
        _ => unreachable!(),
    }
    Ok(Value::Object(out))
}

fn request(args: &Value) -> Result<(&str, Option<&Value>, Option<&str>)> {
    let action = args.get("action").and_then(Value::as_str).map(str::trim).ok_or_else(|| anyhow!("action is required"))?;
    if !ACTIONS.contains(&action) {
        bail!("action must be one of {}", ACTIONS.join(", "));
    }
    let placement = args.get("placement").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
    let placement = placement.map(|value| OLDER_PLACEMENTS.iter().find(|(old, _)| *old == value).map_or(value, |(_, split)| *split));
    let placement = match placement {
        Some(value) if PLACEMENTS.contains(&value) => Some(value),
        Some(_) => bail!("placement must be one of {}", PLACEMENTS.join(", ")),
        None => None,
    };
    let placement = match (action, placement) {
        ("open", None) => Some("center"),
        ("open" | "move", placement) => placement,
        (_, Some(_)) => bail!("placement is only for open or move"),
        (_, None) => None,
    };
    if action == "move" && placement.is_none() {
        bail!("move needs placement");
    }
    let target = match (action, args.get("target")) {
        ("list", None | Some(Value::Null)) => None,
        ("list", Some(_)) => bail!("list does not take a target"),
        (_, Some(raw)) => Some(raw),
        _ => bail!("{action} needs a target"),
    };
    Ok((action, target, placement))
}

pub async fn call(store: &WorldStore, caller: &WorldAgent, args: &Value) -> Result<String> {
    let (action, raw_target, placement) = request(args)?;
    let target = match raw_target {
        Some(raw) => Some(target(store, caller, raw).await?),
        None => None,
    };
    let owner = caller.owner_user_id.ok_or_else(|| anyhow!("you do not work for anyone"))?;
    let org = caller.org_id.ok_or_else(|| anyhow!("you are not in an organization"))?;
    let mut payload = json!({
        "owner_user_id": owner,
        "org_id": org,
        "action": action,
        "quiet": true
    });
    if let Some(target) = target {
        payload["target"] = target;
    }
    if let Some(placement) = placement {
        payload["placement"] = json!(placement);
    }
    store.emit(NewEvent::new("tabs.manage").agent(caller.id).payload(payload), None).await?;
    Ok(if action == "list" {
        "Queued a request for the active Loka browser to show its current tab list. It works only in an open desktop-sized web or Mac session, and this tool receives no live confirmation.".into()
    } else {
        format!("Queued a request to {action} that tab in the active Loka browser. It works only in an open desktop-sized web or Mac session, and this tool receives no live confirmation.")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_gate_needs_a_private_owner_device_turn() {
        assert!(gate(true, false, true).is_ok());
        assert!(gate(false, false, true).unwrap_err().to_string().contains("shared"));
        assert!(gate(true, true, true).unwrap_err().to_string().contains("other than your owner"));
        assert!(gate(true, false, false).unwrap_err().to_string().contains("private chat"));
    }

    #[test]
    fn web_urls_and_plain_labels_are_bounded() {
        assert_eq!(clean_url("https://example.com/path?q=1").unwrap(), "https://example.com/path?q=1");
        assert!(clean_url("https://name:secret@example.com").is_err());
        assert!(clean_url("javascript:alert(1)").is_err());
        assert_eq!(exact_tab_key(" report:123 ").unwrap(), "report:123");
        assert!(exact_tab_key("Launch notes").is_err());
        assert_eq!(plain(Some("  Review\nchanges "), "title", 20).unwrap().as_deref(), Some("Review changes"));
        assert!(plain(Some("bad\u{1b}"), "title", 20).is_err());
        assert!(plain(Some(&"x".repeat(21)), "title", 20).is_err());
    }

    #[test]
    fn schema_names_every_action_target_and_placement() {
        let build = |name: &str, description: &str, properties: Value, required: &[&str]| {
            json!({ "name": name, "description": description, "inputSchema": { "properties": properties, "required": required } })
        };
        let schema = tools(build).pop().unwrap();
        assert_eq!(schema["inputSchema"]["properties"]["action"]["enum"], json!(ACTIONS));
        assert_eq!(schema["inputSchema"]["properties"]["target"]["properties"]["kind"]["enum"], json!(KINDS));
        assert_eq!(schema["inputSchema"]["properties"]["placement"]["enum"], json!(PLACEMENTS));
        assert_eq!(schema["inputSchema"]["required"], json!(["action"]));
    }

    #[test]
    fn requests_validate_action_target_and_placement_together() {
        assert_eq!(request(&json!({ "action": "list" })).unwrap(), ("list", None, None));
        let open = json!({ "action": "open", "target": { "kind": "browser" } });
        let (action, target, placement) = request(&open).unwrap();
        assert_eq!((action, target.unwrap()["kind"].as_str(), placement), ("open", Some("browser"), Some("center")));
        assert!(request(&json!({ "action": "move", "target": { "kind": "tab", "id": "MAIN" } })).unwrap_err().to_string().contains("needs placement"));
        assert!(request(&json!({ "action": "focus", "placement": "left", "target": { "kind": "tab", "id": "MAIN" } })).unwrap_err().to_string().contains("only for open or move"));
        assert!(request(&json!({ "action": "list", "target": { "kind": "browser" } })).unwrap_err().to_string().contains("does not take a target"));
        assert!(request(&json!({ "action": "split" })).unwrap_err().to_string().contains("action must be"));
        let older = json!({ "action": "move", "placement": "bottom", "target": { "kind": "tab", "id": "MAIN" } });
        assert_eq!(request(&older).unwrap().2, Some("split_down"));
        assert!(request(&json!({ "action": "move", "placement": "ceiling", "target": { "kind": "tab", "id": "MAIN" } })).unwrap_err().to_string().contains("placement must be"));
    }
}
