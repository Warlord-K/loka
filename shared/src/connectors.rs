use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthMode {
    McpOauth,
    ServerOauth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Connector {
    pub provider: &'static str,
    pub slug: &'static str,
    pub name: &'static str,
    pub summary: &'static str,
    pub category: &'static str,
    pub auth_mode: AuthMode,
    pub scopes: &'static [&'static str],
    pub capabilities: &'static [&'static str],
    pub tools: &'static [&'static str],
    pub schedule_tools: &'static [&'static str],
    pub supports_webhook: bool,
    pub webhook_source: Option<&'static str>,
    pub mcp_url: Option<&'static str>,
    pub mcp_server_name: Option<&'static str>,
    pub api_key_env: Option<&'static str>,
    pub fallback_hint: Option<&'static str>,
    pub access_levels: &'static [&'static str],
}

pub const PROVIDER_LINEAR: &str = "linear";
pub const PROVIDER_GOOGLE_CALENDAR: &str = "google_calendar";
pub const PROVIDER_GMAIL: &str = "gmail";
pub const PROVIDER_NOTION: &str = "notion";

pub const ACCESS_LEVELS: &[&str] = &["read", "draft", "write"];

pub const CONNECTORS: &[Connector] = &[
    Connector {
        provider: PROVIDER_LINEAR,
        slug: "linear",
        name: "Linear",
        summary: "Read and update Linear issues, projects, and cycles, plus receive instant webhooks.",
        category: "project_tracking",
        auth_mode: AuthMode::McpOauth,
        scopes: &["read", "write"],
        capabilities: &[
            "Search, create, and update Linear issues via MCP",
            "Receive per-user Linear webhooks with zero-AI filtering",
        ],
        tools: &[],
        schedule_tools: &[],
        supports_webhook: true,
        webhook_source: Some("linear"),
        mcp_url: Some("https://mcp.linear.app/mcp"),
        mcp_server_name: Some("linear"),
        api_key_env: Some("LINEAR_API_KEY"),
        fallback_hint: Some("For headless or cloud-only setups, add LINEAR_API_KEY in Settings > Keys and use API key mode."),
        access_levels: &["read", "write"],
    },
    Connector {
        provider: PROVIDER_GOOGLE_CALENDAR,
        slug: "google-calendar",
        name: "Google Calendar",
        summary: "List, search, and create calendar events server-side with zero-AI schedule checks.",
        category: "calendar",
        auth_mode: AuthMode::ServerOauth,
        scopes: &[
            "https://www.googleapis.com/auth/calendar.readonly",
            "https://www.googleapis.com/auth/calendar.events",
            "https://www.googleapis.com/auth/userinfo.email",
        ],
        capabilities: &[
            "List and inspect upcoming events without exposing tokens to CLIs",
            "Create events when an agent has write access",
            "Run zero-AI conditional schedules on upcoming meetings",
        ],
        tools: &["calendar_list_events", "calendar_get_event", "calendar_create_event"],
        schedule_tools: &["calendar_list_events", "calendar_get_event"],
        supports_webhook: false,
        webhook_source: None,
        mcp_url: None,
        mcp_server_name: None,
        api_key_env: None,
        fallback_hint: Some("Self-hosted instances without Google OAuth credentials can connect Google Calendar via workspace-mcp in Kit."),
        access_levels: &["read", "write"],
    },
    Connector {
        provider: PROVIDER_GMAIL,
        slug: "gmail",
        name: "Gmail",
        summary: "Search messages, read threads, and create drafts server-side without exposing tokens.",
        category: "email",
        auth_mode: AuthMode::ServerOauth,
        scopes: &[
            "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/gmail.compose",
            "https://www.googleapis.com/auth/userinfo.email",
        ],
        capabilities: &[
            "Search and read messages server-side with zero CLI token exposure",
            "Create email drafts for your review (sending stays behind your approval)",
            "Run zero-AI conditional schedules on inbox queries",
        ],
        tools: &["gmail_search", "gmail_read_message", "gmail_create_draft"],
        schedule_tools: &["gmail_search", "gmail_read_message"],
        supports_webhook: false,
        webhook_source: None,
        mcp_url: None,
        mcp_server_name: None,
        api_key_env: None,
        fallback_hint: Some("Self-hosted instances without Google OAuth credentials can connect Gmail via workspace-mcp in Kit."),
        access_levels: &["read", "draft"],
    },
    Connector {
        provider: PROVIDER_NOTION,
        slug: "notion",
        name: "Notion",
        summary: "Search, read, and update Notion pages and databases through Notion MCP.",
        category: "docs",
        auth_mode: AuthMode::McpOauth,
        scopes: &["read", "write"],
        capabilities: &[
            "Search and read Notion workspaces via MCP",
            "Update pages and databases from agent turns",
        ],
        tools: &[],
        schedule_tools: &[],
        supports_webhook: false,
        webhook_source: None,
        mcp_url: Some("https://mcp.notion.com/mcp"),
        mcp_server_name: Some("notion"),
        api_key_env: Some("NOTION_TOKEN"),
        fallback_hint: Some("For headless or cloud-only setups, add NOTION_TOKEN in Settings > Keys and use API key mode."),
        access_levels: &["read", "write"],
    },
];

pub fn canonical_provider(raw: &str) -> Option<&'static str> {
    let key = raw.trim().to_ascii_lowercase().replace('-', "_");
    match key.as_str() {
        "linear" => Some(PROVIDER_LINEAR),
        "google_calendar" | "calendar" | "gcal" => Some(PROVIDER_GOOGLE_CALENDAR),
        "gmail" | "google_mail" | "mail" => Some(PROVIDER_GMAIL),
        "notion" => Some(PROVIDER_NOTION),
        _ => None,
    }
}

pub fn find_connector(raw: &str) -> Option<&'static Connector> {
    let provider = canonical_provider(raw)?;
    CONNECTORS.iter().find(|c| c.provider == provider)
}

pub fn valid_access_level(provider: &str, level: &str) -> bool {
    find_connector(provider)
        .is_some_and(|c| c.access_levels.contains(&level))
}

pub fn mcp_definition(provider: &str, use_api_key: bool) -> Option<Value> {
    let connector = find_connector(provider)?;
    if connector.auth_mode != AuthMode::McpOauth {
        return None;
    }
    let url = connector.mcp_url?;
    if use_api_key {
        let key_env = connector.api_key_env?;
        let auth_value = if connector.provider == PROVIDER_LINEAR {
            format!("${{secret:{key_env}}}")
        } else {
            format!("Bearer ${{secret:{key_env}}}")
        };
        return Some(json!({
            "url": url,
            "headers": {
                "Authorization": auth_value
            }
        }));
    }
    Some(json!({
        "command": "npx",
        "args": ["-y", "mcp-remote", url]
    }))
}

pub fn workspace_mcp_fallback_definition() -> Value {
    json!({
        "command": "uvx",
        "args": ["workspace-mcp", "--tool-tier", "core"]
    })
}

pub fn is_google_provider(provider: &str) -> bool {
    matches!(provider, PROVIDER_GOOGLE_CALENDAR | PROVIDER_GMAIL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_aliases_and_canonical_providers() {
        assert_eq!(canonical_provider("linear"), Some(PROVIDER_LINEAR));
        assert_eq!(canonical_provider("google-calendar"), Some(PROVIDER_GOOGLE_CALENDAR));
        assert_eq!(canonical_provider("google_calendar"), Some(PROVIDER_GOOGLE_CALENDAR));
        assert_eq!(canonical_provider("calendar"), Some(PROVIDER_GOOGLE_CALENDAR));
        assert_eq!(canonical_provider("gmail"), Some(PROVIDER_GMAIL));
        assert_eq!(canonical_provider("notion"), Some(PROVIDER_NOTION));
        assert_eq!(canonical_provider("unknown"), None);
    }

    #[test]
    fn builds_linear_oauth_and_api_key_definitions() {
        let oauth = mcp_definition("linear", false).unwrap();
        assert_eq!(oauth["command"], "npx");
        assert_eq!(oauth["args"], json!(["-y", "mcp-remote", "https://mcp.linear.app/mcp"]));

        let fallback = mcp_definition("linear", true).unwrap();
        assert_eq!(fallback["url"], "https://mcp.linear.app/mcp");
        assert_eq!(fallback["headers"]["Authorization"], "${secret:LINEAR_API_KEY}");

        assert!(mcp_definition("google-calendar", false).is_none());
    }

    #[test]
    fn validates_provider_access_levels() {
        assert!(valid_access_level("google_calendar", "read"));
        assert!(valid_access_level("google_calendar", "write"));
        assert!(!valid_access_level("google_calendar", "draft"));
        assert!(valid_access_level("gmail", "read"));
        assert!(valid_access_level("gmail", "draft"));
        assert!(!valid_access_level("gmail", "write"));
    }
}
