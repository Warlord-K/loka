#[allow(unused_imports)]
use super::*;

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct McpServerEntry {
    pub id: Uuid,
    pub name: String,
    pub definition: Value,
    pub scope: String,
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
    #[sqlx(default)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duplicate_of: Option<String>,
}

pub fn keyless_definition(definition: &Value) -> bool {
    let refs_only = ["env", "headers"].iter().all(|key| match definition.get(*key) {
        None | Some(Value::Null) => true,
        Some(Value::Object(map)) => map.values().all(|v| {
            v.as_str().is_some_and(|text| {
                let text = text.trim();
                text.starts_with("${secret:") && text.ends_with('}') && text.matches("${").count() == 1
            })
        }),
        Some(_) => false,
    });
    let args_clean = definition
        .get("args")
        .and_then(Value::as_array)
        .is_none_or(|args| args.iter().filter_map(Value::as_str).all(|arg| !looks_secret(arg)));
    let url_clean = definition.get("url").and_then(Value::as_str).is_none_or(|url| mask_url(url) == url);
    refs_only && args_clean && url_clean
}

pub(crate) fn looks_secret(text: &str) -> bool {
    if text.contains("${secret:") {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    if ["token", "key", "secret", "password", "bearer", "authorization"].iter().any(|word| lower.contains(word)) && text.contains(['=', ':']) {
        return true;
    }
    let value = text.rsplit(['=', ' ']).next().unwrap_or(text);
    value.len() >= 20
        && !value.contains('/')
        && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && value.chars().any(|c| c.is_ascii_digit())
        && value.chars().any(|c| c.is_ascii_alphabetic())
}

pub(crate) fn mask_text(text: &str) -> String {
    match text.find(['=', ':']) {
        Some(at) => format!("{}***", &text[..=at]),
        None => "***".into(),
    }
}

pub(crate) fn mask_url(url: &str) -> String {
    let (base, query) = match url.split_once('?') {
        Some((base, query)) => (base, Some(query)),
        None => (url, None),
    };
    let base = match base.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
            match authority.rsplit_once('@') {
                Some((_, host)) => format!("{scheme}://***@{host}{path}"),
                None => base.to_string(),
            }
        }
        None => base.to_string(),
    };
    match query {
        Some(query) => {
            let masked = query
                .split('&')
                .map(|pair| match pair.split_once('=') {
                    Some((name, _)) => format!("{name}=***"),
                    None => pair.to_string(),
                })
                .collect::<Vec<_>>()
                .join("&");
            format!("{base}?{masked}")
        }
        None => base,
    }
}

impl McpServerEntry {
    pub fn masked(mut self) -> Self {
        for key in ["env", "headers"] {
            if let Some(map) = self.definition.get_mut(key).and_then(Value::as_object_mut) {
                for v in map.values_mut() {
                    *v = Value::String("***".into());
                }
            }
        }
        if let Some(args) = self.definition.get_mut("args").and_then(Value::as_array_mut) {
            for arg in args.iter_mut() {
                if let Some(text) = arg.as_str().filter(|text| looks_secret(text)) {
                    *arg = Value::String(mask_text(text));
                }
            }
        }
        if let Some(url) = self.definition.get_mut("url") {
            if let Some(text) = url.as_str() {
                *url = Value::String(mask_url(text));
            }
        }
        self
    }
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct SkillEntry {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub body: String,
    pub source_url: Option<String>,
    pub scope: String,
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KitKind {
    McpServer,
    Skill,
}

pub fn raw_skill_url(url: &str) -> String {
    let url = url.trim();
    if let Some(rest) = url.strip_prefix("https://github.com/") {
        if let Some((repo, path)) = rest.split_once("/blob/") {
            let full = format!("https://raw.githubusercontent.com/{repo}/{path}");
            return if full.ends_with(".md") { full } else { format!("{}/SKILL.md", full.trim_end_matches('/')) };
        }
        if let Some((repo, path)) = rest.split_once("/tree/") {
            return format!("https://raw.githubusercontent.com/{repo}/{}/SKILL.md", path.trim_end_matches('/'));
        }
    }
    url.to_string()
}

pub async fn fetch_skill(url: &str) -> Result<(Option<String>, Option<String>, String)> {
    let raw = raw_skill_url(url);
    let text = crate::feeds::get_public_text(&raw, 200_000).await?;
    Ok(parse_skill_markdown(&text))
}

pub(super) const OWN_NOTES: &str = "s.name LIKE '%-notes' AND s.scope = 'agent' AND s.created_by IS NOT DISTINCT FROM $2
     AND EXISTS (SELECT 1 FROM agent_skills a WHERE a.skill_id = s.id AND a.agent_id = $1)
     AND NOT EXISTS (SELECT 1 FROM agent_skills a WHERE a.skill_id = s.id AND a.agent_id <> $1)";

pub const NOTES_MAX_BYTES: usize = 8 * 1024;

pub fn check_notes(name: &str, markdown: &str) -> Result<String> {
    if markdown.len() > NOTES_MAX_BYTES {
        anyhow::bail!("notes are {} bytes; keep them under {NOTES_MAX_BYTES}", markdown.len());
    }
    let (front_name, description, body) = parse_skill_markdown(markdown);
    if front_name.as_deref() != Some(name) {
        anyhow::bail!("start with frontmatter whose name is {name}: ---\\nname: {name}\\ndescription: ...\\n---");
    }
    let description = description.ok_or_else(|| anyhow::anyhow!("add a description to the frontmatter"))?;
    if body.is_empty() {
        anyhow::bail!("add your notes below the frontmatter");
    }
    Ok(description)
}

pub const BUILTIN_SKILLS: &[(&str, &str)] = &[
    ("suggest-quests", include_str!("../../../skills/suggest-quests/SKILL.md")),
    ("repo-team", include_str!("../../../skills/repo-team/SKILL.md")),
    ("goal-kit", include_str!("../../../skills/goal-kit/SKILL.md")),
];

pub fn builtin_skill(name: &str) -> Option<&'static str> {
    BUILTIN_SKILLS.iter().find(|(n, _)| *n == name.trim()).map(|(_, body)| *body)
}

pub fn parse_skill_markdown(markdown: &str) -> (Option<String>, Option<String>, String) {
    let trimmed = markdown.trim_start();
    let Some(rest) = trimmed.strip_prefix("---") else {
        return (None, None, markdown.to_string());
    };
    let Some(end) = rest.find("\n---") else {
        return (None, None, markdown.to_string());
    };
    let front = &rest[..end];
    let body = rest[end + 4..].trim_start_matches(['-', '\n', '\r']);
    let field = |key: &str| {
        front.lines().find_map(|l| {
            l.trim()
                .strip_prefix(key)
                .and_then(|v| v.trim_start().strip_prefix(':'))
                .map(|v| v.trim().trim_matches('"').trim_matches('\'').to_string())
                .filter(|v| !v.is_empty())
        })
    };
    (
        field("name"),
        field("description"),
        if body.trim().is_empty() { String::new() } else { markdown.to_string() },
    )
}

impl WorldStore {
    pub async fn kit_creator(&self, kind: KitKind, id: Uuid) -> Result<Option<(String, Option<Uuid>)>> {
        let sql = match kind {
            KitKind::McpServer => "SELECT scope, created_by FROM world_mcp_servers WHERE id = $1",
            KitKind::Skill => "SELECT scope, created_by FROM world_skills WHERE id = $1",
        };
        Ok(sqlx::query_as::<_, (String, Option<Uuid>)>(sql).bind(id).fetch_optional(&self.pool).await?)
    }

    pub async fn upsert_mcp_server(
        &self,
        name: &str,
        definition: &Value,
        scope: &str,
        created_by: Option<Uuid>,
        org: Option<Uuid>,
    ) -> Result<McpServerEntry> {
        crate::environment::validate_mcp_transport(definition)?;
        sqlx::query_as::<_, McpServerEntry>(
            "INSERT INTO world_mcp_servers (name, definition, scope, created_by, org_id) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (name) DO UPDATE SET definition = EXCLUDED.definition, scope = EXCLUDED.scope, enabled = TRUE
             WHERE world_mcp_servers.created_by IS NOT DISTINCT FROM EXCLUDED.created_by
               AND world_mcp_servers.org_id = EXCLUDED.org_id
             RETURNING id, name, definition, scope, enabled, created_at",
        )
        .bind(name)
        .bind(definition)
        .bind(scope)
        .bind(created_by)
        .bind(org)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| anyhow::anyhow!("MCP server name belongs to another owner"))
    }

    pub async fn mcp_server_usable_by(&self, server_id: Uuid, owner: Option<Uuid>, org: Option<Uuid>) -> Result<bool> {
        let row: Option<(String, Option<Uuid>, Value)> =
            sqlx::query_as("SELECT scope, created_by, definition FROM world_mcp_servers WHERE id = $1 AND org_id = $2")
                .bind(server_id)
                .bind(org)
                .fetch_optional(&self.pool)
                .await?;
        Ok(row.is_some_and(|(scope, created_by, definition)| {
            scope == "global" || (owner.is_some() && created_by == owner) || keyless_definition(&definition)
        }))
    }

    pub async fn list_mcp_servers(&self, org: Option<Uuid>) -> Result<Vec<McpServerEntry>> {
        Ok(sqlx::query_as::<_, McpServerEntry>(
            "SELECT m.id, m.name, m.definition, m.scope, m.enabled, m.created_at,
                    (SELECT MIN(o.name) FROM world_mcp_servers o
                      WHERE o.org_id = m.org_id AND o.id <> m.id AND o.name < m.name
                        AND o.created_by IS NOT DISTINCT FROM m.created_by
                        AND (o.definition - 'shared') = (m.definition - 'shared')) AS duplicate_of
             FROM world_mcp_servers m WHERE m.org_id = $1 ORDER BY m.name",
        )
        .bind(org)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn without_mcp_secrets(
        &self,
        agent_id: Uuid,
        environment: std::collections::BTreeMap<String, String>,
    ) -> Result<std::collections::BTreeMap<String, String>> {
        if environment.is_empty() {
            return Ok(environment);
        }
        let servers = self.mcp_servers_for(agent_id).await?;
        Ok(crate::environment::without_secret_references(environment, servers.iter().map(|entry| &entry.definition)))
    }

    pub async fn mcp_servers_for(&self, agent_id: Uuid) -> Result<Vec<McpServerEntry>> {
        Ok(sqlx::query_as::<_, McpServerEntry>(
            "SELECT id, name, definition, scope, enabled, created_at FROM (
               SELECT DISTINCT ON (m.definition - 'shared') m.id, m.name, m.definition, m.scope, m.enabled, m.created_at
               FROM world_mcp_servers m
               WHERE m.enabled AND m.org_id = (SELECT p.org_id FROM agent_profiles p WHERE p.id = $1) AND (m.scope = 'global'
                 OR EXISTS (SELECT 1 FROM agent_mcp_servers a WHERE a.server_id = m.id AND a.agent_id = $1))
               ORDER BY m.definition - 'shared', m.name
             ) kit ORDER BY name",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn delete_mcp_server(&self, id: Uuid, org: Option<Uuid>) -> Result<u64> {
        Ok(sqlx::query("DELETE FROM world_mcp_servers WHERE id = $1 AND org_id = $2")
            .bind(id)
            .bind(org)
            .execute(&self.pool)
            .await?
            .rows_affected())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upsert_skill(
        &self,
        name: &str,
        description: &str,
        body: &str,
        source_url: Option<&str>,
        scope: &str,
        created_by: Option<Uuid>,
        org: Option<Uuid>,
    ) -> Result<SkillEntry> {
        sqlx::query_as::<_, SkillEntry>(
            "INSERT INTO world_skills (name, description, body, source_url, scope, created_by, org_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (org_id, name) DO UPDATE SET description = EXCLUDED.description, body = EXCLUDED.body,
               source_url = EXCLUDED.source_url, scope = EXCLUDED.scope, enabled = TRUE, updated_at = NOW()
             WHERE world_skills.created_by IS NOT DISTINCT FROM EXCLUDED.created_by
             RETURNING id, name, description, body, source_url, scope, enabled, created_at",
        )
        .bind(name)
        .bind(description)
        .bind(body)
        .bind(source_url)
        .bind(scope)
        .bind(created_by)
        .bind(org)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| anyhow::anyhow!("skill name belongs to another owner"))
    }

    pub async fn list_skills(&self) -> Result<Vec<SkillEntry>> {
        Ok(sqlx::query_as::<_, SkillEntry>(
            "SELECT id, name, description, body, source_url, scope, enabled, created_at FROM world_skills ORDER BY name",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn visible_skills(&self, user: Option<Uuid>, admin: bool, org: Option<Uuid>) -> Result<Vec<SkillEntry>> {
        Ok(sqlx::query_as::<_, SkillEntry>(
            "SELECT id, name, description, body, source_url, scope, enabled, created_at FROM world_skills s
             WHERE s.org_id = $3 AND ($2 OR s.scope = 'global' OR s.created_by = $1
               OR EXISTS (SELECT 1 FROM agent_skills a JOIN agent_profiles p ON p.id = a.agent_id
                          WHERE a.skill_id = s.id AND p.org_id = $3
                            AND (p.owner_user_id = $1 OR (p.visibility = 'public' AND s.name NOT LIKE '%-notes'))))
             ORDER BY name",
        )
        .bind(user)
        .bind(admin)
        .bind(org)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn skills_for(&self, agent_id: Uuid) -> Result<Vec<SkillEntry>> {
        Ok(sqlx::query_as::<_, SkillEntry>(
            "SELECT id, name, description, body, source_url, scope, enabled, created_at FROM world_skills s
             WHERE s.enabled AND ((s.scope = 'global' AND s.org_id = (SELECT p.org_id FROM agent_profiles p WHERE p.id = $1))
               OR EXISTS (SELECT 1 FROM agent_skills a WHERE a.skill_id = s.id AND a.agent_id = $1))
             ORDER BY name",
        )
        .bind(agent_id)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn own_notes_skill(&self, agent_id: Uuid, owner: Option<Uuid>) -> Result<Option<SkillEntry>> {
        let found = sqlx::query_as::<_, SkillEntry>(&format!(
            "SELECT id, name, description, body, source_url, scope, enabled, created_at FROM world_skills s
             WHERE {OWN_NOTES} ORDER BY s.created_at LIMIT 2"
        ))
        .bind(agent_id)
        .bind(owner)
        .fetch_all(&self.pool)
        .await?;
        if found.len() > 1 {
            anyhow::bail!(
                "you have more than one notes skill ({}, {}); ask a person to remove one",
                found[0].name,
                found[1].name
            );
        }
        Ok(found.into_iter().next())
    }

    pub async fn save_own_notes(
        &self,
        agent_id: Uuid,
        owner: Option<Uuid>,
        existing: Option<Uuid>,
        name: &str,
        description: &str,
        body: &str,
    ) -> Result<SkillEntry> {
        let columns = "id, name, description, body, source_url, scope, enabled, created_at";
        if let Some(id) = existing {
            return sqlx::query_as::<_, SkillEntry>(&format!(
                "UPDATE world_skills s SET description = $4, body = $5, enabled = TRUE, updated_at = NOW()
                 WHERE s.id = $3 AND {OWN_NOTES} RETURNING {columns}"
            ))
            .bind(agent_id)
            .bind(owner)
            .bind(id)
            .bind(description)
            .bind(body)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| anyhow::anyhow!("your notes skill changed hands; try again"));
        }
        let mut tx = self.pool.begin().await?;
        let skill = sqlx::query_as::<_, SkillEntry>(&format!(
            "INSERT INTO world_skills (name, description, body, scope, created_by, org_id)
             VALUES ($1, $2, $3, 'agent', $4, (SELECT org_id FROM agent_profiles WHERE id = $5))
             ON CONFLICT (org_id, name) DO NOTHING RETURNING {columns}"
        ))
        .bind(name)
        .bind(description)
        .bind(body)
        .bind(owner)
        .bind(agent_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| anyhow::anyhow!("a skill named {name} already exists and is not yours to edit"))?;
        sqlx::query("INSERT INTO agent_skills (agent_id, skill_id) VALUES ($1, $2)")
            .bind(agent_id)
            .bind(skill.id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(skill)
    }

    pub async fn delete_skill(&self, id: Uuid, org: Option<Uuid>) -> Result<u64> {
        Ok(sqlx::query("DELETE FROM world_skills WHERE id = $1 AND org_id = $2")
            .bind(id)
            .bind(org)
            .execute(&self.pool)
            .await?
            .rows_affected())
    }

    pub async fn attach_mcp_server(&self, agent_id: Uuid, server_id: Uuid, attach: bool) -> Result<()> {
        let sql = if attach {
            "INSERT INTO agent_mcp_servers (agent_id, server_id)
             SELECT a.id, m.id FROM agent_profiles a JOIN world_mcp_servers m ON m.id = $2 AND m.org_id = a.org_id
             WHERE a.id = $1 ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM agent_mcp_servers WHERE agent_id = $1 AND server_id = $2"
        };
        sqlx::query(sql).bind(agent_id).bind(server_id).execute(&self.pool).await?;
        Ok(())
    }

    pub async fn attach_skill(&self, agent_id: Uuid, skill_id: Uuid, attach: bool) -> Result<()> {
        let sql = if attach {
            "INSERT INTO agent_skills (agent_id, skill_id)
             SELECT a.id, s.id FROM agent_profiles a JOIN world_skills s ON s.id = $2 AND s.org_id = a.org_id
             WHERE a.id = $1 ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM agent_skills WHERE agent_id = $1 AND skill_id = $2"
        };
        sqlx::query(sql).bind(agent_id).bind(skill_id).execute(&self.pool).await?;
        Ok(())
    }

    pub async fn notes_updated_since(&self, agent_id: Uuid, owner: Option<Uuid>, since: DateTime<Utc>) -> Result<bool> {
        Ok(sqlx::query_scalar::<_, bool>(&format!(
            "SELECT EXISTS(SELECT 1 FROM world_skills s WHERE {OWN_NOTES} AND s.updated_at >= $3)"
        ))
        .bind(agent_id)
        .bind(owner)
        .bind(since)
        .fetch_one(&self.pool)
        .await?)
    }

}
