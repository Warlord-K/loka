use anyhow::{anyhow, bail, Result};
use loka_shared::world::{NewEvent, WorldAgent, WorldStore};
use serde_json::{json, Value};

pub const BROWSER_TOOLS: &[&str] = &["show_browsers"];
pub const MAX_PANES: usize = 4;
const TITLE_CHARS: usize = 40;
const PROFILE_CHARS: usize = 40;

pub fn tools(tool: fn(&str, &str, Value, &[&str]) -> Value) -> Vec<Value> {
    vec![tool(
        "show_browsers",
        "Lay out up to four of your person's agents' live browsers as tabs split side by side in Loka, so they can watch each agent work and take control when needed. Use it when they ask to watch agents browse, or right after you hand several agents browser work (one quest or message each). pages is one entry per browser in order: agent (name or handle of one of your person's agents, you included) and an optional short title such as the task. logins asks your person to let those agents use the cookies of one of their browser profiles (for example Personal or Work); they approve or decline it above the first browser, you never grant it yourself. It only shows in the Loka Mac app.",
        json!({
            "pages": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "agent": { "type": "string", "description": "Agent name or handle" },
                        "title": { "type": "string", "description": "Optional short title, at most 40 characters" }
                    },
                    "required": ["agent"]
                },
                "description": "One to four panes, in order"
            },
            "logins": { "type": "string", "description": "Optional browser profile name to ask your person to share with these agents" }
        }),
        &["pages"],
    )]
}

pub fn clean_title(raw: Option<&str>) -> Option<String> {
    let text = raw?.split_whitespace().collect::<Vec<_>>().join(" ");
    let text: String = text.chars().take(TITLE_CHARS).collect();
    (!text.is_empty()).then_some(text)
}

pub fn clean_profile(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim();
    (!text.is_empty() && text.chars().count() <= PROFILE_CHARS && !text.chars().any(char::is_control)).then(|| text.to_string())
}

pub async fn call(store: &WorldStore, caller: &WorldAgent, name: &str, args: &Value) -> Result<String> {
    if name != "show_browsers" {
        bail!("unknown browser tool {name}");
    }
    let owner = caller.owner_user_id.ok_or_else(|| anyhow!("you have no person to show browsers to"))?;
    let pages = args.get("pages").and_then(Value::as_array).filter(|p| !p.is_empty()).ok_or_else(|| anyhow!("give one to four pages, each with an agent"))?;
    if pages.len() > MAX_PANES {
        bail!("the browser shows at most {MAX_PANES} pages side by side");
    }
    let mut panes = Vec::new();
    let mut names = Vec::new();
    for page in pages {
        let wanted = page.get("agent").and_then(Value::as_str).map(str::trim).filter(|a| !a.is_empty()).ok_or_else(|| anyhow!("every page needs an agent"))?;
        let agent = store
            .find_agent_in(caller.org_id, wanted)
            .await?
            .filter(|a| a.owner_user_id == Some(owner))
            .ok_or_else(|| anyhow!("no agent called {wanted} works for your person; use world_agents for exact agent and people handles"))?;
        names.push(agent.name.clone());
        panes.push(json!({ "agent": agent.id, "title": clean_title(page.get("title").and_then(Value::as_str)) }));
    }
    let logins = clean_profile(args.get("logins").and_then(Value::as_str));
    store
        .emit(
            NewEvent::new("browser.show")
                .agent(caller.id)
                .payload(json!({ "owner_user_id": owner, "panes": panes, "logins": logins, "by": caller.name, "quiet": true })),
            None,
        )
        .await?;
    let login_note = match &logins {
        Some(profile) => format!(" They were asked whether these agents may use their {profile} logins; until they allow it, the agents browse with their own."),
        None => String::new(),
    };
    Ok(format!(
        "Asked the Loka Mac app to show {} side by side. Your person gets a notice in the Mac app, and the browsers open as split tabs when they click it.{login_note}",
        names.join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_and_profiles_stay_short_and_plain() {
        assert_eq!(clean_title(Some("  check   pricing\npage ")).as_deref(), Some("check pricing page"));
        assert_eq!(clean_title(Some(&"x".repeat(60))).map(|t| t.chars().count()), Some(TITLE_CHARS));
        assert_eq!(clean_title(Some("   ")), None);
        assert_eq!(clean_profile(Some(" Work ")).as_deref(), Some("Work"));
        assert_eq!(clean_profile(Some("a\nb")), None);
        assert_eq!(clean_profile(Some(&"p".repeat(41))), None);
    }
}
