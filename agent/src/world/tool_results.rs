use anyhow::{bail, Result};
use loka_shared::world::WorldStore;
use uuid::Uuid;

pub(crate) const INLINE_BYTES: usize = 8 * 1024;
pub(crate) const RANGE_BYTES: usize = 8_000;
pub(crate) const MAX_RANGE_BYTES: usize = 60_000;
pub(crate) const MAX_STORED_BYTES: usize = 16 * 1024 * 1024;
const KEPT_PER_SCOPE: i64 = 8;

#[derive(Clone, Copy)]
pub(crate) struct Scope {
    agent: Uuid,
    owner: Option<Uuid>,
    execution: Uuid,
    trusted_device: bool,
}

impl Scope {
    pub(crate) fn new(agent: Uuid, owner: Option<Uuid>, execution: Uuid, trusted_device: bool) -> Self {
        Self { agent, owner, execution, trusted_device }
    }
}

pub(crate) fn excerpt(text: &str, budget: usize, marker: &str) -> String {
    if text.len() <= budget {
        return text.to_string();
    }
    if marker.len() >= budget {
        return text[..boundary_at_or_before(text, budget)].to_string();
    }
    let available = budget - marker.len();
    let head_budget = available * 2 / 3;
    let head_end = prefix_end(text, head_budget);
    let tail_start = suffix_start(text, available - head_end);
    format!("{}{}{}", &text[..head_end], marker, &text[tail_start..])
}

pub(crate) async fn bounded(store: &WorldStore, scope: Scope, text: String) -> String {
    if text.len() <= INLINE_BYTES {
        return text;
    }
    if text.len() > MAX_STORED_BYTES {
        let marker = format!(
            "\n\n[Result shortened from {} bytes. It is above Loka's {} byte retrieval limit, so the omitted part is unavailable.]\n\n",
            text.len(),
            MAX_STORED_BYTES
        );
        return excerpt(&text, INLINE_BYTES, &marker);
    }
    let handle = match save(store, scope, &text).await {
        Ok(handle) => handle,
        Err(error) => {
            tracing::warn!(%error, "could not save shortened World tool result");
            let marker = format!(
                "\n\n[Result shortened from {} bytes. Retrieval is unavailable, so the omitted part cannot be read.]\n\n",
                text.len()
            );
            return excerpt(&text, INLINE_BYTES, &marker);
        }
    };
    let marker = format!(
        "\n\n[Result shortened from {} bytes. Read ranges with read_tool_result {{\"handle\":\"{handle}\",\"offset\":0,\"limit\":{RANGE_BYTES}}}, or deliberately read all of it with {{\"handle\":\"{handle}\",\"full\":true}}.]\n\n",
        text.len()
    );
    excerpt(&text, INLINE_BYTES, &marker)
}

async fn save(store: &WorldStore, scope: Scope, text: &str) -> Result<Uuid> {
    let handle = Uuid::new_v4();
    let mut tx = store.pool().begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(scope_lock(scope))
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO world_tool_results (id, agent_id, owner_user_id, execution_scope, trusted_device, body, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '2 hours')",
    )
    .bind(handle)
    .bind(scope.agent)
    .bind(scope.owner)
    .bind(scope.execution)
    .bind(scope.trusted_device)
    .bind(text.as_bytes())
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM world_tool_results
         WHERE agent_id = $1 AND owner_user_id IS NOT DISTINCT FROM $2 AND execution_scope = $3 AND trusted_device = $4
           AND id NOT IN (
             SELECT id FROM world_tool_results
             WHERE agent_id = $1 AND owner_user_id IS NOT DISTINCT FROM $2 AND execution_scope = $3 AND trusted_device = $4
             ORDER BY created_at DESC, id DESC LIMIT $5
           )",
    )
    .bind(scope.agent)
    .bind(scope.owner)
    .bind(scope.execution)
    .bind(scope.trusted_device)
    .bind(KEPT_PER_SCOPE)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(handle)
}

fn scope_lock(scope: Scope) -> String {
    format!(
        "{}:{}:{}:{}",
        scope.agent,
        scope.owner.map(|owner| owner.to_string()).unwrap_or_default(),
        scope.execution,
        scope.trusted_device
    )
}

pub(crate) async fn read(store: &WorldStore, scope: Scope, handle: Uuid, offset: usize, limit: usize, full: bool) -> Result<String> {
    let body: Option<Vec<u8>> = sqlx::query_scalar(
        "SELECT body FROM world_tool_results
         WHERE id = $1 AND agent_id = $2 AND owner_user_id IS NOT DISTINCT FROM $3
           AND execution_scope = $4 AND trusted_device = $5 AND expires_at > NOW()",
    )
    .bind(handle)
    .bind(scope.agent)
    .bind(scope.owner)
    .bind(scope.execution)
    .bind(scope.trusted_device)
    .fetch_optional(store.pool())
    .await?;
    let Some(body) = body else {
        bail!("that tool result is unknown, expired, or belongs to another session");
    };
    let body = String::from_utf8(body).map_err(|_| anyhow::anyhow!("that tool result is not valid UTF-8"))?;
    if full {
        return Ok(body);
    }
    range(&body, offset, limit)
}

fn range(text: &str, offset: usize, limit: usize) -> Result<String> {
    if offset > text.len() {
        bail!("offset {offset} is past the result's {} bytes", text.len());
    }
    if !text.is_char_boundary(offset) {
        bail!("offset {offset} is not a UTF-8 character boundary");
    }
    let limit = limit.clamp(1, MAX_RANGE_BYTES);
    let mut end = boundary_at_or_before(text, offset.saturating_add(limit).min(text.len()));
    if end == offset && offset < text.len() {
        end += text[offset..].chars().next().map(char::len_utf8).unwrap_or(0);
    }
    let header = format!("[bytes {offset}..{end} of {}; next_offset: {end}]\n", text.len());
    Ok(format!("{header}{}", &text[offset..end]))
}

fn boundary_at_or_before(text: &str, mut at: usize) -> usize {
    at = at.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn prefix_end(text: &str, budget: usize) -> usize {
    let end = boundary_at_or_before(text, budget);
    let line = text[..end].rfind('\n').map(|at| at + 1).unwrap_or(end);
    if line >= budget / 2 { line } else { end }
}

fn suffix_start(text: &str, budget: usize) -> usize {
    let mut start = text.len().saturating_sub(budget);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    let line = text[start..].find('\n').map(|at| start + at + 1).unwrap_or(start);
    if text.len().saturating_sub(line) >= budget / 2 { line } else { start }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_results_keep_their_contract() {
        assert_eq!(excerpt("same text", INLINE_BYTES, "marker"), "same text");
    }

    #[test]
    fn lock_keys_change_at_every_scope_boundary() {
        let agent = Uuid::new_v4();
        let owner = Uuid::new_v4();
        let execution = Uuid::new_v4();
        let scope = Scope::new(agent, Some(owner), execution, true);
        for other in [
            Scope::new(Uuid::new_v4(), Some(owner), execution, true),
            Scope::new(agent, Some(Uuid::new_v4()), execution, true),
            Scope::new(agent, Some(owner), Uuid::new_v4(), true),
            Scope::new(agent, Some(owner), execution, false),
        ] {
            assert_ne!(scope_lock(scope), scope_lock(other));
        }
    }

    #[test]
    fn previews_fit_the_budget_and_keep_whole_edges() {
        let text = format!("first diagnostic\n{}\nlast diagnostic", "ø".repeat(10_000));
        let marker = "\n[shortened]\n";
        let preview = excerpt(&text, INLINE_BYTES, marker);
        assert!(preview.len() <= INLINE_BYTES);
        assert!(preview.starts_with("first diagnostic\n"));
        assert!(preview.ends_with("\nlast diagnostic"));
        assert!(preview.contains(marker));
    }

    #[test]
    fn ranges_use_exact_utf8_byte_offsets() {
        let first = range("aøz", 0, 2).unwrap();
        assert_eq!(first, "[bytes 0..1 of 4; next_offset: 1]\na");
        let second = range("aøz", 1, 4).unwrap();
        assert_eq!(second, "[bytes 1..4 of 4; next_offset: 4]\nøz");
        assert!(range("aøz", 2, 4).unwrap_err().to_string().contains("UTF-8"));
        assert_eq!(range("界x", 0, 1).unwrap(), "[bytes 0..3 of 4; next_offset: 3]\n界");
    }

    #[test]
    fn representative_fixtures_stay_inside_the_inline_budget() {
        let marker = "\n\n[Result shortened. handle: 12345678-1234-1234-1234-123456789012]\n\n";
        let docs = excerpt(&"d".repeat(120_000), INLINE_BYTES, marker);
        let report = excerpt(&"界".repeat(60_000), INLINE_BYTES, marker);
        let diagnostic = "error: exact diagnostic line\nhelp: exact next step\n";
        assert_eq!(docs.len(), INLINE_BYTES);
        assert!(report.len() <= INLINE_BYTES);
        assert_eq!(excerpt(diagnostic, INLINE_BYTES, marker), diagnostic);
        println!("docs={} report={} diagnostic={}", docs.len(), report.len(), diagnostic.len());
    }

    #[tokio::test]
    async fn stored_results_are_scoped_retrievable_and_retained() -> Result<()> {
        let Ok(url) = std::env::var("STEER_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let db = loka_shared::db::Database::connect(&url).await?;
        let store = WorldStore::new(db.pool().clone());
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Tool Result Owner') RETURNING id")
            .bind(format!("tool-result-{tag}@test.dev"))
            .fetch_one(db.pool())
            .await?;
        let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Tool Result Agent', 'claude', 'opus', $2) RETURNING id")
            .bind(format!("tool-result-{}", &tag[..8]))
            .bind(owner)
            .fetch_one(db.pool())
            .await?;
        let caller = store.get_agent(agent).await?.expect("agent");
        let execution = Uuid::new_v4();
        let first_server = super::super::Server::new(store.clone(), db.clone(), caller.clone()).result_scope(execution);
        let resumed_server = super::super::Server::new(store.clone(), db.clone(), caller.clone()).result_scope(execution);
        let scope = first_server.tool_result_scope();
        let original = format!("start\0{}\nexact error line", "界".repeat(4_000));
        let preview = bounded(&store, scope, original.clone()).await;
        let handle: Uuid = preview
            .split("\"handle\":\"")
            .nth(1)
            .and_then(|value| value.split('"').next())
            .expect("retrieval handle")
            .parse()?;
        assert!(preview.len() <= INLINE_BYTES);
        assert_eq!(read(&store, resumed_server.tool_result_scope(), handle, 0, RANGE_BYTES, true).await?, original);
        assert!(read(&store, Scope::new(agent, Some(owner), Uuid::new_v4(), true), handle, 0, RANGE_BYTES, true)
            .await
            .unwrap_err()
            .to_string()
            .contains("unknown, expired, or belongs"));
        assert!(read(&store, Scope::new(Uuid::new_v4(), Some(owner), execution, true), handle, 0, RANGE_BYTES, true).await.is_err());
        assert!(read(&store, Scope::new(agent, Some(Uuid::new_v4()), execution, true), handle, 0, RANGE_BYTES, true).await.is_err());
        let shared_server = super::super::Server::new(store.clone(), db.clone(), caller.clone())
            .result_scope(execution)
            .on_shared_device();
        let shared_scope = shared_server.tool_result_scope();
        assert!(read(&store, shared_scope, handle, 0, RANGE_BYTES, true).await.is_err());
        let expired = sqlx::query("UPDATE world_tool_results SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1")
            .bind(handle)
            .execute(db.pool())
            .await?;
        assert_eq!(expired.rows_affected(), 1);
        assert!(read(&store, scope, handle, 0, RANGE_BYTES, false).await.is_err());

        let mut last = handle;
        for index in 0..KEPT_PER_SCOPE + 1 {
            last = save(&store, scope, &format!("{index}{}", "x".repeat(INLINE_BYTES))).await?;
        }
        let kept: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM world_tool_results WHERE agent_id = $1 AND execution_scope = $2 AND trusted_device = TRUE",
        )
            .bind(agent)
            .bind(execution)
            .fetch_one(db.pool())
            .await?;
        assert_eq!(kept, KEPT_PER_SCOPE);
        assert!(read(&store, scope, last, 0, RANGE_BYTES, true).await?.starts_with(KEPT_PER_SCOPE.to_string().as_str()));
        let mut shared_last = handle;
        for index in 0..KEPT_PER_SCOPE + 1 {
            shared_last = save(&store, shared_scope, &format!("shared {index}{}", "x".repeat(INLINE_BYTES))).await?;
        }
        let shared_kept: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM world_tool_results WHERE agent_id = $1 AND execution_scope = $2 AND trusted_device = FALSE",
        )
        .bind(agent)
        .bind(execution)
        .fetch_one(db.pool())
        .await?;
        assert_eq!(shared_kept, KEPT_PER_SCOPE);
        assert!(read(&store, scope, shared_last, 0, RANGE_BYTES, true).await.is_err());
        assert!(read(&store, scope, last, 0, RANGE_BYTES, true).await.is_ok());
        let expired = sqlx::query("UPDATE world_tool_results SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1")
            .bind(last)
            .execute(db.pool())
            .await?;
        assert_eq!(expired.rows_affected(), 1);
        assert!(read(&store, scope, last, 0, RANGE_BYTES, false).await.is_err());
        let server = super::super::Server::new(store.clone(), db.clone(), caller);
        let response = server
            .jsonrpc(&serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "exact diagnostic\nsecond line", "arguments": {} }
            }))
            .await
            .expect("response");
        assert_eq!(response["result"]["isError"], true);
        assert_eq!(response["result"]["content"][0]["text"], "unknown tool exact diagnostic\nsecond line");
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(db.pool()).await?;
        Ok(())
    }

    #[tokio::test]
    async fn concurrent_saves_keep_one_scope_at_its_limit() -> Result<()> {
        let Ok(url) = std::env::var("TOOL_RESULTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let db = loka_shared::db::Database::connect(&url).await?;
        let store = WorldStore::new(db.pool().clone());
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Concurrent Result Owner') RETURNING id")
            .bind(format!("concurrent-tool-result-{tag}@test.dev"))
            .fetch_one(db.pool())
            .await?;
        let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Concurrent Result Agent', 'claude', 'opus', $2) RETURNING id")
            .bind(format!("concurrent-tool-result-{}", &tag[..8]))
            .bind(owner)
            .fetch_one(db.pool())
            .await?;
        let execution = Uuid::new_v4();
        let scope = Scope::new(agent, Some(owner), execution, true);
        let mut held = store.pool().begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(scope_lock(scope))
            .execute(&mut *held)
            .await?;
        let other_scope = Scope::new(agent, Some(owner), Uuid::new_v4(), true);
        tokio::time::timeout(std::time::Duration::from_secs(2), save(&store, other_scope, "independent scope")).await??;
        held.rollback().await?;
        let mut saves = Vec::new();
        for index in 0..KEPT_PER_SCOPE * 3 {
            let store = store.clone();
            saves.push(tokio::spawn(async move {
                let body = format!("{index}{}", "x".repeat(INLINE_BYTES));
                save(&store, scope, &body).await
            }));
        }
        for save in saves {
            save.await??;
        }
        let kept: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM world_tool_results
             WHERE agent_id = $1 AND owner_user_id = $2 AND execution_scope = $3 AND trusted_device = TRUE",
        )
        .bind(agent)
        .bind(owner)
        .bind(execution)
        .fetch_one(db.pool())
        .await?;
        assert_eq!(kept, KEPT_PER_SCOPE);
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(db.pool()).await?;
        Ok(())
    }
}
