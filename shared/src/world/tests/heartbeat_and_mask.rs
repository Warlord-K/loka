#[cfg(test)]
mod heartbeat_tests {
    use super::super::*;

    #[tokio::test]
    async fn heartbeat_is_one_per_agent_and_skips_while_pending() -> Result<()> {
        let Some(url) = crate::test_db::url().await? else {
            return Ok(());
        };
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(super::super::tests::test_connections()).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let tag = Uuid::new_v4().simple().to_string();
        let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, world_role) VALUES ($1, 'write') RETURNING id")
            .bind(format!("hb-{tag}@test.dev"))
            .fetch_one(&pool)
            .await?;
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Beat', 'claude', 'haiku', $2) RETURNING id",
        )
        .bind(format!("beat-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
        let first = store.create_agent_schedule(user, agent, "Heartbeat", "- check A", Some("0 * * * *"), None, "heartbeat").await?;
        let second = store.create_agent_schedule(user, agent, "Heartbeat", "- check B", Some("*/30 * * * *"), None, "heartbeat").await?;
        assert_eq!(first.id, second.id);
        assert_eq!(second.prompt, "- check B");
        assert!(second.is_heartbeat());
        store.create_agent_schedule(user, agent, "Standup", "say hi", Some("0 9 * * *"), None, "routine").await?;
        store.create_agent_schedule(user, agent, "Standup 2", "say hi", Some("0 9 * * *"), None, "routine").await?;
        let list = store.list_agent_schedules(agent).await?;
        assert_eq!(list.iter().filter(|s| s.is_heartbeat()).count(), 1);
        assert_eq!(list.len(), 3);

        assert!(store.fire_schedule(&second).await?);
        assert!(!store.fire_schedule(&second).await?);
        let routine = list.iter().find(|s| s.name == "Standup").unwrap();
        assert!(store.fire_schedule(routine).await?);
        assert!(!store.fire_schedule(routine).await?);
        sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1 AND payload->>'schedule_id' = $2")
            .bind(agent)
            .bind(routine.id.to_string())
            .execute(&pool)
            .await?;
        let (heartbeat, quiet): (Option<bool>, Option<bool>) = sqlx::query_as(
            "SELECT (payload->>'heartbeat')::bool, (payload->>'quiet')::bool FROM agent_inbox WHERE agent_id = $1 AND status = 'pending'",
        )
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        assert_eq!((heartbeat, quiet), (Some(true), Some(true)));
        sqlx::query("UPDATE agent_inbox SET status = 'done' WHERE agent_id = $1").bind(agent).execute(&pool).await?;
        assert!(store.fire_schedule(&second).await?);

        assert!(store.update_agent_schedule(agent, second.id, Some("- check C"), None).await?);
        let after = store.list_agent_schedules(agent).await?.into_iter().find(|s| s.id == second.id).unwrap();
        assert_eq!(after.prompt, "- check C");
        assert_eq!(after.cron_expression.as_deref(), Some("*/30 * * * *"));
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(&pool).await?;
        Ok(())
    }

    #[tokio::test]
    async fn follow_up_schedules_end_with_their_quest_or_expiry() -> Result<()> {
        let Some(url) = crate::test_db::url().await? else {
            return Ok(());
        };
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(super::super::tests::test_connections()).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let tag = Uuid::new_v4().simple().to_string();
        let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, world_role) VALUES ($1, 'write') RETURNING id")
            .bind(format!("fu-{tag}@test.dev"))
            .fetch_one(&pool)
            .await?;
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Lead', 'claude', 'haiku', $2) RETURNING id",
        )
        .bind(format!("lead-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
        let quest: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, status) VALUES ($1, 'Hotfix', 'in_progress') RETURNING id")
            .bind(user)
            .fetch_one(&pool)
            .await?;
        let tied = store.create_follow_up_schedule(user, agent, "Hotfix check", "check the hotfix", "*/10 * * * *", Some(quest), None).await?;
        assert_eq!(tied.task_id, Some(quest));
        let hours = (tied.expires_at.unwrap() - Utc::now()).num_minutes();
        assert!((FOLLOW_UP_HOURS_DEFAULT * 60 - 2..=FOLLOW_UP_HOURS_DEFAULT * 60).contains(&hours), "{hours}");
        let lone = store.create_follow_up_schedule(user, agent, "Short check", "look again", "*/15 * * * *", None, Some(1000)).await?;
        assert!(lone.expires_at.unwrap() < Utc::now() + chrono::Duration::hours(FOLLOW_UP_HOURS_MAX) + chrono::Duration::minutes(1));
        store.create_agent_schedule(user, agent, "Standup", "say hi", Some("0 9 * * *"), None, "routine").await?;
        assert_eq!(store.list_agent_schedules(agent).await?.len(), 3);

        sqlx::query("UPDATE agent_tasks SET status = 'review' WHERE id = $1").bind(quest).execute(&pool).await?;
        assert_eq!(store.list_agent_schedules(agent).await?.len(), 3);
        sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1").bind(quest).execute(&pool).await?;
        let names: Vec<String> = store.list_agent_schedules(agent).await?.into_iter().map(|s| s.name).collect();
        assert_eq!(names, vec!["Short check".to_string(), "Standup".to_string()]);

        sqlx::query("UPDATE schedules SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1").bind(lone.id).execute(&pool).await?;
        assert_eq!(store.list_agent_schedules(agent).await?.len(), 1);
        store.drop_expired_schedules().await?;
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM schedules WHERE agent_id = $1").bind(agent).fetch_one(&pool).await?;
        assert_eq!(left, 1);
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(&pool).await?;
        sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(quest).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(&pool).await?;
        Ok(())
    }

    #[test]
    fn partition_reset_items_splits_and_keeps_order() {
        let inbox = |id: i64, kind: &str| InboxItem {
            id,
            agent_id: Uuid::new_v4(),
            kind: kind.to_string(),
            event_seq: None,
            payload: json!({}),
            status: "pending".to_string(),
            attempts: 0,
            created_at: Utc::now(),
        };
        let (reset, rest) = partition_reset_items(vec![
            inbox(1, "message"),
            inbox(2, RESET_INBOX_KIND),
            inbox(3, "task.assigned"),
            inbox(4, RESET_INBOX_KIND),
        ]);
        assert_eq!(reset.iter().map(|i| i.id).collect::<Vec<_>>(), [2, 4]);
        assert_eq!(rest.iter().map(|i| i.id).collect::<Vec<_>>(), [1, 3]);
    }

    #[tokio::test]
    async fn context_reset_flow() -> anyhow::Result<()> {
        use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
        use std::str::FromStr;
        let Some(database_url) = crate::test_db::url().await? else {
            return Ok(());
        };
        let admin = PgPoolOptions::new().max_connections(1).connect(&database_url).await?;
        let schema = format!("world_reset_test_{}", Uuid::new_v4().simple());
        sqlx::query(&format!("CREATE SCHEMA {schema}")).execute(&admin).await?;
        let options = PgConnectOptions::from_str(&database_url)?.options([("search_path", schema.as_str())]);
        let pool = PgPoolOptions::new().max_connections(8).connect_with(options).await?;
        sqlx::raw_sql(
            "CREATE TABLE agent_profiles (id UUID PRIMARY KEY, owner_user_id UUID);
             CREATE TABLE agent_inbox (
               id BIGSERIAL PRIMARY KEY, agent_id UUID NOT NULL, kind TEXT NOT NULL, event_seq BIGINT,
               payload JSONB NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER DEFAULT 0,
               guest BOOLEAN NOT NULL DEFAULT false, retry_at TIMESTAMPTZ, done_at TIMESTAMPTZ, error TEXT,
               created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
             );
             CREATE FUNCTION world_inbox_retry_delay() RETURNS trigger AS $$
             BEGIN
               IF NEW.status = 'pending' AND OLD.status = 'processing' AND NEW.retry_at IS NOT DISTINCT FROM OLD.retry_at THEN
                 NEW.retry_at := NOW() + make_interval(secs => 60 * GREATEST(NEW.attempts, 1));
               END IF;
               RETURN NEW;
             END;
             $$ LANGUAGE plpgsql;
             CREATE TRIGGER agent_inbox_retry_delay BEFORE UPDATE ON agent_inbox
               FOR EACH ROW EXECUTE FUNCTION world_inbox_retry_delay();
             CREATE TABLE agent_sessions (
               id UUID PRIMARY KEY DEFAULT gen_random_uuid(), agent_id UUID NOT NULL, role TEXT NOT NULL, backend TEXT NOT NULL,
               model TEXT NOT NULL, cli_session_id TEXT, parent_session_id UUID, task_id UUID,
               working_dir TEXT, status TEXT NOT NULL DEFAULT 'active', usage_baseline JSONB NOT NULL DEFAULT '{}',
               context_tokens BIGINT NOT NULL DEFAULT 0, review_rounds INTEGER NOT NULL DEFAULT 0,
               summary TEXT, rules_hash TEXT, asked_by JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
               updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
             );
             CREATE UNIQUE INDEX one_active_main ON agent_sessions (agent_id) WHERE role = 'main' AND status = 'active';
             CREATE TABLE world_skills (
               id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, description TEXT NOT NULL,
               body TEXT NOT NULL, source_url TEXT, scope TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true,
               created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
             );
             CREATE TABLE agent_skills (agent_id UUID NOT NULL, skill_id UUID NOT NULL, PRIMARY KEY (agent_id, skill_id));
             CREATE TABLE agent_messages (
               id UUID PRIMARY KEY DEFAULT gen_random_uuid(), agent_id UUID NOT NULL, session_id UUID,
               run_id UUID, author_kind TEXT NOT NULL, author_user_id UUID, author_agent_id UUID,
               body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), edited_at TIMESTAMPTZ,
               meta JSONB NOT NULL DEFAULT '{}', reply_to UUID, kind TEXT NOT NULL DEFAULT 'chat'
             );
             CREATE TABLE session_runs (
               id UUID PRIMARY KEY DEFAULT gen_random_uuid(), session_id UUID NOT NULL, agent_id UUID NOT NULL,
               task_id UUID, kind TEXT NOT NULL, status TEXT NOT NULL, fork_from UUID, prompt TEXT NOT NULL,
               output TEXT, error TEXT, timeout_secs INTEGER NOT NULL DEFAULT 3600,
               cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0, input_tokens BIGINT NOT NULL DEFAULT 0,
               cached_input_tokens BIGINT NOT NULL DEFAULT 0, output_tokens BIGINT NOT NULL DEFAULT 0,
               claimed_by TEXT, heartbeat_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
               started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, request JSONB
             );
             CREATE TABLE runner_run_inbox (run_id UUID NOT NULL, inbox_id BIGINT NOT NULL, PRIMARY KEY (run_id, inbox_id));",
        )
        .execute(&pool)
        .await?;
        let agent = Uuid::new_v4();
        let owner = Uuid::new_v4();
        sqlx::query("INSERT INTO agent_profiles (id, owner_user_id) VALUES ($1, $2)").bind(agent).bind(owner).execute(&pool).await?;
        let store = WorldStore::new(pool.clone());

        assert!(store.request_context_reset(agent, json!({"origin": "test"})).await?);
        assert!(!store.request_context_reset(agent, json!({"origin": "test"})).await?);

        let items = store.take_pending_inbox(agent, 20).await?;
        assert_eq!(items.len(), 1);
        assert!(is_reset_item(&items[0]));
        assert_eq!(items[0].attempts, 1);
        store.repend_inbox(&[items[0].id]).await?;
        let again = store.take_pending_inbox(agent, 20).await?;
        assert_eq!(again.len(), 1);
        assert_eq!(again[0].attempts, 1);
        store.finish_inbox(&[again[0].id], "done", None).await?;
        assert!(store.request_context_reset(agent, json!({"origin": "test"})).await?);
        let pending: Vec<i64> = store.take_pending_inbox(agent, 20).await?.iter().map(|i| i.id).collect();
        store.finish_inbox(&pending, "done", None).await?;

        assert!(!store.notes_updated_since(agent, Some(owner), Utc::now() - chrono::Duration::minutes(30)).await?);
        let skill = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO world_skills (name, description, body, scope, created_by, updated_at)
             VALUES ('atlas-notes', 'notes', 'old', 'agent', $1, NOW() - INTERVAL '1 hour') RETURNING id",
        )
        .bind(owner)
        .fetch_one(&pool)
        .await?;
        sqlx::query("INSERT INTO agent_skills (agent_id, skill_id) VALUES ($1, $2)")
            .bind(agent)
            .bind(skill)
            .execute(&pool)
            .await?;
        assert!(!store.notes_updated_since(agent, Some(owner), Utc::now() - chrono::Duration::minutes(30)).await?);
        sqlx::query("UPDATE world_skills SET updated_at = NOW(), body = 'fresh' WHERE id = $1")
            .bind(skill)
            .execute(&pool)
            .await?;
        assert!(store.notes_updated_since(agent, Some(owner), Utc::now() - chrono::Duration::minutes(30)).await?);
        assert!(!store.notes_updated_since(agent, Some(owner), Utc::now() + chrono::Duration::seconds(30)).await?);

        let old_main = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO agent_sessions (id, agent_id, role, backend, model, cli_session_id, working_dir, status)
             VALUES ($1, $2, 'main', 'claude', 'sonnet', 'cli-old', 'agents/x', 'active')",
        )
        .bind(old_main)
        .bind(agent)
        .execute(&pool)
        .await?;
        let fresh = store.restart_main_session(agent, "claude", "sonnet", "the notes body").await?;
        assert_eq!(fresh.summary.as_deref(), Some("the notes body"));
        assert_eq!(fresh.cli_session_id, None);
        assert_eq!(fresh.working_dir.as_deref(), Some("agents/x"));
        let (old_status, active_count): (String, i64) = sqlx::query_as(
            "SELECT (SELECT status FROM agent_sessions WHERE id = $1), (SELECT COUNT(*) FROM agent_sessions WHERE agent_id = $2 AND role = 'main' AND status = 'active')",
        )
        .bind(old_main)
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        assert_eq!(old_status, "archived");
        assert_eq!(active_count, 1);

        let stale_item = sqlx::query_scalar::<_, i64>(
            "INSERT INTO agent_inbox (agent_id, kind, payload, status, attempts) VALUES ($1, 'message', '{}', 'processing', 1) RETURNING id",
        )
        .bind(agent)
        .fetch_one(&pool)
        .await?;
        let stale_run = Uuid::new_v4();
        sqlx::query("INSERT INTO session_runs (id, session_id, agent_id, kind, status, prompt) VALUES ($1, $2, $3, 'turn', 'queued', 'hi')")
            .bind(stale_run)
            .bind(old_main)
            .bind(agent)
            .execute(&pool)
            .await?;
        sqlx::query("INSERT INTO runner_run_inbox (run_id, inbox_id) VALUES ($1, $2)")
            .bind(stale_run)
            .bind(stale_item)
            .execute(&pool)
            .await?;
        store.cancel_queued_turns(old_main).await?;
        let (run_status, item_status, item_attempts): (String, String, i32) = sqlx::query_as(
            "SELECT (SELECT status FROM session_runs WHERE id = $1), (SELECT status FROM agent_inbox WHERE id = $2), (SELECT attempts FROM agent_inbox WHERE id = $2)",
        )
        .bind(stale_run)
        .bind(stale_item)
        .fetch_one(&pool)
        .await?;
        assert_eq!(run_status, "cancelled");
        assert_eq!((item_status.as_str(), item_attempts), ("pending", 0));

        let message = |body: &'static str, session: Uuid| NewMessage {
            agent_id: agent,
            author_kind: "agent",
            author_user_id: None,
            author_agent_id: None,
            body,
            session_id: Some(session),
            run_id: None,
            meta: serde_json::Value::Null,
        };
        store.insert_message(message("before one", old_main)).await?;
        store
            .insert_message(NewMessage {
                agent_id: agent,
                author_kind: "system",
                author_user_id: None,
                author_agent_id: None,
                body: "Context reset",
                session_id: Some(fresh.id),
                run_id: None,
                meta: json!({ "kind": "reset" }),
            })
            .await?;
        store.insert_message(message("after reset", fresh.id)).await?;
        let listed = store.list_messages(agent, owner, 10).await?;
        assert_eq!(listed.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), ["before one", "Context reset", "after reset"]);
        assert_eq!(listed[1].meta.get("kind").and_then(Value::as_str), Some("reset"));
        Ok(())
    }
}

#[cfg(test)]
mod mask_tests {
    use super::super::*;

    fn entry(definition: Value) -> McpServerEntry {
        McpServerEntry { id: Uuid::nil(), name: "x".into(), definition, scope: "agent".into(), enabled: true, created_at: Utc::now(), duplicate_of: None }
    }

    #[test]
    fn masks_secrets_in_args_and_urls() {
        let masked = entry(json!({
            "command": "npx",
            "args": [
                "-y",
                "@scope/server",
                "--token=abc123",
                "DEEPSEEK_KEY=abc123xyz",
                "lin_api_9f8e7d6c5b4a3f2e1d0c",
                "${secret:KEY}",
                "/usr/local/bin/tool",
                "https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-dev-abcdEFGH12345678",
            ],
        }))
        .masked();
        assert_eq!(
            masked.definition["args"],
            json!([
                "-y",
                "@scope/server",
                "--token=***",
                "DEEPSEEK_KEY=***",
                "***",
                "${secret:KEY}",
                "/usr/local/bin/tool",
                "https://mcp.tavily.com/mcp/?tavilyApiKey=***",
            ])
        );
        let masked = entry(json!({"type": "http", "url": "https://user:pw@mcp.example.com/sse?api_key=s3cr3t&mode=x"})).masked();
        assert_eq!(masked.definition["url"], "https://***@mcp.example.com/sse?api_key=***&mode=***");
        let tavily = entry(json!({"type": "http", "url": "https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-dev-abcdEFGH12345678"})).masked();
        assert_eq!(tavily.definition["url"], "https://mcp.tavily.com/mcp/?tavilyApiKey=***");
        let plain = entry(json!({"type": "http", "url": "https://mcp.example.com/sse"})).masked();
        assert_eq!(plain.definition["url"], "https://mcp.example.com/sse");
    }

    #[test]
    fn only_reference_based_servers_are_keyless() {
        assert!(keyless_definition(&json!({"command": "slack", "env": {"TOKEN": "${secret:SLACK_TOKEN}"}})));
        assert!(keyless_definition(&json!({"command": "npx", "args": ["-y", "@scope/server"]})));
        assert!(keyless_definition(&json!({"type": "http", "url": "https://x.dev/sse?api_key=${secret:MCP_KEY}"})));
        assert!(!keyless_definition(&json!({"command": "slack", "env": {"TOKEN": "xoxb-123"}})));
        assert!(!keyless_definition(&json!({"command": "npx", "args": ["--token=abc123"]})));
        assert!(!keyless_definition(&json!({"command": "npx", "args": ["DEEPSEEK_KEY=abc123xyz"]})));
        assert!(!keyless_definition(&json!({"command": "npx", "args": ["STRIPE_KEY=hunter2hunter"]})));
        assert!(!keyless_definition(&json!({"type": "http", "url": "https://x.dev/sse?key=abc"})));
        assert!(!keyless_definition(&json!({"type": "http", "url": "https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-dev-abcdEFGH12345678"})));
        assert!(!keyless_definition(&json!({"type": "http", "url": "https://mcp.exa.ai/mcp?exaApiKey=a1b2c3d4-e5f6"})));
        assert!(!keyless_definition(&json!({"type": "http", "url": "https://x.dev/sse?k=Zx81hs72Jd"})));
        assert!(!keyless_definition(&json!({"type": "http", "url": "https://x.dev/sse?mode=sse"})));
        assert!(!keyless_definition(&json!({"type": "http", "url": "https://user:pw@x.dev/sse"})));
        assert!(!keyless_definition(&json!({"command": "x", "env": {"T": "pre-${secret:A}"}})));
    }

    #[test]
    fn looks_secret_catches_real_assignments_and_allows_prose() {
        for secret in [
            "API_KEY=abc123def456",
            "DEEPSEEK_KEY=abc123xyz",
            "STRIPE_KEY=hunter2hunter",
            "STRIPEKEY=hunter2hunter",
            "deepseekKey: abc123xyz",
            "tavilyApiKey=tvly-dev-abcdEFGH12345678",
            "export TOKEN=xyz987654",
            "password: \"hunter2\"",
            "password: hunter2",
            "\"secret\": \"s3cr3t-value\"",
            "\"apiKey\": \"sk-1234567890abcdef\"",
            "--token=abc123",
            "--api-key=my-secret-value",
            "--stripe-key=hunter2hunter",
            "Authorization: Bearer abc123",
            "curl -H 'Authorization: Bearer my-real-token-123' https://api.prod.internal",
            "curl -H 'X-Api-Key: my-literal-key' https://api.prod.internal",
            "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
            "FOO=1 API_KEY=s3cr3t123",
            "A=${secret:OK} API_KEY=real_secret_123",
            "-----BEGIN RSA PRIVATE KEY-----",
            "lin_api_9f8e7d6c5b4a3f2e1d0c",
            "ghp_1234567890abcdefghij",
            "https://user:pw@db.internal:5432/app",
            "https://api.internal/hook?access_token=abc123",
            "https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-dev-abcdEFGH12345678",
            "https://mcp.exa.ai/mcp?exaApiKey=a1b2c3d4-e5f6",
            "https://x.dev/sse?k=Zx81hs72Jd",
        ] {
            assert!(looks_secret(secret), "expected secret: {secret}");
        }

        for benign in [
            "Secrets: hardcoded keys or tokens in the diff.",
            "Crypto and secrets: secure random, constant-time compare, no hardcoded keys.",
            "Pre-open reviews: required for risky PRs (auth, secrets, IAM, payments, data, migrations).",
            "- **Secrets**: never commit .pem, .key, or literal API keys.",
            "Bearer token: pass it in the Authorization header.",
            "Key: value",
            "Token: optional",
            "Password: required.",
            "Check task 8c8edd1a-384e-4f76-8fab-3de23506dd90",
            "8c8edd1a-384e-4f76-8fab-3de23506dd90",
            "3cd230f2245e8016a17c001c525c47c7",
            "claude-sonnet-4-5-20250929",
            "API_KEY=${secret:API_KEY}",
            "DEEPSEEK_KEY=${secret:DEEPSEEK_KEY}",
            "Authorization: Bearer ${secret:API_TOKEN}",
            "password: \"${secret:DB_PASS}\"",
            "API_KEY=$MY_API_KEY",
            "password: <your-password>",
            "sort_key: ascending",
            "primary_key: id",
            "keyboard: qwerty",
            "author: Ada",
            "path: /usr/bin",
            "https://app.slack.com/archives/C01234567/p1700000000000100?thread_ts=1700000000.000100&cid=C01234567",
            "https://www.notion.so/My-Page-3cd230f2245e8016a17c001c525c47c7?d=3cd230f2245e8016a17c001c525c47c7",
        ] {
            assert!(!looks_secret(benign), "false positive on: {benign}");
        }
    }

    #[test]
    fn mask_prose_url_masks_credentials_sensitive_and_opaque_params_only() {
        let slack = "https://app.slack.com/archives/C01234567/p1700000000000100?thread_ts=1700000000.000100&cid=C01234567";
        assert_eq!(mask_prose_url(slack), slack);
        let notion = "https://www.notion.so/My-Page?d=3cd230f2245e8016a17c001c525c47c7#block";
        assert_eq!(mask_prose_url(notion), notion);
        let nav = "https://example.com/docs?page=2&tab=api&ref=home&version=v1.2";
        assert_eq!(mask_prose_url(nav), nav);
        let secret_ref = "https://mcp.example.com/sse?api_key=${secret:MCP_KEY}&mode=sse";
        assert_eq!(mask_prose_url(secret_ref), secret_ref);

        for param in [
            "token",
            "access_token",
            "id_token",
            "refresh_token",
            "api_key",
            "apikey",
            "tavilyApiKey",
            "exaApiKey",
            "authToken",
            "clientSecret",
            "key",
            "secret",
            "client_secret",
            "sig",
            "signature",
            "auth",
            "authorization",
            "password",
            "passwd",
            "pwd",
            "jwt",
            "session",
            "cookie",
            "pat",
            "bearer",
            "credential",
            "private_key",
            "x-amz-signature",
            "x-amz-credential",
            "x-amz-security-token",
        ] {
            let url = format!("https://api.example.com/v1?page=1&{param}=secretval&tab=a#frag");
            assert_eq!(mask_prose_url(&url), format!("https://api.example.com/v1?page=1&{param}=***&tab=a#frag"), "param {param} must be masked");
        }
        assert_eq!(
            mask_prose_url("https://mcp.tavily.com/mcp/?tavilyApiKey=tvly-dev-abcdEFGH12345678"),
            "https://mcp.tavily.com/mcp/?tavilyApiKey=***"
        );
        assert_eq!(
            mask_prose_url("https://mcp.exa.ai/mcp?exaApiKey=a1b2c3d4-e5f6"),
            "https://mcp.exa.ai/mcp?exaApiKey=***"
        );
        assert_eq!(
            mask_prose_url("https://x.dev/sse?k=Zx81hs72Jd"),
            "https://x.dev/sse?k=***"
        );
        assert_eq!(
            mask_prose_url("https://api.example.com/v1?d=sk-1234567890abcdefghij&page=1"),
            "https://api.example.com/v1?d=***&page=1"
        );
        assert_eq!(
            mask_prose_url("https://api.example.com/v1?d=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"),
            "https://api.example.com/v1?d=***"
        );
        assert_eq!(
            mask_prose_url("https://user:pass@api.example.com/v1?page=2"),
            "https://***@api.example.com/v1?page=2"
        );
    }

    #[test]
    fn finds_events_in_hidden_channels() {
        let dm = Uuid::new_v4();
        let event = WorldEvent {
            seq: 1,
            org_id: None,
            event_type: "channel.message".into(),
            agent_id: None,
            session_id: None,
            run_id: None,
            task_id: None,
            actor_user_id: None,
            payload: json!({ "channel_id": dm }),
            created_at: Utc::now(),
            quest_scope: None,
        };
        assert!(event.in_channel(&HashSet::from([dm])));
        assert!(!event.in_channel(&HashSet::new()));
    }
}
